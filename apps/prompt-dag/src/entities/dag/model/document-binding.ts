import type { Dag, Workspace } from "./document";

/** Templates contribute graph content only. Opening a legacy file allocates its ID for the next save. */
export function documentBinding(source: Dag, template = false) {
  return {
    // a template's name is the template's, not the new document's
    title: template ? undefined : source.title,
    documentId: (!template && source.documentId) || crypto.randomUUID(),
    workspace: template ? undefined : source.workspace,
  };
}

/** A provider's session belongs to the working directory in which it was created. */
export function workspaceAfterChange(previous: Workspace | undefined, next: Workspace | undefined) {
  if (!next?.directory && !next?.agent) return undefined;
  return {
    directory: next.directory,
    agent: next.agent,
    sessionId: previous?.directory === next.directory && previous?.agent === next.agent ? next.sessionId : undefined,
  };
}

// File/MCP objects and React Flow objects can put the same properties in different orders.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return Object.keys({ ...left, ...right }).every((key) => same(left[key], right[key]));
}

export function sameCanvas(a: Dag, b: Dag) {
  return a.serial === b.serial && same(a.nodes, b.nodes) && same(a.edges, b.edges)
    && same(a.blocks ?? [], b.blocks ?? []);
}

/** Preserve unsent local edits when an agent writes before the pending debounce has fired. */
export function applyAgentDocument(base: Dag, local: Dag, remote: Dag) {
  const conflicts: string[] = [];
  function merge<T>(before: T, here: T, there: T, label: string): T {
    if (same(here, before) || same(here, there)) return there;
    if (!same(there, before)) conflicts.push(label);
    return here;
  }
  function items<T>(original: T[], current: T[], received: T[], id: (item: T) => string): T[] {
    const indexed = (list: T[]) => new Map(list.map((item) => [id(item), item]));
    const before = indexed(original), here = indexed(current), there = indexed(received);
    return [...new Set([...there.keys(), ...here.keys()])].flatMap((key) => {
      const value = merge(before.get(key), here.get(key), there.get(key), key);
      return value === undefined ? [] : [value];
    });
  }
  const nodes = items(base.nodes, local.nodes, remote.nodes, (n) => n.id);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = items(base.edges, local.edges, remote.edges, (e) => JSON.stringify([e.source, e.target])).filter((e) => {
    if (nodeIds.has(e.source) && nodeIds.has(e.target)) return true;
    conflicts.push(e.source + " → " + e.target);
    return false;
  });
  const blocks = items(base.blocks ?? [], local.blocks ?? [], remote.blocks ?? [], (b) => b.id);
  const document = {
    ...remote, nodes, edges, blocks: blocks.length ? blocks : undefined,
    workspace: merge(base.workspace, local.workspace, remote.workspace, "작업 설정"),
    serial: Math.max(local.serial ?? 0, remote.serial ?? 0) || undefined,
  };
  return { document, remote, conflicts };
}
