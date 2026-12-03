import { expect, test } from "vitest";
import { applyAgentDocument, documentBinding, sameCanvas, workspaceAfterChange } from "./document-binding";
import { fromDag, starter, toDag, type Workspace } from "./document";

test("root identity survives an open and every template instance starts its own workspace", () => {
  const saved = { ...starter, ...documentBinding(starter), workspace: { directory: "/project", agent: "pi" as const, sessionId: "conversation" } };
  expect(documentBinding(saved)).toEqual({ documentId: saved.documentId, workspace: saved.workspace });
  const template = documentBinding(saved, true);
  expect(template.documentId).toMatch(/^[0-9a-f-]{36}$/);
  expect(template.workspace).toBeUndefined();
  expect(template.documentId).not.toBe(saved.documentId);
  expect(template.documentId).not.toBe(documentBinding(saved, true).documentId);
});

test("directory and agent changes clear the old provider's session", () => {
  const binding: Workspace = { directory: "/repo", agent: "codex", sessionId: "session-A" };
  expect(workspaceAfterChange(binding, { ...binding, directory: "/other" })?.sessionId).toBeUndefined();
  expect(workspaceAfterChange(binding, { ...binding, agent: "claude" })?.sessionId).toBeUndefined();
  expect(workspaceAfterChange(binding, { ...binding, sessionId: "new" })?.sessionId).toBe("new");
});

test("a remote edit during debounce merges independent node and workspace changes", () => {
  const canvas = fromDag(starter);
  const base = { ...toDag(canvas.nodes, canvas.edges), ...documentBinding(starter) };
  const local = { ...base, workspace: { directory: "/project" }, nodes: base.nodes.map((node, i) => i === 0 ? { ...node, title: "mine" } : node) };
  const remote = { ...base, nodes: base.nodes.map((node, i) => i === 1 ? { ...node, title: "theirs" } : node) };
  const merged = applyAgentDocument(base, local, remote);
  expect(merged.conflicts).toEqual([]);
  expect(merged.document.nodes.slice(0, 2).map((n) => n.title)).toEqual(["mine", "theirs"]);
  expect(merged.document.workspace).toEqual(local.workspace);
  remote.nodes[0] = { ...remote.nodes[0], title: "collision" };
  const conflict = applyAgentDocument(base, local, remote);
  expect(conflict.conflicts).toEqual([base.nodes[0].id]);
  expect(conflict.document.nodes[0].title).toBe("mine");
});

test("a session receipt preserves the canvas while an edge edit changes it", () => {
  const document = { ...starter, ...documentBinding(starter) };
  expect(sameCanvas(document, { ...document, workspace: { sessionId: "session" } })).toBe(true);
  expect(sameCanvas(document, { ...document, edges: [] })).toBe(false);
});

test("a document keeps its title, a new document from a template does not take the template's", () => {
  const titled = { version: 2 as const, title: "배포 계획", nodes: [], edges: [] };
  expect(documentBinding(titled).title).toBe("배포 계획");
  expect(documentBinding(titled, true).title).toBeUndefined();
});
