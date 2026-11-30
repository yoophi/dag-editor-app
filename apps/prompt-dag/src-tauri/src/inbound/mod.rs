pub mod mcp_http;

use crate::{
    application::{open_document, save_document, LiveDag, Prompts},
    domain::Dag,
    infrastructure::{DocumentData, FileStore},
};
use serde::Serialize;
use std::{path::Path, sync::Arc};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize)]
pub struct OpenedDocument {
    document: DocumentData,
    path: String,
}

#[tauri::command]
pub async fn open_dag(app: AppHandle) -> Result<Option<OpenedDocument>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(selected) = app
            .dialog()
            .file()
            .set_title("Open DAG")
            .add_filter("DAG document", &["yaml", "yml", "json"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = selected.into_path().map_err(|error| error.to_string())?;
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
    document: DocumentData,
    previous_path: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let document = Dag::from(document);
        let mut dialog = app
            .dialog()
            .file()
            .set_title("Save DAG")
            .add_filter("DAG document", &["yaml", "yml", "json"])
            .set_file_name("Untitled.dag.yaml");
        if let Some(previous_path) = previous_path.as_deref().map(Path::new) {
            if let Some(name) = previous_path.file_name().and_then(|name| name.to_str()) {
                dialog = dialog.set_file_name(name);
            }
            if let Some(directory) = previous_path.parent() {
                dialog = dialog.set_directory(directory);
            }
        }

        let Some(selected) = dialog.blocking_save_file() else {
            return Ok(None);
        };
        let path = selected.into_path().map_err(|error| error.to_string())?;
        save_document(&FileStore::new(path.clone()), &document)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The webview asks on load, in case an agent set a DAG before the window was listening.
#[tauri::command]
pub fn live_dag(live: tauri::State<Arc<LiveDag>>) -> DocumentData {
    live.read(|document, _| DocumentData::from(document))
}

/// The webview reports every edit so agents reading over MCP see what the user sees.
#[tauri::command]
pub fn sync_dag(
    live: tauri::State<Arc<LiveDag>>,
    document: DocumentData,
    prompts: Prompts,
) -> Result<(), String> {
    live.sync(Dag::from(document), prompts)
}
