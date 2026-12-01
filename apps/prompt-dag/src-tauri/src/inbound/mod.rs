pub mod mcp_http;

use crate::application::agent_requests::RequestStatus;
use crate::{
    application::{open_document, DocumentStore, DocumentWindows, Prompts, RunState, SaveOrigin},
    domain::Dag,
    infrastructure::{templates, DocumentData, FileStore},
};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, FilePath};

pub struct AgentEndpoint(pub String);

#[tauri::command]
pub fn agent_endpoint(endpoint: tauri::State<AgentEndpoint>) -> String {
    endpoint.0.clone()
}

#[tauri::command]
pub async fn choose_work_directory(app: AppHandle) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("작업 디렉터리 선택")
            .blocking_pick_folder()
            .map(|picked| picked.into_path().map_err(|error| error.to_string()))
            .transpose()
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn confirm_work_directory(
    window: tauri::WebviewWindow,
    windows: tauri::State<'_, Arc<DocumentWindows>>,
    document_id: String,
    directory: String,
) -> Result<String, String> {
    let live = windows.get(window.label())?;
    tauri::async_runtime::spawn_blocking(move || live.confirm_directory(&document_id, directory))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn confirmed_work_directory(
    window: tauri::WebviewWindow,
    windows: tauri::State<Arc<DocumentWindows>>,
    document_id: String,
) -> Result<Option<String>, String> {
    windows.with_target(Some(window.label()), Some(&document_id), |_, live| {
        Ok(live.confirmed_directory())
    })
}

#[tauri::command]
pub fn cancel_agent_request(
    window: tauri::WebviewWindow,
    windows: tauri::State<Arc<DocumentWindows>>,
    document_id: String,
    request_id: String,
) -> Result<RequestStatus, String> {
    windows.with_target(Some(window.label()), Some(&document_id), |_, live| {
        live.requests.cancel(&request_id)
    })
}

#[tauri::command]
pub fn copy_agent_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn submit_agent_request(
    window: tauri::WebviewWindow,
    windows: tauri::State<'_, Arc<DocumentWindows>>,
    endpoint: tauri::State<'_, AgentEndpoint>,
    document_id: String,
    request_id: String,
    prompt: String,
) -> Result<RequestStatus, String> {
    uuid::Uuid::parse_str(&request_id).map_err(|_| "유효한 요청 ID가 필요합니다.")?;
    let id = window.label();
    let scoped_endpoint = format!("{}/request/{id}/{request_id}", endpoint.0);
    let live = windows.get(id)?;
    let (live, status, worker) = tauri::async_runtime::spawn_blocking(move || {
        let (status, worker) = live.enqueue(&document_id, request_id, prompt, scoped_endpoint)?;
        Ok::<_, String>((live, status, worker))
    })
    .await
    .map_err(|error| error.to_string())??;
    if let Some(epoch) = worker {
        let weak = Arc::downgrade(&live);
        crate::infrastructure::agent_worker::start(
            live.requests.clone(),
            epoch,
            move |epoch, job, id| {
                weak.upgrade()
                    .ok_or("문서 창이 닫혔습니다.")?
                    .accept_session(epoch, job, id)
            },
        );
    }
    Ok(status)
}

#[tauri::command]
pub fn agent_request_status(
    window: tauri::WebviewWindow,
    windows: tauri::State<Arc<DocumentWindows>>,
    document_id: String,
) -> Result<Option<RequestStatus>, String> {
    windows.with_target(Some(window.label()), Some(&document_id), |_, live| {
        Ok(live.requests.status())
    })
}

#[derive(Serialize)]
pub struct OpenedDocument {
    document: DocumentData,
    path: String,
}

/// Window tests supply a temporary YAML path while exercising the normal open/save commands.
fn document_path(pick: impl FnOnce() -> Option<FilePath>) -> Result<Option<PathBuf>, String> {
    #[cfg(feature = "window-e2e")]
    if let Some(path) = std::env::var_os("PROMPT_DAG_E2E_DOCUMENT") {
        return Ok(Some(path.into()));
    }
    pick()
        .map(|file| file.into_path().map_err(|error| error.to_string()))
        .transpose()
}

#[tauri::command]
pub async fn open_dag(app: AppHandle) -> Result<Option<OpenedDocument>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = document_path(|| {
            app.dialog()
                .file()
                .set_title("Open DAG")
                .add_filter("DAG document", &["yaml", "yml", "json"])
                .blocking_pick_file()
        })?
        else {
            return Ok(None);
        };
        let document = open_document(&FileStore::new(path.clone()))?;
        Ok(Some(OpenedDocument {
            document: DocumentData::from(&document),
            path: path.to_string_lossy().into_owned(),
        }))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_dag(
    app: AppHandle,
    window: tauri::WebviewWindow,
    windows: tauri::State<'_, Arc<DocumentWindows>>,
    document_id: String,
    fork_id: String,
) -> Result<Option<SaveReceipt>, String> {
    let windows = windows.inner().clone();
    let label = window.label().to_owned();
    let origin = windows.with_target(Some(&label), Some(&document_id), |_, live| {
        Ok(live.save_origin())
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app
            .dialog()
            .file()
            .set_title("Save DAG")
            .add_filter("DAG document", &["yaml", "yml", "json"])
            .set_file_name("Untitled.dag.yaml");
        if let Some(previous_path) = origin.path.as_deref().map(Path::new) {
            if let Some(name) = previous_path.file_name().and_then(|name| name.to_str()) {
                dialog = dialog.set_file_name(name);
            }
            if let Some(directory) = previous_path.parent() {
                dialog = dialog.set_directory(directory);
            }
        }

        let chosen = document_path(|| dialog.blocking_save_file())?;
        finish_save(&windows, &label, &document_id, &origin, chosen, &fork_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn finish_save(
    windows: &DocumentWindows,
    label: &str,
    document_id: &str,
    origin: &SaveOrigin,
    chosen: Option<PathBuf>,
    fork_id: &str,
) -> Result<Option<SaveReceipt>, String> {
    let Some(path) = chosen else { return Ok(None) };
    let store = FileStore::new(path.clone());
    let saved = windows.save_selected((label, document_id), origin, &path, fork_id, |dag| {
        store.stage(dag)
    })?;
    Ok(Some(SaveReceipt {
        document: DocumentData::from(&saved.live),
        saved_document: saved.disk.as_ref().map(DocumentData::from),
        revision: saved.revision,
        path: path.to_string_lossy().into_owned(),
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveReceipt {
    document: DocumentData,
    #[serde(skip_serializing_if = "Option::is_none")]
    saved_document: Option<DocumentData>,
    revision: u64,
    path: String,
}

#[derive(Serialize)]
pub struct LiveSnapshot {
    document: DocumentData,
    revision: u64,
    path: Option<String>,
}

/// The webview asks on load, in case an agent set a DAG before the window was listening.
#[tauri::command]
pub fn live_dag(
    window: tauri::WebviewWindow,
    windows: tauri::State<Arc<DocumentWindows>>,
) -> Result<Option<LiveSnapshot>, String> {
    Ok(windows.get(window.label())?.read(|state| {
        state.initialized.then(|| LiveSnapshot {
            document: DocumentData::from(&state.dag),
            revision: state.revision,
            path: state.path.clone(),
        })
    }))
}

/// The webview reports every edit so agents reading over MCP see what the user sees.
#[tauri::command]
pub fn sync_dag(
    window: tauri::WebviewWindow,
    windows: tauri::State<Arc<DocumentWindows>>,
    document: DocumentData,
    prompts: Prompts,
    path: Option<String>,
    revision: u64,
) -> Result<(), String> {
    windows.with_target(Some(window.label()), None, |_, live| {
        live.sync(Dag::from(document), prompts, path, revision)
    })
}

#[tauri::command]
pub fn switch_dag(
    window: tauri::WebviewWindow,
    windows: tauri::State<Arc<DocumentWindows>>,
    previous_document_id: String,
    document: DocumentData,
    prompts: Prompts,
    path: Option<String>,
    revision: u64,
) -> Result<u64, String> {
    windows.with_target(Some(window.label()), None, |_, live| {
        live.switch_document(
            &previous_document_id,
            Dag::from(document),
            prompts,
            path,
            revision,
        )
    })
}

#[tauri::command]
pub fn get_run_state(
    window: tauri::WebviewWindow,
    windows: tauri::State<Arc<DocumentWindows>>,
) -> Result<RunState, String> {
    Ok(windows.get(window.label())?.read(|state| state.run.clone()))
}

#[tauri::command]
pub fn set_run_mode(
    window: tauri::WebviewWindow,
    windows: tauri::State<Arc<DocumentWindows>>,
    active: bool,
) -> Result<RunState, String> {
    Ok(windows.get(window.label())?.set_run_mode(active))
}

#[derive(Serialize)]
pub struct TemplateData {
    name: String,
    document: DocumentData,
}

/// The templates shipped with the app, then the ones in the `templates` folder of the app's config directory.
#[tauri::command]
pub fn templates(app: AppHandle) -> Vec<TemplateData> {
    let own = app
        .path()
        .app_config_dir()
        .map(|folder| templates::from_folder(&folder.join("templates")))
        .unwrap_or_default();
    templates::built_in()
        .into_iter()
        .chain(own)
        .map(|template| TemplateData {
            name: template.name,
            document: DocumentData::from(&template.document),
        })
        .collect()
}

#[cfg(test)]
mod save_tests {
    use super::*;
    use crate::{
        application::{agent_requests::AgentJob, DagNotifier, DocumentStore},
        domain::{AgentKind, Workspace},
    };
    struct Quiet;
    impl DagNotifier for Quiet {
        fn replaced(&self, _: &Dag, _: u64) {}
        fn run_changed(&self, _: &RunState) {}
    }

    #[test]
    fn a_picker_cancels_or_commits_to_the_same_live_document() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("original.yaml");
        let copy = temp.path().join("copy.json");
        let windows = DocumentWindows::default();
        let window = windows.register(|_| Box::new(Quiet));
        let live = windows.get(&window).unwrap();
        let mut graph = Dag::empty();
        graph.ensure_document_id();
        graph.workspace = Some(Workspace {
            directory: Some(temp.path().to_string_lossy().into_owned()),
            agent: Some(AgentKind::Pi),
            session_id: Some("original-session".into()),
        });
        let id = graph.document_id.clone().unwrap();
        let fork = uuid::Uuid::new_v4().to_string();
        live.sync(graph.clone(), Default::default(), None, 0)
            .unwrap();
        let pick =
            |origin: &SaveOrigin, path| finish_save(&windows, &window, &id, origin, path, &fork);
        let first = live.save_origin();
        assert!(pick(&first, None).unwrap().is_none());
        assert_eq!(
            live.read(|s| (s.dag.clone(), s.revision, s.path.clone())),
            (graph.clone(), 0, None)
        );
        pick(&first, Some(source.clone())).unwrap();
        assert_eq!(FileStore::new(source.clone()).read().unwrap(), graph);
        let prior = live.save_origin();
        assert!(pick(&prior, Some(temp.path().join("missing/dir/copy.yaml"))).is_err());
        assert_eq!(live.read(|s| s.revision), 1);
        live.edit_at(None, false, |current| {
            let mut modified = current.clone();
            modified.serial = Some(17);
            Ok(modified)
        })
        .unwrap();
        pick(&prior, Some(source.clone())).unwrap();
        let original = FileStore::new(source.clone()).read().unwrap();
        assert_eq!(original.document_id.as_deref(), Some(id.as_str()));
        assert_eq!(original.serial, Some(17));
        assert_eq!(original.workspace, graph.workspace);

        let pick_copy = live.save_origin();
        let revision = live.read(|s| s.revision);
        live.switch_document(
            &id,
            original.clone(),
            Default::default(),
            Some(source.to_string_lossy().into()),
            revision,
        )
        .unwrap();
        assert!(pick(&pick_copy, Some(copy.clone())).is_err());
        assert!(!copy.exists());
        let pick_copy = live.save_origin();
        // Agent edits while the dialog is up go into the saved copy.
        live.edit_at(None, false, |dag| {
            let mut next = dag.clone();
            next.serial = Some(19);
            Ok(next)
        })
        .unwrap();
        let before = live.read(|s| s.revision);
        let job = AgentJob {
            request_id: "previous".into(),
            document_id: id.clone(),
            agent: AgentKind::Pi,
            directory: temp.path().to_string_lossy().into(),
            session_id: Some("original-session".into()),
            prompt: "edit".into(),
            endpoint: "unused".into(),
        };
        let epoch = live.requests.submit(job.clone()).unwrap().1.unwrap();
        assert!(pick(&pick_copy, Some(copy.clone())).is_err()); // queued
        live.requests.claim(epoch, "previous").unwrap();
        assert!(pick(&pick_copy, Some(copy.clone())).is_err()); // running
        assert!(!copy.exists());
        live.requests
            .finish(epoch, "previous", Ok("complete".into()));
        let receipt = pick(&pick_copy, Some(copy.clone())).unwrap().unwrap();
        let saved_copy = FileStore::new(copy.clone()).read().unwrap();
        assert_eq!(saved_copy.document_id.as_deref(), Some(fork.as_str()));
        assert_eq!(saved_copy.serial, Some(19));
        let ws = saved_copy.workspace.as_ref().unwrap();
        assert_eq!(ws.agent, Some(AgentKind::Pi));
        assert!(ws.session_id.is_none());
        assert_eq!(ws.directory, original.workspace.as_ref().unwrap().directory);
        assert_eq!(live.read(|s| s.dag.clone()), saved_copy);
        assert_eq!(Dag::from(receipt.document), saved_copy);
        assert_eq!(FileStore::new(source).read().unwrap(), original);
        assert!(live
            .sync(original, Default::default(), None, before)
            .is_err());
        assert!(live.accept_session(epoch, &job, "late").is_err());
        assert!(live.read(|s| s.dag.workspace.as_ref().unwrap().session_id.is_none()));
    }
}
