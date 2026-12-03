import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { RunState } from "../model/run-state";
import type { Dag } from "../model/document";

export function openDocument() {
  return invoke<{ document: Dag; path: string } | null>("open_dag");
}

export function saveDocument(documentId: string, forkId: string) {
  return invoke<(AgentDocument & { path: string; savedDocument?: Dag }) | null>("save_dag", { documentId, forkId });
}

type AgentDocument = { document: Dag; revision: number };

/** Restore the latest document, including an intentionally empty DAG set before the window loaded. */
export function liveDocument() {
  return invoke<(AgentDocument & { path: string | null }) | null>("live_dag");
}

/** Reports what the user sees now, so coding agents reading over MCP get the same DAG and prompt. */
export function syncDocument(document: Dag, prompts: Record<string, string>, path: string | null, revision: number) {
  return invoke<void>("sync_dag", { document, prompts, path, revision });
}

export function switchDocument(document: Dag, prompts: Record<string, string>, path: string | null, revision: number, previousDocumentId: string) {
  return invoke<number>("switch_dag", { document, prompts, path, revision, previousDocumentId });
}

/** Calls back whenever a coding agent replaces the DAG over MCP. Resolves to the function that stops listening. */
export function onAgentDocument(apply: (change: AgentDocument) => void) {
  return getCurrentWebviewWindow().listen<AgentDocument>("dag", (event) => apply(event.payload));
}

/** The templates a new document can start from: the ones shipped with the app, then the user's own folder. */
export function listTemplates() {
  return invoke<{ name: string; document: Dag }[]>("templates");
}

export function getRunState() {
  return invoke<RunState>("get_run_state");
}

export function setRunMode(active: boolean) {
  return invoke<RunState>("set_run_mode", { active });
}

/** How the canvas zooms: `fit_view` keeps every node in view as the window is resized, `free` leaves it to the user. */
export type ZoomMode = "free" | "fit_view";

/** Calls back when an agent sets the canvas's zoom mode over MCP. */
export function onZoomMode(apply: (mode: ZoomMode) => void) {
  return getCurrentWebviewWindow().listen<ZoomMode>("zoom-mode", (event) => apply(event.payload));
}

export function onRunState(apply: (state: RunState) => void) {
  return getCurrentWebviewWindow().listen<RunState>("run-state", (event) => apply(event.payload));
}

export type CloseWindowRequest = { documentId: string; confirm: boolean; reply: string };
export function onCloseWindow(handle: (request: CloseWindowRequest) => void) {
  return getCurrentWebviewWindow().listen<CloseWindowRequest>("close-window", (event) => handle(event.payload));
}

export function replyToClose(request: CloseWindowRequest, status: "closing" | "confirmation_requested" | "blocked", reason?: string) {
  const view = getCurrentWebviewWindow();
  return view.emit(request.reply, { window: view.label, documentId: request.documentId, status, reason });
}
