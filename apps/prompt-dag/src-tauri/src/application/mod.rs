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

/// The execution prompt in each format the webview composes, keyed by the format's name.
pub type Prompts = std::collections::HashMap<String, String>;

/// The DAG on screen and the prompts composed from it, shared by the webview and coding agents.
pub struct LiveDag {
    state: Mutex<(Dag, Prompts)>,
    notifier: Box<dyn DagNotifier>,
}

impl LiveDag {
    pub fn new(notifier: Box<dyn DagNotifier>) -> Self {
        Self {
            state: Mutex::new((Dag::empty(), Prompts::new())),
            notifier,
        }
    }

    /// An agent replaces the DAG. The prompts stay empty until the webview recomposes them and syncs back.
    pub fn replace(&self, document: Dag) -> Result<(), String> {
        document.validate()?;
        let mut state = self.state.lock().unwrap();
        *state = (document, Prompts::new());
        self.notifier.replaced(&state.0);
        Ok(())
    }

    /// An agent changes part of the DAG: `change` gets the current one and returns the next, all under one lock.
    pub fn edit(&self, change: impl FnOnce(&Dag) -> Result<Dag, String>) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        let next = change(&state.0)?;
        next.validate()?;
        *state = (next, Prompts::new());
        self.notifier.replaced(&state.0);
        Ok(())
    }

    /// The webview reports what the user sees now.
    pub fn sync(&self, document: Dag, prompts: Prompts) -> Result<(), String> {
        document.validate()?;
        *self.state.lock().unwrap() = (document, prompts);
        Ok(())
    }

    pub fn read<T>(&self, view: impl FnOnce(&Dag, &Prompts) -> T) -> T {
        let state = self.state.lock().unwrap();
        view(&state.0, &state.1)
    }
}
