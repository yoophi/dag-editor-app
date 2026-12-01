pub mod mcp_http;

use crate::application::agent_requests::RequestStatus;
use crate::{
    application::{open_document, save_document, DocumentWindows, Prompts, RunState},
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
pub fn copy_agent_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn submit_agent_request(
    window: tauri::WebviewWindow,
    windows: tauri::State<Arc<DocumentWindows>>,
    endpoint: tauri::State<AgentEndpoint>,
    document_id: String,
    request_id: String,
    prompt: String,
) -> Result<RequestStatus, String> {
    let (live, status, worker) = windows.with_target(None, Some(&document_id), |id, live| {
        if id != window.label() {
            return Err("현재 창에 연결된 문서가 바뀌었습니다.".into());
        }
        uuid::Uuid::parse_str(&request_id).map_err(|_| "유효한 요청 ID가 필요합니다.")?;
        let scoped_endpoint = format!("{}/request/{request_id}", endpoint.0);
        let (status, worker) = live.enqueue(&document_id, request_id, prompt, scoped_endpoint)?;
        Ok((live.clone(), status, worker))
    })?;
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

        let Some(path) = document_path(|| dialog.blocking_save_file())? else {
            return Ok(None);
        };
        save_document(&FileStore::new(path.clone()), &document)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|error| error.to_string())?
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
