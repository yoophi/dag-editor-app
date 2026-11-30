#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod application;
mod domain;
mod inbound;
mod infrastructure;

use std::sync::Arc;
use tauri::Manager;

const MCP_ADDR: &str = "127.0.0.1:7438";

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let live = Arc::new(application::LiveDag::new(Box::new(
                infrastructure::TauriNotifier(app.handle().clone()),
            )));
            app.manage(live.clone());

            // bind here so a busy port fails the launch loudly instead of leaving a dead MCP endpoint
            // PROMPT_DAG_MCP_ADDR moves it, for a second copy of the app or the smoke test
            let address = std::env::var("PROMPT_DAG_MCP_ADDR").unwrap_or_else(|_| MCP_ADDR.into());
            let listener = std::net::TcpListener::bind(address)?;
            listener.set_nonblocking(true)?;
            tauri::async_runtime::spawn(async move {
                let listener = tokio::net::TcpListener::from_std(listener).unwrap();
                axum::serve(listener, inbound::mcp_http::router(live))
                    .await
                    .unwrap();
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            inbound::open_dag,
            inbound::save_dag,
            inbound::live_dag,
            inbound::sync_dag,
            inbound::templates
        ])
        .run(tauri::generate_context!())
        .expect("failed to run PromptDAG");
}
