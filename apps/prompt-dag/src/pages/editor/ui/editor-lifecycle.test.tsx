// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlowProvider } from "@xyflow/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { agentRequestStatus, type Dag } from "../../../entities/dag";
import * as files from "../../../entities/dag/api/documents";
import { useEditor } from "../../../features/edit-dag";
import { AgentPanel } from "./agent-panel";

const nativeWindow = vi.hoisted(() => ({ label: "w-test", onCloseRequested: vi.fn(), destroy: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), isTauri: () => true, invoke: async () => null,
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => nativeWindow }));
vi.mock("../../../entities/dag/api/documents");
vi.mock("../../../entities/dag/api/agent-requests", { spy: true });

type Edit = { document: Dag; revision: number };
type Editor = ReturnType<typeof useEditor>;
let editor: Editor;
let root: Root;
let emit: (edit: Edit) => void;
let container: HTMLElement;
const cleanInput = () => container.querySelector("textarea") as HTMLTextAreaElement;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function sample(): Dag {
  return {
    version: 2, documentId: crypto.randomUUID(),
    nodes: ["local", "remote"].map((id) => ({ id, title: id, prompt: "", x: 0, y: 0 })), edges: [],
    workspace: { directory: "/project", agent: "pi", sessionId: "conversation" },
  };
}

function title(document: Dag, id: string, text: string): Dag {
  return { ...document, nodes: document.nodes.map((node) => node.id === id ? { ...node, title: text } : node) };
}

function EditorProbe() {
  editor = useEditor();
  return <AgentPanel key={`${editor.dag.documentId}:${editor.documentGeneration}`} editor={editor} visible />;
}

async function typeDraft(value: string) {
  await act(async () => {
    const field = cleanInput();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function open(document: Dag, revision: number, path = "/A.yaml") {
  vi.mocked(files.openDocument).mockResolvedValueOnce({ document, path });
  vi.mocked(files.switchDocument).mockResolvedValueOnce(revision);
  await act(async () => { editor.open(); });
}

async function closeWindow() {
  const preventDefault = vi.fn();
  const handler = nativeWindow.onCloseRequested.mock.calls[0][0];
  await act(async () => { await handler({ preventDefault }); });
  return preventDefault;
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.mocked(files.onAgentDocument).mockImplementation(async (listener) => { emit = listener; return () => {}; });
  vi.mocked(files.onCloseWindow).mockResolvedValue(() => {});
  vi.mocked(files.onRunState).mockResolvedValue(() => {});
  vi.mocked(files.getRunState).mockResolvedValue({ active: false, failures: {}, branches: {} });
  vi.mocked(files.listTemplates).mockResolvedValue([]);
  vi.mocked(files.liveDocument).mockResolvedValue(null);
  vi.mocked(agentRequestStatus).mockResolvedValue(null);
  nativeWindow.onCloseRequested.mockResolvedValue(() => {});
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(<ReactFlowProvider><EditorProbe /></ReactFlowProvider>); });
  expect(editor.documentReady).toBe(true);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("open applies the newest buffered edit for the incoming UUID and filters old-window events", async () => {
  const a = sample(), b = sample();
  await open(a, 1);
  expect(editor.dirty).toBe(false);
  await typeDraft("discard with confirmation");
  const switchReply = deferred<number>();
  vi.mocked(files.openDocument).mockResolvedValueOnce({ document: b, path: "/B.yaml" });
  vi.mocked(files.switchDocument).mockReturnValueOnce(switchReply.promise);
  await act(async () => { editor.open(); });
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("작성 중인 에이전트 입력"));
  expect(editor.pending).toBe(true);
  expect(editor.dag.documentId).toBe(a.documentId);
  await act(async () => {
    emit({ document: title(b, "remote", "newer change"), revision: 4 });
    emit({ document: title(b, "remote", "older change"), revision: 3 });
    switchReply.resolve(2);
  });
  expect(editor.path).toBe("/B.yaml");
  expect(editor.dag.nodes[1].title).toBe("newer change");
  expect(editor.revision).toBe(4);
  expect(editor.dirty).toBe(true);
  expect(cleanInput().value).toBe("");
  await act(async () => { emit({ document: title(a, "remote", "late change for A"), revision: 8 }); });
  expect(editor.dag.documentId).toBe(b.documentId);
  expect(editor.revision).toBe(4);
});

test("a rejected open keeps the outgoing document, its pending edits and the request draft", async () => {
  const a = sample(), b = sample();
  await open(a, 1);
  await typeDraft("keep my draft");
  const switchReply = deferred<number>();
  vi.mocked(files.openDocument).mockResolvedValueOnce({ document: b, path: "/B.yaml" });
  vi.mocked(files.switchDocument).mockReturnValueOnce(switchReply.promise);
  await act(async () => { editor.open(); });
  await act(async () => { editor.setStatus("local", "doing"); });
  await act(async () => {
    emit({ document: title(a, "remote", "current document edit"), revision: 2 });
    emit({ document: b, revision: 3 });
    switchReply.reject(new Error("document changed during selection"));
  });
  expect(editor.error).toContain("document changed during selection");
  expect(editor.path).toBe("/A.yaml");
  expect(editor.dag.documentId).toBe(a.documentId);
  expect(editor.dag.nodes[0].status).toBe("doing");
  expect(editor.dag.nodes[1].title).toBe("current document edit");
  expect(editor.revision).toBe(2);
  expect(editor.dirty).toBe(true);
  expect(cleanInput().value).toBe("keep my draft");
});

test("Save As merges source and fork MCP revisions with an unsynced local edit and carries the draft", async () => {
  const source = sample();
  await open(source, 1);
  const saveReply = deferred<Edit & { path: string }>();
  vi.mocked(files.saveDocument).mockReturnValueOnce(saveReply.promise);
  await act(async () => { editor.save(); });
  const [sourceId, forkId] = vi.mocked(files.saveDocument).mock.calls[0];
  expect(sourceId).toBe(source.documentId);
  expect(editor.pending).toBe(true);
  await typeDraft("draft written while choosing a file");
  await act(async () => { editor.setStatus("local", "doing"); });
  const sourceEdit = title(source, "remote", "manual edit to source");
  await act(async () => { emit({ document: sourceEdit, revision: 2 }); });
  expect(editor.dag.nodes[0].status).toBe("doing");
  expect(editor.dag.nodes[1].title).toBe("manual edit to source");
  const disk = { ...sourceEdit, documentId: forkId, workspace: { ...source.workspace, sessionId: undefined } };
  await act(async () => {
    emit({ document: title(disk, "remote", "manual edit to fork"), revision: 4 });
    saveReply.resolve({ document: disk, revision: 3, path: "/fork.yaml" });
  });
  expect(editor.pending).toBe(false);
  expect(editor.dag.documentId).toBe(forkId);
  expect(editor.dag.workspace?.sessionId).toBeUndefined();
  expect(editor.path).toBe("/fork.yaml");
  expect(editor.dag.nodes[0].status).toBe("doing");
  expect(editor.dag.nodes[1].title).toBe("manual edit to fork");
  expect(editor.revision).toBe(4);
  expect(editor.dirty).toBe(true);
  expect(cleanInput().value).toBe("draft written while choosing a file");
  expect(editor.agentInput.current.draft).toBe(true);
  await act(async () => { emit({ document: source, revision: 5 }); });
  await act(async () => { await editor.syncNow(); });
  expect(vi.mocked(files.syncDocument).mock.lastCall).toEqual([editor.dag, editor.prompts, "/fork.yaml", 4]);
  vi.mocked(files.saveDocument).mockResolvedValueOnce({ document: editor.dag, revision: 4, path: "/fork.yaml" });
  await act(async () => { editor.save(); });
  expect(editor.dirty).toBe(false);
});

test.each(["same file", "fork"])("a %s save keeps the disk snapshot distinct from MCP edits made during the write", async (destination) => {
  const source = sample();
  await open(source, 1);
  vi.mocked(files.saveDocument).mockImplementationOnce(async (id, forkId) => {
    const fork = destination === "fork";
    const disk = { ...source, documentId: fork ? forkId : id,
      workspace: fork ? { ...source.workspace, sessionId: undefined } : source.workspace };
    return {
      document: title(disk, "remote", "edited during disk I/O"), savedDocument: disk,
      revision: 2, path: fork ? "/fork.yaml" : "/A.yaml",
    };
  });
  await act(async () => { editor.save(); });
  expect(editor.dag.nodes[1].title).toBe("edited during disk I/O");
  expect(editor.dirty).toBe(true);
  // The next native edit builds on the committed graph, not the older disk snapshot.
  const next = title(editor.dag, "remote", "next MCP edit");
  await act(async () => { emit({ document: next, revision: 3 }); });
  expect(editor.dag.nodes[1].title).toBe("next MCP edit");
  expect(editor.error).toBeNull();
});

test("a status lookup failure offers an explicit close decision and protects drafts and dirty changes", async () => {
  await open(sample(), 1);
  await act(async () => editor.setStatus("local", "doing"));
  await typeDraft("unsent");
  vi.mocked(agentRequestStatus).mockRejectedValue(new Error("transport unavailable"));
  vi.mocked(window.confirm).mockReturnValue(false);
  expect(await closeWindow()).toHaveBeenCalledOnce();
  const warning = vi.mocked(window.confirm).mock.lastCall?.[0];
  expect(warning).toContain("에이전트 요청 상태");
  expect(warning).toContain("저장하지 않은 문서 변경");
  expect(warning).toContain("작성 중인 에이전트 입력");
  expect(cleanInput().value).toBe("unsent");
  vi.mocked(window.confirm).mockReturnValue(true);
  expect(await closeWindow()).not.toHaveBeenCalled();
  vi.mocked(window.confirm).mockClear();
  await act(async () => { editor.open(); });
  expect(files.openDocument).toHaveBeenCalledTimes(1);
  expect(editor.error).toContain("transport unavailable");
  expect(window.confirm).not.toHaveBeenCalled();
  vi.mocked(agentRequestStatus).mockResolvedValue({ documentId: editor.dag.documentId, requestId: "r", state: "running", message: null });
  expect(await closeWindow()).toHaveBeenCalledOnce();
  expect(window.confirm).not.toHaveBeenCalled();
});

test("MCP close identifies drafts without a dialog, honors a cancellation and closes an approved window", async () => {
  const a = sample();
  await open(a, 1);
  await typeDraft("draft to keep");
  const close = vi.mocked(files.onCloseWindow).mock.calls[0][0];
  const request = { documentId: a.documentId!, reply: "receipt", confirm: false };
  const send = async (confirm: boolean) => { await act(async () => { await close({ ...request, confirm }); }); };
  await send(false);
  expect(files.replyToClose).toHaveBeenLastCalledWith(request, "blocked", "작성 중인 에이전트 입력");
  expect(window.confirm).not.toHaveBeenCalled();
  // The Tauri dialog plugin replaces window.confirm with an asynchronous native dialog.
  vi.mocked(window.confirm).mockImplementation((() => Promise.resolve(false)) as unknown as typeof window.confirm);
  await send(true);
  expect(nativeWindow.destroy).not.toHaveBeenCalled();
  expect(cleanInput().value).toBe("draft to keep");
  vi.mocked(window.confirm).mockReturnValue(true);
  await send(true);
  expect(nativeWindow.destroy).toHaveBeenCalledTimes(1);
});
