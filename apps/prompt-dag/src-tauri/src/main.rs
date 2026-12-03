#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod application;
mod domain;
mod inbound;
mod infrastructure;

use application::DocumentWindows;
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem, WINDOW_SUBMENU_ID},
    AppHandle, Emitter, Listener, Manager, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

fn document_window_title(id: &str) -> String {
    format!("PromptDAG · {id}")
}

fn open_document_window(app: &AppHandle) -> tauri::Result<String> {
    let windows = app.state::<Arc<DocumentWindows>>();
    let id = windows.register(|id| {
        Box::new(infrastructure::TauriNotifier {
            app: app.clone(),
            window: id.to_owned(),
        })
    });
    let mut config = app.config().app.windows[0].clone();
    config.label = id.clone();
    config.title = document_window_title(&id);
    if let Err(error) =
        WebviewWindowBuilder::from_config(app, &config).and_then(|builder| builder.build())
    {
        windows.remove(&id);
        return Err(error);
    }
    Ok(id)
}

/// Lets the MCP adapter open, close and raise the app's native windows.
struct AppWindows(AppHandle);

impl AppWindows {
    fn window(&self, id: &str) -> Result<tauri::WebviewWindow, String> {
        self.0
            .get_webview_window(id)
            .ok_or_else(|| format!("Unknown window {id}"))
    }
}

impl inbound::mcp_http::WindowShell for AppWindows {
    fn open(&self) -> Result<String, String> {
        open_document_window(&self.0).map_err(|error| error.to_string())
    }
    // close, not destroy: the webview's close handler still asks before dropping unsaved changes
    fn close(&self, id: &str) -> Result<(), String> {
        self.window(id)?.close().map_err(|error| error.to_string())
    }
    fn close_one(&self, id: &str, document: &str, confirm: bool) -> Result<String, String> {
        let reply = format!("close-reply-{}", uuid::Uuid::new_v4());
        let (send, recv) = std::sync::mpsc::sync_channel(1);
        let listener = self.0.once(reply.clone(), move |event| {
            let _ = send.send(event.payload().to_owned());
        });
        let result = self
            .0
            .emit_to(
                tauri::EventTarget::webview_window(id),
                "close-window",
                serde_json::json!({"documentId":document, "reply":reply, "confirm":confirm}),
            )
            .map_err(|e| e.to_string())
            .and_then(|_| {
                recv.recv_timeout(std::time::Duration::from_secs(5))
                    .map_err(|_| {
                        "Window did not acknowledge the request. Check list_windows.".into()
                    })
            });
        self.0.unlisten(listener);
        result
    }
    fn fit(&self, id: &str) -> Result<(), String> {
        self.0
            .emit_to(tauri::EventTarget::webview_window(id), "fit-view", ())
            .map_err(|error| error.to_string())
    }
    fn focus(&self, id: &str) -> Result<(), String> {
        let window = self.window(id)?;
        window
            .unminimize()
            .and_then(|_| window.show())
            .and_then(|_| window.set_focus())
            .map_err(|error| error.to_string())
    }
    fn zoom_mode(&self, id: &str, mode: &str) -> Result<(), String> {
        self.window(id)?;
        self.0
            .emit_to(tauri::EventTarget::webview_window(id), "zoom-mode", mode)
            .map_err(|error| error.to_string())
    }
}

const MCP_ADDR: &str = if cfg!(dev) {
    "127.0.0.1:7440"
} else {
    "127.0.0.1:7438"
};

fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--agent-worker")) {
        if let Err(error) = infrastructure::agent_worker::run_stdio() {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .menu(|app| {
            let menu = Menu::default(app)?;
            let item = MenuItem::with_id(
                app,
                "new-document-window",
                "새 창",
                true,
                Some("CmdOrCtrl+N"),
            )?;
            if let Some(window_menu) = menu.get(WINDOW_SUBMENU_ID) {
                window_menu.as_submenu_unchecked().prepend(&item)?;
            }
            Ok(menu)
        })
        .on_menu_event(|app, event| {
            if event.id() == "new-document-window" {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = open_document_window(&app) {
                        app.dialog()
                            .message(error.to_string())
                            .title("새 창을 열 수 없습니다")
                            .show(|_| {});
                    }
                });
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed) {
                window
                    .state::<Arc<DocumentWindows>>()
                    .remove(window.label());
            }
        })
        .setup(|app| {
            let windows = Arc::new(DocumentWindows::default());
            app.manage(windows.clone());
            let router = inbound::mcp_http::router(windows, AppWindows(app.handle().clone()));

            // bind here so a busy port fails the launch loudly instead of leaving a dead MCP endpoint
            // PROMPT_DAG_MCP_ADDR moves it, for a second copy of the app or the smoke test
            let address = std::env::var("PROMPT_DAG_MCP_ADDR").unwrap_or_else(|_| MCP_ADDR.into());
            let listener = std::net::TcpListener::bind(address)?;
            let address = listener.local_addr()?;
            app.manage(inbound::AgentEndpoint(format!("http://{address}/mcp")));
            listener.set_nonblocking(true)?;
            open_document_window(app.handle())?;
            tauri::async_runtime::spawn(async move {
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                axum::serve(listener, router).await.unwrap();
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            inbound::copy_agent_text,
            inbound::submit_agent_request,
            inbound::agent_request_status,
            inbound::agent_endpoint,
            inbound::choose_work_directory,
            inbound::confirm_work_directory,
            inbound::confirmed_work_directory,
            inbound::cancel_agent_request,
            inbound::open_dag,
            inbound::save_dag,
            inbound::live_dag,
            inbound::sync_dag,
            inbound::switch_dag,
            inbound::get_run_state,
            inbound::set_run_mode,
            inbound::templates
        ])
        .build(tauri::generate_context!())
        .expect("failed to build PromptDAG")
        .run(|_app, _event| {
            // macOS apps outlive their last window, so close_all_windows leaves the MCP endpoint and menu up
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = _event
            {
                api.prevent_exit();
            }
        });
}
