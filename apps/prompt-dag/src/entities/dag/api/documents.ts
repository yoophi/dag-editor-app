import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { Dag } from "../model/document";

export function openDocument() {
  return invoke<{ document: Dag; path: string } | null>("open_dag");
}

export function saveDocument(document: Dag, previousPath: string | null) {
  return invoke<string | null>("save_dag", { document, previousPath });
}

/** The DAG a coding agent may have set before this window started listening; empty when none did. */
export function liveDocument() {
  return invoke<Dag>("live_dag");
}

/** Reports what the user sees now, so coding agents reading over MCP get the same DAG and prompt. */
export function syncDocument(document: Dag, prompts: Record<string, string>) {
  return invoke<void>("sync_dag", { document, prompts });
}

/** Calls back whenever a coding agent replaces the DAG over MCP. Resolves to the function that stops listening. */
export function onAgentDocument(apply: (document: Dag) => void) {
  return getCurrentWebviewWindow().listen<Dag>("dag", (event) => apply(event.payload));
}

/** The templates a new document can start from: the ones shipped with the app, then the user's own folder. */
export function listTemplates() {
  return invoke<{ name: string; document: Dag }[]>("templates");
}
