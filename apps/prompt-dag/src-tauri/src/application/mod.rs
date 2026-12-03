pub mod agent_requests;
mod run;
mod save;
pub use run::{RunReport, RunState};
pub use save::SaveOrigin;

use crate::domain::{Dag, Workspace};
use agent_requests::{AgentJob, AgentRequests, AgentSessions, RequestStatus};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};

// Versions are shared across windows: reopening the same UUID in a fresh window must
// invalidate edits prepared against the old window, even when both files have one edit.
static DOCUMENT_VERSION: AtomicU64 = AtomicU64::new(1);

fn next_document_version() -> u64 {
    DOCUMENT_VERSION.fetch_add(1, Ordering::Relaxed)
}

/// Publishing consumes the staged file. Dropping it leaves the destination unchanged.
pub type PublishFile = Box<dyn FnOnce() -> Result<(), String>>;
pub trait DocumentStore {
    fn read(&self) -> Result<Dag, String>;
    fn stage(&self, document: &Dag) -> Result<PublishFile, String>;
}

pub fn open_document(store: &impl DocumentStore) -> Result<Dag, String> {
    let document = store.read()?;
    document.validate()?;
    Ok(document)
}

#[cfg(test)]
pub fn save_document(store: &impl DocumentStore, document: &Dag) -> Result<(), String> {
    document.validate()?;
    store.stage(document)?()
}

// outbound port: tells the webview that an agent replaced the DAG
pub trait DagNotifier: Send + Sync {
    fn replaced(&self, document: &Dag, revision: u64);
    fn run_changed(&self, run: &RunState);
}

/// The execution prompt in each format the webview composes, keyed by the format's name.
pub type Prompts = std::collections::HashMap<String, String>;

/// The DAG on screen and the prompts composed from it, shared by the webview and coding agents.
pub struct LiveDag {
    pub requests: Arc<AgentRequests>,
    state: Mutex<WindowDocument>,
    notifier: Box<dyn DagNotifier>,
}

/// A choice made in this window. Serialized document data cannot grant execution permission.
#[derive(Clone, PartialEq, Eq)]
struct ConfirmedDirectory {
    selected: String,
    resolved: PathBuf,
}

fn resolve_directory(directory: &str) -> Result<PathBuf, String> {
    let path = Path::new(directory);
    if path.is_absolute() {
        if let Ok(resolved) = path.canonicalize() {
            if resolved.is_dir() {
                return Ok(resolved);
            }
        }
    }
    Err("절대 경로로 존재하는 작업 폴더를 선택하세요.".into())
}

pub struct WindowDocument {
    closed: bool,
    publishing_save: bool,
    confirmed_directory: Option<ConfirmedDirectory>,
    pub dag: Dag,
    pub run: RunState,
    pub prompts: Prompts,
    pub path: Option<String>,
    /// Advances on agent edits, so delayed webview syncs cannot undo an edit made during startup.
    pub revision: u64,
    /// Version of the content, including edits synced by the webview.
    pub version: u64,
    pub initialized: bool,
    /// Fences file operations across saves and switches, including reopening the same UUID.
    location_epoch: u64,
}

impl WindowDocument {
    fn document_epoch(&self, document_id: &str) -> Result<u64, String> {
        if self.closed || self.dag.document_id.as_deref() != Some(document_id) {
            Err("대상 문서가 닫혔거나 이 창에 다른 문서가 열렸습니다.".into())
        } else {
            Ok(self.location_epoch)
        }
    }
}

impl LiveDag {
    fn new(notifier: Box<dyn DagNotifier>, sessions: Arc<AgentSessions>) -> Self {
        Self {
            requests: Arc::new(AgentRequests::new(sessions)),
            state: Mutex::new(WindowDocument {
                closed: false,
                publishing_save: false,
                confirmed_directory: None,
                dag: Dag::empty(),
                run: RunState::default(),
                prompts: Prompts::new(),
                revision: 0,
                version: 0,
                initialized: false,
                location_epoch: 0,
                path: None,
            }),
            notifier,
        }
    }

    /// An agent replaces the DAG. The prompts stay empty until the webview recomposes them and syncs back.
    #[cfg(test)]
    pub fn replace(&self, document: Dag) -> Result<(), String> {
        self.edit_at(None, false, |_| Ok(document))
    }

    /// An agent changes part of the DAG: `change` gets the current one and returns the next, all under one lock.
    pub fn edit_at(
        &self,
        expected_version: Option<u64>,
        status_only: bool,
        change: impl FnOnce(&Dag) -> Result<Dag, String>,
    ) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        if expected_version.is_some_and(|v| v != state.version) {
            return Err("문서가 변경되었습니다. get_dag로 다시 읽고 수정하세요.".into());
        }
        if state.run.active && !status_only {
            return Err(
                "Structure is locked in run mode. End the run before editing the DAG.".into(),
            );
        }
        let mut next = change(&state.dag)?;
        // The graph is editable over MCP. Root identity and agent settings belong to this document.
        next.document_id.clone_from(&state.dag.document_id);
        next.ensure_document_id();
        next.workspace.clone_from(&state.dag.workspace);
        next.validate()?;
        state.dag = next;
        self.requests.document_changed();
        state.version = next_document_version();
        state.prompts.clear();
        state.initialized = true;
        state.revision += 1;
        self.notifier.replaced(&state.dag, state.revision);
        Ok(())
    }

    /// The coding agent that made this document tells it where it works, so the user can send it requests at once.
    /// It may fill in a document with no working folder yet, or refresh its own (same folder); it never moves a folder
    /// the user chose. The folder counts as confirmed: the agent runs on this machine and reached the app directly.
    pub fn adopt_workspace(&self, workspace: Workspace) -> Result<(), String> {
        let directory = workspace
            .directory
            .clone()
            .ok_or("directory is required: the agent's absolute working directory")?;
        if workspace.agent.is_none() {
            return Err("agent is required: claude, codex or pi".into());
        }
        if workspace
            .session_id
            .as_deref()
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_err())
        {
            return Err("sessionId must be the agent's session UUID".into());
        }
        let resolved = resolve_directory(&directory)?;
        let mut state = self.state.lock().unwrap();
        if state.run.active {
            return Err(
                "Structure is locked in run mode. End the run before editing the DAG.".into(),
            );
        }
        let current = state
            .dag
            .workspace
            .as_ref()
            .and_then(|ws| ws.directory.as_deref());
        if current.is_some_and(|current| current != directory) {
            return Err(format!(
                "This document already works in {}; only the user changes it, in the agent tab.",
                current.unwrap_or_default()
            ));
        }
        if state.dag.workspace.as_ref() != Some(&workspace) {
            self.requests.reset();
        }
        state.dag.workspace = Some(workspace);
        state.dag.ensure_document_id();
        state.confirmed_directory = Some(ConfirmedDirectory {
            selected: directory,
            resolved,
        });
        self.requests.document_changed();
        state.version = next_document_version();
        state.initialized = true;
        state.revision += 1;
        self.notifier.replaced(&state.dag, state.revision);
        Ok(())
    }

    /// The webview reports what the user sees now.
    pub fn sync(
        &self,
        document: Dag,
        prompts: Prompts,
        path: Option<String>,
        revision: u64,
    ) -> Result<(), String> {
        document.validate()?;
        let mut state = self.state.lock().unwrap();
        if revision != state.revision {
            return Err("문서가 갱신되었습니다. 최신 내용을 확인해 주세요.".into());
        }
        if state.publishing_save && path != state.path {
            return Err("파일을 저장하는 동안 경로가 바뀌었습니다.".into());
        }
        if state.initialized && state.dag.document_id != document.document_id {
            return Err("이 창에서 다른 문서가 열렸습니다.".into());
        }
        if state.run.active && !state.dag.permits_run_sync(&document) {
            state.revision += 1;
            self.notifier.replaced(&state.dag, state.revision);
            return Err("Structure is locked in run mode.".into());
        }
        if state.dag.workspace != document.workspace {
            let new_directory = document
                .workspace
                .as_ref()
                .and_then(|ws| ws.directory.as_deref());
            if state
                .confirmed_directory
                .as_ref()
                .is_some_and(|d| Some(d.selected.as_str()) != new_directory)
            {
                state.confirmed_directory = None;
            }
            self.requests.reset();
        }
        if state.dag != document {
            self.requests.document_changed();
            state.version = next_document_version();
        }
        state.dag = document;
        state.prompts = prompts;
        state.path = path;
        state.initialized = true;
        Ok(())
    }

    pub fn switch_document(
        &self,
        previous_id: &str,
        document: Dag,
        prompts: Prompts,
        path: Option<String>,
        revision: u64,
    ) -> Result<u64, String> {
        document.validate()?;
        if document.document_id.is_none() {
            return Err("새 문서의 고유번호가 필요합니다.".into());
        }
        let mut state = self.state.lock().unwrap();
        if state.publishing_save {
            return Err("파일 저장을 마친 후 문서를 바꾸세요.".into());
        }
        if state.run.active
            || revision != state.revision
            || (state.initialized && state.dag.document_id.as_deref() != Some(previous_id))
        {
            return Err("문서가 바뀌었거나 실행 보기에서 잠겨 있습니다.".into());
        }
        self.requests.reset();
        state.confirmed_directory = None;
        state.location_epoch += 1;
        state.revision += 1;
        state.version = next_document_version();
        state.dag = document;
        state.prompts = prompts;
        state.path = path;
        state.initialized = true;
        Ok(state.revision)
    }

    pub fn confirm_directory(
        &self,
        document_id: &str,
        directory: String,
    ) -> Result<String, String> {
        let epoch = self.read(|s| s.document_epoch(document_id))?;
        let resolved = resolve_directory(&directory)?;
        let mut state = self.state.lock().unwrap();
        if state.document_epoch(document_id)? != epoch {
            return Err("폴더를 확인하는 동안 문서가 바뀌었습니다.".into());
        }
        state.confirmed_directory = Some(ConfirmedDirectory {
            selected: directory.clone(),
            resolved,
        });
        Ok(directory)
    }

    pub fn confirmed_directory(&self) -> Option<String> {
        self.read(|state| {
            state
                .confirmed_directory
                .as_ref()
                .map(|d| d.selected.clone())
        })
    }

    pub fn enqueue(
        &self,
        document_id: &str,
        request_id: String,
        prompt: String,
        endpoint: String,
    ) -> Result<(RequestStatus, Option<u64>), String> {
        let (epoch, workspace, approval) = self.read(|state| -> Result<_, String> {
            let epoch = state.document_epoch(document_id)?;
            let workspace = state
                .dag
                .workspace
                .as_ref()
                .ok_or("작업 폴더와 에이전트를 지정하세요.")?;
            let directory = workspace
                .directory
                .as_deref()
                .ok_or("작업 폴더를 선택하세요.")?;
            let approval = state
                .confirmed_directory
                .as_ref()
                .filter(|d| d.selected == directory)
                .ok_or("직접 전송하려면 이 창에서 작업 폴더를 확인하세요.")?;
            Ok((epoch, workspace.clone(), approval.clone()))
        })?;
        if resolve_directory(&approval.selected)? != approval.resolved {
            return Err("작업 폴더의 실제 위치가 바뀌었습니다. 폴더를 다시 확인하세요.".into());
        }
        let state = self.state.lock().unwrap();
        if state.document_epoch(document_id)? != epoch
            || state.dag.workspace.as_ref() != Some(&workspace)
            || state.confirmed_directory.as_ref() != Some(&approval)
        {
            return Err("요청을 준비하는 동안 작업 설정이 바뀌었습니다. 다시 전송하세요.".into());
        }
        if state.publishing_save {
            return Err("파일 저장을 마친 후 전송하세요.".into());
        }
        self.requests.submit(AgentJob {
            request_id,
            document_id: document_id.into(),
            agent: workspace.agent.ok_or("에이전트를 선택하세요.")?,
            directory: approval.resolved.to_string_lossy().into_owned(),
            session_id: workspace.session_id.clone(),
            prompt,
            endpoint,
        })
    }

    pub fn accept_session(
        &self,
        epoch: u64,
        job: &AgentJob,
        session_id: &str,
    ) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        if state.dag.document_id.as_ref() != Some(&job.document_id)
            || !self.requests.is_running(epoch, &job.request_id)
        {
            return Err("요청에 연결된 문서 또는 세션이 변경되었습니다.".into());
        }
        if !state
            .confirmed_directory
            .as_ref()
            .is_some_and(|d| d.resolved == Path::new(&job.directory))
        {
            return Err("요청 실행 중 작업 폴더가 변경되었습니다.".into());
        }
        let ws = state
            .dag
            .workspace
            .as_mut()
            .ok_or("문서에 연결된 에이전트가 없습니다.")?;
        if ws.session_id != job.session_id || ws.agent != Some(job.agent) {
            return Err("요청 실행 중 작업 설정이 변경되었습니다.".into());
        }
        if ws.session_id.as_deref() != Some(session_id) {
            ws.session_id = Some(session_id.to_owned());
            state.version = next_document_version();
            state.revision += 1;
            self.requests.document_changed();
            self.notifier.replaced(&state.dag, state.revision);
        }
        Ok(())
    }

    pub fn set_run_mode(&self, active: bool) -> RunState {
        let mut state = self.state.lock().unwrap();
        if state.run.active != active {
            state.run = RunState {
                active,
                ..Default::default()
            };
            self.notifier.run_changed(&state.run);
        }
        state.run.clone()
    }

    pub fn report_run(&self, report: RunReport) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        let WindowDocument { dag, run, .. } = &mut *state;
        run.report(dag, report)?;
        self.notifier.run_changed(run);
        Ok(())
    }

    pub fn read<T>(&self, view: impl FnOnce(&WindowDocument) -> T) -> T {
        view(&self.state.lock().unwrap())
    }
}

/// Window labels stay unique for the lifetime of the app, including after a window closes.
#[derive(Default)]
pub struct DocumentWindows {
    sessions: Arc<AgentSessions>,
    entries: Mutex<WindowEntries>,
}

#[derive(Default)]
struct WindowEntries {
    last: u64,
    documents: BTreeMap<String, Arc<LiveDag>>,
}

impl DocumentWindows {
    pub fn register(&self, notifier: impl FnOnce(&str) -> Box<dyn DagNotifier>) -> String {
        let mut entries = self.entries.lock().unwrap();
        entries.last += 1;
        let id = format!("w-{}", entries.last);
        let document = Arc::new(LiveDag::new(notifier(&id), self.sessions.clone()));
        entries.documents.insert(id.clone(), document);
        id
    }

    pub fn list(&self) -> Vec<(String, Arc<LiveDag>)> {
        self.entries
            .lock()
            .unwrap()
            .documents
            .iter()
            .map(|(id, document)| (id.clone(), document.clone()))
            .collect()
    }

    /// Hold the registry through lookup and application so a close, file switch, or duplicate
    /// window cannot retarget an operation between checking the UUID and touching the document.
    pub fn with_target<T>(
        &self,
        requested: Option<&str>,
        document_id: Option<&str>,
        apply: impl FnOnce(&str, &Arc<LiveDag>) -> Result<T, String>,
    ) -> Result<T, String> {
        let entries = self.entries.lock().unwrap();
        let docs = &entries.documents;
        if let Some(id) = requested {
            let live = docs
                .get(id)
                .ok_or_else(|| format!("Unknown window {id}. Use list_windows."))?;
            if let Some(expected) = document_id {
                if !live.read(|s| s.dag.document_id.as_deref() == Some(expected)) {
                    return Err(
                        "이 창의 문서 고유번호가 다릅니다. documentId로 다시 조회하세요.".into(),
                    );
                }
            }
            return apply(id, live);
        }
        if let Some(expected) = document_id {
            let mut matched = docs
                .iter()
                .filter(|(_, live)| live.read(|s| s.dag.document_id.as_deref() == Some(expected)));
            let (id, live) = matched
                .next()
                .ok_or("대상 문서가 열려 있지 않습니다. 원래 문서를 여세요.")?;
            if matched.next().is_some() {
                return Err("같은 고유번호의 문서가 여러 창에 열려 있습니다. list_windows에서 창을 확인하고 window와 documentId를 함께 지정하세요.".into());
            }
            return apply(id, live);
        }
        if docs.len() == 1 {
            let (id, live) = docs.first_key_value().unwrap();
            return apply(id, live);
        }
        let ids = docs.keys().cloned().collect::<Vec<_>>().join(", ");
        Err(format!("Specify a window or documentId. Open windows: [{ids}]. Use list_windows or open_window."))
    }

    pub fn resolve(&self, requested: Option<&str>) -> Result<Arc<LiveDag>, String> {
        self.with_target(requested, None, |_, live| Ok(live.clone()))
    }

    pub fn get(&self, id: &str) -> Result<Arc<LiveDag>, String> {
        self.resolve(Some(id))
    }

    pub fn remove(&self, id: &str) {
        if let Some(live) = self.entries.lock().unwrap().documents.remove(id) {
            live.state.lock().unwrap().closed = true;
            live.requests.reset();
        }
    }
}

#[cfg(test)]
mod window_tests {
    use super::*;

    struct Silent;
    impl DagNotifier for Silent {
        fn replaced(&self, _: &Dag, _: u64) {}
        fn run_changed(&self, _: &RunState) {}
    }

    #[test]
    fn opening_a_workspace_requires_a_directory_choice_in_that_window() {
        use crate::domain::{AgentKind, Workspace};
        let tmp = tempfile::tempdir().unwrap();
        let directory = tmp.path().to_str().unwrap().to_owned();
        let mut doc = Dag::empty();
        doc.ensure_document_id();
        doc.workspace = Some(Workspace {
            directory: Some(directory.clone()),
            agent: Some(AgentKind::Codex),
            session_id: Some("saved-session".into()),
        });
        let id = doc.document_id.clone().unwrap();
        let first = LiveDag::new(Box::new(Silent), Arc::default());
        let other = LiveDag::new(Box::new(Silent), Arc::default());
        let send = |live: &LiveDag, request_id: &str| {
            live.enqueue(
                &id,
                request_id.into(),
                "test".into(),
                "http://localhost".into(),
            )
        };
        for live in [&first, &other] {
            live.sync(doc.clone(), Prompts::new(), None, 0).unwrap();
            assert!(send(live, "unconfirmed").is_err());
        }
        first.confirm_directory(&id, directory.clone()).unwrap();
        let (_, epoch) = send(&first, "confirmed").unwrap();
        let job = first.requests.claim(epoch.unwrap(), "confirmed").unwrap();
        assert_eq!(job.session_id.as_deref(), Some("saved-session"));
        assert_eq!(
            std::path::Path::new(&job.directory),
            tmp.path().canonicalize().unwrap()
        );
        first
            .accept_session(epoch.unwrap(), &job, "saved-session")
            .unwrap();
        assert!(send(&other, "different-window").is_err());
        first
            .switch_document(&id, doc, Prompts::new(), None, 0)
            .unwrap();
        assert!(first.confirmed_directory().is_none());
        assert!(send(&first, "reopened").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn the_agent_that_made_a_document_fills_in_its_workspace_but_never_moves_the_users() {
        use crate::domain::{AgentKind, Workspace};
        let project = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        let workspace = |directory: &str, session: Option<&str>| Workspace {
            directory: Some(directory.to_owned()),
            agent: Some(AgentKind::Claude),
            session_id: session.map(str::to_owned),
        };
        let here = project.path().to_str().unwrap();
        let live = LiveDag::new(Box::new(Silent), Arc::default());
        assert!(live
            .adopt_workspace(workspace("relative/dir", None))
            .is_err());
        assert!(live
            .adopt_workspace(workspace(here, Some("not-a-uuid")))
            .is_err());
        live.adopt_workspace(workspace(here, None)).unwrap();
        assert_eq!(live.confirmed_directory().as_deref(), Some(here));
        // the same agent may refresh its session; another folder is the user's call
        let session = "0b6f4a52-2f8e-4c39-9e43-7f3c2a8d5e11";
        live.adopt_workspace(workspace(here, Some(session)))
            .unwrap();
        assert_eq!(
            live.read(|s| s.dag.workspace.clone())
                .unwrap()
                .session_id
                .as_deref(),
            Some(session)
        );
        assert!(live
            .adopt_workspace(workspace(elsewhere.path().to_str().unwrap(), None))
            .is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_retargeted_directory_link_requires_a_new_confirmation() {
        use crate::domain::{AgentKind, Workspace};
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let link = tmp.path().join("project");
        symlink(first.path(), &link).unwrap();
        let mut doc = Dag::empty();
        doc.ensure_document_id();
        let id = doc.document_id.clone().unwrap();
        let directory = link.to_str().unwrap().to_owned();
        doc.workspace = Some(Workspace {
            directory: Some(directory.clone()),
            agent: Some(AgentKind::Pi),
            session_id: None,
        });
        let live = LiveDag::new(Box::new(Silent), Arc::default());
        live.sync(doc, Prompts::new(), None, 0).unwrap();
        live.confirm_directory(&id, directory).unwrap();
        std::fs::remove_file(&link).unwrap();
        symlink(second.path(), &link).unwrap();
        assert!(live
            .enqueue(
                &id,
                "changed".into(),
                "test".into(),
                "http://localhost".into()
            )
            .is_err());
        assert!(live.requests.status().is_none());
    }

    #[test]
    fn an_early_agent_write_survives_a_delayed_initial_sync() {
        let live = LiveDag::new(Box::new(Silent), Arc::default());
        live.replace(Dag::empty()).unwrap(); // explicitly empty, distinct from no document on startup
        let mut stale = Dag::empty();
        stale.serial = Some(42);
        assert!(live.sync(stale, Prompts::new(), None, 0).is_err());
        live.read(|state| {
            assert!(state.initialized);
            assert_eq!(state.revision, 1);
            assert_eq!(state.dag.serial, None);
        });
    }

    #[test]
    fn replacing_the_graph_preserves_the_workspace_and_a_switch_rejects_late_syncs() {
        use crate::domain::{AgentKind, Workspace};
        let live = LiveDag::new(Box::new(Silent), Arc::default());
        let mut first = Dag::empty();
        first.ensure_document_id();
        first.workspace = Some(Workspace {
            directory: Some("/project".into()),
            agent: Some(AgentKind::Pi),
            session_id: Some("session-1".into()),
        });
        live.sync(first.clone(), Prompts::new(), None, 0).unwrap();
        live.replace(Dag::empty()).unwrap();
        live.read(|state| {
            assert_eq!(state.dag.document_id, first.document_id);
            assert_eq!(state.dag.workspace, first.workspace);
        });
        let mut second = Dag::empty();
        second.ensure_document_id();
        let revision = live
            .switch_document(
                first.document_id.as_deref().unwrap(),
                second.clone(),
                Prompts::new(),
                None,
                1,
            )
            .unwrap();
        assert!(live.sync(first.clone(), Prompts::new(), None, 1).is_err());
        assert!(live.sync(first, Prompts::new(), None, revision).is_err());
        live.read(|state| assert_eq!(state.dag, second));
    }

    #[test]
    fn windows_keep_separate_documents_and_never_reuse_closed_ids() {
        let windows = DocumentWindows::default();
        let first = windows.register(|_| Box::new(Silent));
        let second = windows.register(|_| Box::new(Silent));
        let mut doc = Dag::empty();
        doc.serial = Some(5);
        windows
            .get(&second)
            .unwrap()
            .sync(doc, Prompts::new(), None, 0)
            .unwrap();
        assert_eq!(
            windows.get(&first).unwrap().read(|state| state.dag.serial),
            None
        );
        assert_eq!(
            windows.get(&second).unwrap().read(|state| state.dag.serial),
            Some(5)
        );
        windows.remove(&first);
        assert!(windows.get(&first).is_err());
        assert_eq!(windows.register(|_| Box::new(Silent)), "w-3");
    }
}
