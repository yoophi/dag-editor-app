mod run;
pub use run::{RunReport, RunState};

use crate::domain::Dag;
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
};

pub trait DocumentStore {
    fn read(&self) -> Result<Dag, String>;
    fn write(&self, document: &Dag) -> Result<(), String>;
}

pub fn open_document(store: &impl DocumentStore) -> Result<Dag, String> {
    let document = store.read()?;
    document.validate()?;
    Ok(document)
}

pub fn save_document(store: &impl DocumentStore, document: &Dag) -> Result<(), String> {
    document.validate()?;
    store.write(document)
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
    state: Mutex<WindowDocument>,
    notifier: Box<dyn DagNotifier>,
}

pub struct WindowDocument {
    pub dag: Dag,
    pub run: RunState,
    pub prompts: Prompts,
    pub path: Option<String>,
    /// Advances on agent edits, so delayed webview syncs cannot undo an edit made during startup.
    pub revision: u64,
    pub initialized: bool,
}

impl LiveDag {
    pub fn new(notifier: Box<dyn DagNotifier>) -> Self {
        Self {
            state: Mutex::new(WindowDocument {
                dag: Dag::empty(),
                run: RunState::default(),
                prompts: Prompts::new(),
                revision: 0,
                initialized: false,
                path: None,
            }),
            notifier,
        }
    }

    /// An agent replaces the DAG. The prompts stay empty until the webview recomposes them and syncs back.
    pub fn replace(&self, document: Dag) -> Result<(), String> {
        self.edit(false, |_| Ok(document))
    }

    /// An agent changes part of the DAG: `change` gets the current one and returns the next, all under one lock.
    pub fn edit(
        &self,
        status_only: bool,
        change: impl FnOnce(&Dag) -> Result<Dag, String>,
    ) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        if state.run.active && !status_only {
            return Err(
                "Structure is locked in run mode. End the run before editing the DAG.".into(),
            );
        }
        let next = change(&state.dag)?;
        next.validate()?;
        state.dag = next;
        state.prompts.clear();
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
        if revision == state.revision {
            // A pending drag, input or undo can reach Rust after an agent started the run.
            // Restore the locked document; a newer revision prevents the stale view from syncing again.
            if state.run.active && document != state.dag && !state.dag.permits_run_sync(&document) {
                state.revision += 1;
                self.notifier.replaced(&state.dag, state.revision);
                return Err("Structure is locked in run mode.".into());
            }
            state.dag = document;
            state.prompts = prompts;
            state.path = path;
            state.initialized = true;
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
        let document = Arc::new(LiveDag::new(notifier(&id)));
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

    pub fn resolve(&self, requested: Option<&str>) -> Result<Arc<LiveDag>, String> {
        let entries = self.entries.lock().unwrap();
        let docs = &entries.documents;
        if let Some(id) = requested {
            if let Some(document) = docs.get(id) {
                return Ok(document.clone());
            }
        } else if docs.len() == 1 {
            return Ok(docs.values().next().unwrap().clone());
        }
        let ids = docs
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join(", ");
        let reason = requested.map_or_else(
            || "Specify a window".to_owned(),
            |id| format!("Unknown window {id}"),
        );
        Err(format!(
            "{reason}. Open windows: [{ids}]. Use list_windows or open_window."
        ))
    }

    pub fn get(&self, id: &str) -> Result<Arc<LiveDag>, String> {
        self.resolve(Some(id))
    }

    pub fn remove(&self, id: &str) {
        self.entries.lock().unwrap().documents.remove(id);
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
    fn an_early_agent_write_survives_a_delayed_initial_sync() {
        let live = LiveDag::new(Box::new(Silent));
        live.replace(Dag::empty()).unwrap(); // explicitly empty, distinct from no document on startup
        let mut stale = Dag::empty();
        stale.serial = Some(42);
        live.sync(stale, Prompts::new(), None, 0).unwrap();
        live.read(|state| {
            assert!(state.initialized);
            assert_eq!(state.revision, 1);
            assert_eq!(state.dag.serial, None);
        });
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
