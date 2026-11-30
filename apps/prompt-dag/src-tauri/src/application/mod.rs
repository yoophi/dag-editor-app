use crate::domain::Dag;
use std::sync::Mutex;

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
    fn replaced(&self, document: &Dag);
}

/// The DAG on screen and the prompt composed from it, shared by the webview and coding agents.
pub struct LiveDag {
    state: Mutex<(Dag, String)>,
    notifier: Box<dyn DagNotifier>,
}

impl LiveDag {
    pub fn new(notifier: Box<dyn DagNotifier>) -> Self {
        Self {
            state: Mutex::new((Dag::empty(), String::new())),
            notifier,
        }
    }

    /// An agent replaces the DAG. The prompt stays empty until the webview recomposes it and syncs back.
    pub fn replace(&self, document: Dag) -> Result<(), String> {
        document.validate()?;
        let mut state = self.state.lock().unwrap();
        *state = (document, String::new());
        self.notifier.replaced(&state.0);
        Ok(())
    }

    /// The webview reports what the user sees now.
    pub fn sync(&self, document: Dag, prompt: String) -> Result<(), String> {
        document.validate()?;
        *self.state.lock().unwrap() = (document, prompt);
        Ok(())
    }

    pub fn read<T>(&self, view: impl FnOnce(&Dag, &str) -> T) -> T {
        let state = self.state.lock().unwrap();
        view(&state.0, &state.1)
    }
}
