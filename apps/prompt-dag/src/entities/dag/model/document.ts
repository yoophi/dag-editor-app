import { Position, type Edge, type Node } from "@xyflow/react";

/** A step, or a background block (`type: "block"`) that only carries a label and a colour. */
export type DagNode = Node<{ label: string; prompt: string; color?: string; locked?: boolean; dag?: Dag; thenDown?: boolean }>;
type Point = { x: number; y: number };
/** `bend` is where the user dragged the line's grip, as an offset from the midpoint between its two ends. */
/** How a line is drawn; a curve when left out. `step` turns at right angles. */
export type EdgeShape = "straight" | "step";
export type DagEdge = Edge<{ bend?: Point; shape?: EdgeShape; maxLoops?: number }, "bend">;

/** The two exits of a condition. (Version 1 called them yes and no, which YAML 1.1 tools read as booleans.) */
export type Branch = "then" | "else";
export const branchLabels: Record<Branch, string> = { then: "참", else: "거짓" };

export type Kind = "task" | "condition" | "subdag" | "context";
/**
 * A `subdag` step carries a nested DAG in `dag` and is drawn as one box.
 * `thenDown` turns a condition for a vertical stack: 참 leaves at the bottom and 거짓 on the right.
 * A `context` node is not a step: it holds guidance, for the whole DAG or for the steps its lines point at.
 */
type Step = { id: string; kind?: Kind; title: string; prompt: string; x: number; y: number; dag?: Dag; color?: string; thenDown?: boolean };
/**
 * `back` marks a condition branch that returns to an earlier step; it is a loop, so ordering and cycle checks skip it.
 * `maxLoops` caps how often that loop may be taken before the agent must stop and report.
 */
type Link = { source: string; target: string; branch?: Branch; back?: boolean; bend?: Point; shape?: EdgeShape; maxLoops?: number };
/** A coloured rectangle drawn behind the nodes to group them visually; it takes no part in the order. */
/** A `locked` block holds the nodes on it: they move with it and cannot be picked one by one. */
type Block = { id: string; title: string; color: string; x: number; y: number; width: number; height: number; locked?: boolean };
export type Dag = { version: 2; nodes: Step[]; edges: Link[]; blocks?: Block[] };

export const maxNodes = 1_000;
export const maxTitleLength = 160;
export const maxPromptLength = 20_000;
export const defaultBlockColor = "#7c9cbf";

/** Ghosts stand in for what surrounds a sub DAG while it is edited alone. They are drawn but never saved. */
export const isGhost = (id: string) => id.startsWith("ghost:");

export function toDag(nodes: DagNode[], edges: DagEdge[]): Dag {
  const blocks = nodes.filter((node) => node.type === "block").map((node) => ({
    id: node.id, title: node.data.label, color: node.data.color ?? defaultBlockColor, ...node.position,
    width: node.width ?? node.measured?.width ?? 0, height: node.height ?? node.measured?.height ?? 0,
    locked: node.data.locked || undefined,
  }));
  return {
    version: 2,
    blocks: blocks.length > 0 ? blocks : undefined,
    nodes: nodes.filter((node) => node.type !== "block" && !isGhost(node.id)).map((node) => ({
      id: node.id, kind: node.type === "condition" || node.type === "subdag" || node.type === "context" ? node.type : undefined,
      dag: node.data.dag, color: node.data.color, thenDown: node.data.thenDown || undefined, title: node.data.label, prompt: node.data.prompt, x: node.position.x, y: node.position.y,
    })),
    edges: edges.filter((edge) => !isGhost(edge.source) && !isGhost(edge.target)).map(({ source, target, sourceHandle, animated, data }) => ({
      source, target, branch: (sourceHandle as Branch | null) ?? undefined, back: animated || undefined, bend: data?.bend, shape: data?.shape, maxLoops: data?.maxLoops,
    })),
  };
}

/** Whether a point lies on a block. A node belongs to a locked block when its top-left corner does. */
export function holds(block: { x: number; y: number; width: number; height: number }, point: { x: number; y: number }) {
  return point.x >= block.x && point.x <= block.x + block.width && point.y >= block.y && point.y <= block.y + block.height;
}

/**
 * Applies a node's own background colour. A plain task is React Flow's default node, coloured through its style;
 * the other kinds draw themselves and read the colour from their data.
 */
export function paint(node: DagNode): DagNode {
  return { ...node, style: node.type === undefined && node.data.color ? { background: node.data.color } : undefined };
}

export function fromDag(dag: Dag): { nodes: DagNode[]; edges: DagEdge[] } {
  const locked = (dag.blocks ?? []).filter((block) => block.locked);
  return {
    nodes: [...(dag.blocks ?? []).map((block): DagNode => ({
      id: block.id,
      type: "block",
      position: { x: block.x, y: block.y },
      width: block.width,
      height: block.height,
      zIndex: -1,
      data: { label: block.title, prompt: "", color: block.color, locked: block.locked },
    })), ...dag.nodes.map((node) => paint({
      id: node.id,
      type: node.kind === "condition" || node.kind === "subdag" || node.kind === "context" ? node.kind : undefined,
      position: { x: node.x, y: node.y },
      data: { label: node.title, prompt: node.prompt, dag: node.dag, color: node.color, thenDown: node.thenDown },
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      // held by a locked block: clicks fall through to the block, which carries the node along
      ...(locked.some((block) => holds(block, node)) && { selectable: false, draggable: false, className: "locked-member" }),
    }))],
    // React Flow's own `animated` (dashed) flag is what carries `back` on the canvas
    edges: dag.edges.map(({ source, target, branch, back, bend, shape, maxLoops }) => ({
      id: `${source}->${target}`, type: "bend", data: { bend, shape, maxLoops }, source, target, sourceHandle: branch, animated: back,
      label: branch && branchLabels[branch] + (back ? " · 반복" : "") + (back && maxLoops ? ` 최대 ${maxLoops}회` : ""),
    })),
  };
}

/** Adding source→target closes a cycle when source is already reachable from target. */
export function createsCycle(edges: Link[], source: string, target: string) {
  const stack = [target];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === source) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const edge of edges) if (edge.source === id) stack.push(edge.target);
  }
  return false;
}

// shortcut: O(n²) scan keeps document order stable for ties, switch to a queue-based Kahn if graphs pass a few thousand nodes
function topoSort(dag: Dag) {
  const edges = dag.edges.filter((edge) => !edge.back);
  const indegree = new Map(dag.nodes.map((node) => [node.id, 0]));
  for (const edge of edges) indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
  const pending = [...dag.nodes];
  const sorted: Step[] = [];
  for (;;) {
    const index = pending.findIndex((node) => indegree.get(node.id) === 0);
    if (index < 0) return sorted;
    const [node] = pending.splice(index, 1);
    sorted.push(node);
    for (const edge of edges) {
      if (edge.source === node.id) indegree.set(edge.target, indegree.get(edge.target)! - 1);
    }
  }
}

/** Drawn width and height of each node kind, for laying nodes out without measuring them. */
export const sizes = { task: [150, 40], condition: [190, 104], subdag: [220, 64], context: [190, 64] } as const;

/**
 * Lays the chosen nodes out as vertical stacks, starting from their top-left corner: steps that follow one
 * another go straight down a column, and every extra line out of a step starts a new column to its right.
 * Nodes that were not chosen, and the lines that reach them, are left alone.
 * A stack reads top to bottom, so the chosen nodes must start with a single step and finish on a single step;
 * otherwise the reason comes back as text.
 */
export function stackVertically(whole: Dag, ids: Set<string>): Dag | string {
  const dag = {
    ...whole,
    nodes: whole.nodes.filter((node) => ids.has(node.id)),
    edges: whole.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
  };
  if (dag.nodes.length === 0) return "스택으로 정리할 노드를 선택하세요.";
  const { firsts, lasts } = ends(dag);
  if (firsts.length !== 1 || lasts.length !== 1) {
    return `스택은 입력과 출력이 하나씩이어야 합니다. 선택한 노드에는 시작 작업이 ${firsts.length}개, 마지막 작업이 ${lasts.length}개 있습니다.`;
  }
  const left = Math.min(...dag.nodes.map((node) => node.x));
  const top = Math.min(...dag.nodes.map((node) => node.y));
  // context nodes are guidance, not flow: their lines do not pull steps into columns, and they are placed last
  const guides = new Set(dag.nodes.filter((node) => node.kind === "context").map((node) => node.id));
  const forward = dag.edges.filter((edge) => !edge.back && !guides.has(edge.source));
  const column = new Map<string, number>();
  // a step that branched off sideways, and the step it branched from
  const beside = new Map<string, string>();
  let columns = 0;
  const place = (id: string) => {
    const fresh = forward
      .filter((edge) => edge.source === id && !column.has(edge.target))
      // a stacked condition is turned so 참 leaves from its bottom corner: that is the line that keeps the column
      .sort((a, b) => Number(a.branch === "else") - Number(b.branch === "else"));
    // give every line out of this step its column before going deeper, so the nearest branch gets the nearest column
    fresh.forEach((edge, index) => {
      column.set(edge.target, index === 0 ? column.get(id)! : columns++);
      if (index > 0) beside.set(edge.target, id);
    });
    fresh.forEach((edge) => place(edge.target));
  };
  for (const node of [...dag.nodes].sort((a, b) => Number(guides.has(a.id)) - Number(guides.has(b.id)))) {
    if (column.has(node.id) || forward.some((edge) => edge.target === node.id)) continue;
    column.set(node.id, columns++);
    place(node.id);
  }
  // a step sits one row below whatever it waits for, except a sideways branch, which stays level with its origin
  const row = new Map<string, number>();
  for (const node of topoSort(dag)) {
    row.set(node.id, Math.max(0, ...forward
      .filter((edge) => edge.target === node.id)
      .map((edge) => row.get(edge.source)! + (beside.get(node.id) === edge.source ? 0 : 1))));
  }
  return {
    ...whole,
    nodes: whole.nodes.map((node) => column.has(node.id)
      ? {
        ...node,
        thenDown: node.kind === "condition" || undefined,
        x: left + column.get(node.id)! * 280 + (sizes.subdag[0] - sizes[node.kind ?? "task"][0]) / 2,
        y: top + row.get(node.id)! * 130,
      }
      : node),
    // a dragged line position belonged to the old layout
    edges: whole.edges.map((edge) => dag.edges.includes(edge) ? { ...edge, bend: undefined } : edge),
  };
}

type Seen = { parallel: boolean; condition: boolean; back: boolean };

/** The steps of one DAG as prompt sections. `prefix` numbers the steps of a sub DAG under its parent ("3." gives 3.1, 3.2). */
function composeSteps(whole: Dag, prefix: string, seen: Seen): Item[] {
  // context nodes are guidance, not steps: they are left out of the order and named on the steps they point at
  const guides = new Map(whole.nodes.filter((node) => node.kind === "context").map((node) => [node.id, node.title]));
  const dag = {
    ...whole,
    nodes: whole.nodes.filter((node) => !guides.has(node.id)),
    edges: whole.edges.filter((edge) => !guides.has(edge.source) && !guides.has(edge.target)),
  };
  const order = topoSort(dag);
  const numbers = new Map(order.map((node, index) => [node.id, `${prefix}${index + 1}`]));
  const position = new Map(order.map((node, index) => [node.id, index]));
  const forward = dag.edges.filter((edge) => !edge.back);
  // every step a step leads to, however far: two steps can run side by side when neither leads to the other
  const reach = new Map<string, Set<string>>();
  for (const node of [...order].reverse()) {
    const ahead = new Set<string>();
    for (const edge of forward) {
      if (edge.source !== node.id) continue;
      ahead.add(edge.target);
      for (const further of reach.get(edge.target) ?? []) ahead.add(further);
    }
    reach.set(node.id, ahead);
  }
  // the two exits of one condition are alternatives, not parallel work
  const rivals = new Map<string, Set<string>>();
  const branches = forward.filter((edge) => edge.branch);
  for (const edge of branches) {
    const others = branches.filter((other) => other.source === edge.source && other.target !== edge.target);
    rivals.set(edge.target, new Set([...(rivals.get(edge.target) ?? []), ...others.map((other) => other.target)]));
  }
  const alternatives = (a: string, b: string) => rivals.get(a)?.has(b) ?? false;
  seen.condition ||= dag.nodes.some((node) => node.kind === "condition");
  seen.back ||= dag.edges.some((edge) => edge.back);
  return order.map((node) => {
    const together = order
      .filter((other) => other !== node && !reach.get(node.id)!.has(other.id) && !reach.get(other.id)!.has(node.id) && !alternatives(node.id, other.id))
      .map((other) => numbers.get(other.id)!);
    seen.parallel ||= together.length > 0;
    return {
      number: numbers.get(node.id)!,
      label: node.kind === "condition" ? "조건: " : node.kind === "subdag" ? "묶음: " : "",
      title: node.title,
      requires: dag.edges
        .filter((edge) => edge.target === node.id && !edge.back)
        .sort((a, b) => position.get(a.source)! - position.get(b.source)!)
        .map(({ source, branch }) => branch ? `${numbers.get(source)}(${branchLabels[branch]}일 때)` : numbers.get(source)!),
      // a step next to a big graph could name hundreds of others; past a handful the list stops helping
      together: together.length > 8 ? [...together.slice(0, 8), `외 ${together.length - 8}개`] : together,
      guides: whole.edges.filter((edge) => guides.has(edge.source) && edge.target === node.id).map((edge) => guides.get(edge.source)!),
      prompt: node.prompt.trim(),
      branches: dag.edges
        .filter((edge) => edge.source === node.id && edge.branch)
        .sort((a, b) => b.branch!.localeCompare(a.branch!) || position.get(a.target)! - position.get(b.target)!)
        .map(({ target, branch, back, maxLoops }) =>
          `${branchLabels[branch!]}이면 ${numbers.get(target)}번 작업으로 ${back ? "돌아가 그 뒤 단계를 다시 수행" : "진행"}` +
          (back && maxLoops ? ` (최대 ${maxLoops}회. 넘으면 반복을 멈추고 남은 문제를 보고)` : "")),
      // a sub DAG is one step outside and its own numbered steps inside
      inner: node.dag ? composeSteps(node.dag, `${numbers.get(node.id)}.`, seen) : [],
    };
  });
}

/** One step of the prompt, worked out once and then written in whichever format is asked for. */
type Item = {
  number: string; label: string; title: string; requires: string[]; together: string[]; guides: string[];
  prompt: string; branches: string[]; inner: Item[];
};

export const promptFormats = { markdown: "Markdown", xml: "XML 태그", checklist: "체크리스트" } as const;
export type PromptFormat = keyof typeof promptFormats;

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const indent = (text: string, by: string) => text.split("\n").map((line) => line ? by + line : line).join("\n");

// The three formats say the same things in the same order; only the notation differs.
const writers: Record<PromptFormat, { step: (item: Item, depth: number) => string; guide: (title: string, text: string) => string; wrap: (intro: string[], guides: string[], steps: string[]) => string }> = {
  markdown: {
    step: (item, depth) => [
      `${"#".repeat(Math.min(6, depth + 2))} ${item.number}. ${item.label}${item.title}`,
      item.requires.length > 0 ? `선행 작업: ${item.requires.join(", ")}` : "",
      item.together.length > 0 ? `병렬 진행 가능: ${item.together.join(", ").replace(", 외", " 외")}` : "",
      item.guides.length > 0 ? `참고 컨텍스트: ${item.guides.join(", ")}` : "",
      item.prompt,
      item.branches.map((branch) => `- ${branch}`).join("\n"),
      ...item.inner.map((inner) => writers.markdown.step(inner, depth + 1)),
    ].filter(Boolean).join("\n\n"),
    guide: (title, text) => [`## 컨텍스트: ${title}`, text].filter(Boolean).join("\n\n"),
    wrap: (intro, guides, steps) => [...intro, ...guides, ...steps].join("\n\n"),
  },
  xml: {
    step: (item, depth) => [
      `<task id="${item.number}" title="${escape(item.label + item.title)}"` +
        (item.requires.length > 0 ? ` requires="${escape(item.requires.join(", "))}"` : "") +
        (item.together.length > 0 ? ` parallel="${escape(item.together.join(", ").replace(", 외", " 외"))}"` : "") +
        (item.guides.length > 0 ? ` context="${escape(item.guides.join(", "))}"` : "") + ">",
      ...[
        escape(item.prompt),
        ...item.branches.map((branch) => `<branch>${escape(branch)}</branch>`),
        ...item.inner.map((inner) => writers.xml.step(inner, depth + 1)),
      ].filter(Boolean).map((line) => indent(line, "  ")),
      "</task>",
    ].join("\n"),
    guide: (title, text) => `<context title="${escape(title)}">\n${indent(escape(text), "  ")}\n</context>`,
    wrap: (intro, guides, steps) => [
      `<instructions>\n${indent(intro.map(escape).join("\n"), "  ")}\n</instructions>`, ...guides, `<tasks>\n${indent(steps.join("\n"), "  ")}\n</tasks>`,
    ].join("\n\n"),
  },
  checklist: {
    step: (item) => [
      `- [ ] ${item.number}. ${item.label}${item.title}`,
      ...[
        item.requires.length > 0 ? `선행 작업: ${item.requires.join(", ")}` : "",
        item.together.length > 0 ? `병렬 진행 가능: ${item.together.join(", ").replace(", 외", " 외")}` : "",
        item.guides.length > 0 ? `참고 컨텍스트: ${item.guides.join(", ")}` : "",
        item.prompt,
        ...item.branches.map((branch) => `- ${branch}`),
        ...item.inner.map((inner) => writers.checklist.step(inner, 0)),
      ].filter(Boolean).map((line) => indent(line, "  ")),
    ].join("\n"),
    guide: (title, text) => `> **컨텍스트: ${title}**\n${indent(text, "> ").replace(/^$/gm, ">")}`,
    wrap: (intro, guides, steps) => [...intro, ...guides, steps.join("\n")].join("\n\n"),
  },
};

export function composePrompt(dag: Dag, format: PromptFormat = "markdown") {
  const seen: Seen = { parallel: false, condition: false, back: false };
  const steps = composeSteps(dag, "", seen);
  const writer = writers[format];
  return writer.wrap(
    [
      seen.parallel
        ? "아래 작업을 수행하세요. 각 작업은 선행 작업이 모두 끝난 뒤에 시작하고, 서로 이어지지 않은 작업은 병렬로 진행합니다. 번호는 작업을 가리키는 이름일 뿐 순서가 아닙니다."
        : "아래 작업을 번호 순서대로 수행하세요. 각 작업은 선행 작업이 모두 끝난 뒤에 시작합니다.",
      ...(seen.condition
        ? ["조건 단계에서는 판단 결과에 해당하는 분기만 수행합니다. 선택되지 않은 분기에만 딸린 작업은 건너뛰고, 건너뛴 작업은 끝난 것으로 봅니다."]
        : []),
      ...(seen.back ? ["돌아가는 분기가 있으면 해당 조건을 만족할 때까지 그 구간을 반복합니다."] : []),
      ...(dag.nodes.some((node) => node.dag) ? ["묶음은 그 안의 작업(1.1, 1.2처럼 번호가 붙은 것)이 모두 끝나야 끝난 것입니다."] : []),
    ],
    contexts(dag).map((node) => writer.guide(node.title, node.prompt.trim())),
    steps.map((item) => writer.step(item, 0)),
  );
}

/** How many nodes differ between two DAGs: added, removed, or changed in any way. For telling the user what an agent did. */
export function changedNodes(before: Dag, after: Dag) {
  const was = new Map(before.nodes.map((node) => [node.id, JSON.stringify(node)]));
  const now = new Map(after.nodes.map((node) => [node.id, JSON.stringify(node)]));
  return [...now].filter(([id, text]) => was.get(id) !== text).length + [...was.keys()].filter((id) => !now.has(id)).length;
}

/** Every context node of a DAG and of the sub DAGs inside it. */
function contexts(dag: Dag): Step[] {
  return dag.nodes.flatMap((node) => node.kind === "context" ? [node] : node.dag ? contexts(node.dag) : []);
}

/** One line that tells what a sub DAG holds, for its box on the canvas. */
export function summarize(dag: Dag) {
  const titles = topoSort(dag).filter((node) => node.kind !== "context").map((node) => node.title);
  return `${titles.length}단계: ${titles.join(" → ")}`;
}

/**
 * Folds the nodes in `ids` into one sub DAG node. Lines crossing the boundary are re-attached to the new node.
 * A sub DAG has one way in and one way out, so the nodes must start with a single step and finish on a single step,
 * and outside lines may only arrive at the first and leave from the last. Otherwise the reason comes back as text.
 */
export function collapse(dag: Dag, ids: Set<string>, id: string): Dag | string {
  const inner = dag.nodes.filter((node) => ids.has(node.id));
  if (inner.length === 0) return "묶을 노드를 선택하세요.";
  const { firsts, lasts } = ends({ ...dag, nodes: inner, edges: dag.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) });
  if (firsts.length !== 1 || lasts.length !== 1) {
    return `서브 DAG는 입력과 출력이 하나씩이어야 합니다. 선택한 노드에는 시작 작업이 ${firsts.length}개, 마지막 작업이 ${lasts.length}개 있습니다.`;
  }
  const guidance = new Set(dag.nodes.filter((node) => node.kind === "context").map((node) => node.id));
  const strays = dag.edges.filter((edge) => !guidance.has(edge.source) && (
    (ids.has(edge.target) && !ids.has(edge.source) && edge.target !== firsts[0].id) ||
    (ids.has(edge.source) && !ids.has(edge.target) && edge.source !== lasts[0].id)));
  if (strays.length > 0) {
    return `서브 DAG는 입력과 출력이 하나씩이어야 합니다. 바깥과 이어진 선 ${strays.length}개가 첫 작업(${firsts[0].title})이나 마지막 작업(${lasts[0].title})이 아닌 곳에 닿아 있습니다.`;
  }
  const x = Math.min(...inner.map((node) => node.x));
  const y = Math.min(...inner.map((node) => node.y));
  const edges: Link[] = [];
  for (const edge of dag.edges) {
    const [from, to] = [ids.has(edge.source), ids.has(edge.target)];
    if (from && to) continue;
    // a line leaving the group no longer leaves a condition, so it loses its branch and cannot loop back
    const moved = from ? { source: id, target: edge.target, shape: edge.shape } : to ? { ...edge, target: id, bend: undefined } : edge;
    if (!edges.some((other) => other.source === moved.source && other.target === moved.target)) edges.push(moved);
  }
  const folded: Dag = {
    ...dag,
    nodes: [...dag.nodes.filter((node) => !ids.has(node.id)), {
      id, kind: "subdag", title: "서브 DAG", prompt: "", x, y,
      dag: {
        version: 2,
        nodes: inner.map((node) => ({ ...node, x: node.x - x, y: node.y - y })),
        edges: dag.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
      },
    }],
    edges,
  };
  return topoSort(folded).length === folded.nodes.length
    ? folded
    : "선택한 노드 사이에 선택하지 않은 노드가 끼어 있어 묶을 수 없습니다. 그 노드도 함께 선택하세요.";
}

/** The steps a DAG starts with and the steps it finishes on: where lines from outside a sub DAG arrive and leave. */
export function ends(dag: Dag) {
  // context nodes and their lines are guidance, not part of the flow
  const flow = dag.nodes.filter((node) => node.kind !== "context");
  const forward = dag.edges.filter((edge) => !edge.back && flow.some((node) => node.id === edge.source));
  // a step with no lines at all (just added, say) is not yet part of the flow, unless every step is like that
  const joined = flow.filter((node) => forward.some((edge) => edge.source === node.id || edge.target === node.id));
  const steps = joined.length > 0 ? joined : flow;
  return {
    firsts: steps.filter((node) => !forward.some((edge) => edge.target === node.id)),
    lasts: steps.filter((node) => !forward.some((edge) => edge.source === node.id)),
  };
}

/**
 * What to draw around a sub DAG edited on its own: an 입력 ghost naming the outside steps that lead into it,
 * wired to its first steps, and a 결과 ghost naming the steps that follow, wired from its last ones.
 */
export function boundary(parent: Dag, id: string, inner: Dag): { nodes: DagNode[]; edges: DagEdge[] } {
  const titles = (ids: string[]) =>
    ids.map((other) => parent.nodes.find((node) => node.id === other)?.title ?? other).join(", ") || "연결 없음";
  const before = parent.edges.filter((edge) => edge.target === id && !edge.back).map((edge) => edge.source);
  const after = parent.edges.filter((edge) => edge.source === id).map((edge) => edge.target);
  const xs = inner.nodes.map((node) => node.x);
  const ys = inner.nodes.map((node) => node.y);
  const y = ys.length > 0 ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
  const ghost = (ghostId: string, label: string, x: number): DagNode => ({
    id: ghostId, className: "ghost-node", position: { x, y }, data: { label, prompt: "" },
    selectable: false, deletable: false, draggable: false, connectable: false,
    sourcePosition: Position.Right, targetPosition: Position.Left,
  });
  const link = (source: string, target: string): DagEdge => ({
    id: `${source}->${target}`, source, target, className: "ghost-edge", selectable: false, deletable: false, focusable: false,
  });
  const { firsts, lasts } = ends(inner);
  return {
    nodes: [
      ghost("ghost:in", `입력 ← ${titles(before)}`, Math.min(...xs, 0) - 260),
      ghost("ghost:out", `결과 → ${titles(after)}`, Math.max(...xs, 0) + 300),
    ],
    edges: [...firsts.map((node) => link("ghost:in", node.id)), ...lasts.map((node) => link(node.id, "ghost:out"))],
  };
}

/** Puts a sub DAG's nodes back on the canvas. Lines into it go to its first steps, lines out of it leave its last ones. */
export function expand(dag: Dag, id: string): Dag {
  const group = dag.nodes.find((node) => node.id === id);
  if (!group?.dag) return dag;
  const taken = new Set(dag.nodes.map((node) => node.id));
  const rename = (inner: string) => taken.has(inner) ? `${id}/${inner}` : inner;
  const { firsts, lasts } = ends(group.dag);
  return {
    ...dag,
    nodes: [
      ...dag.nodes.filter((node) => node.id !== id),
      ...group.dag.nodes.map((node) => ({ ...node, id: rename(node.id), x: node.x + group.x, y: node.y + group.y })),
    ],
    edges: [
      ...dag.edges.flatMap((edge): Link[] =>
        edge.target === id ? firsts.map((node) => ({ ...edge, target: rename(node.id) }))
        // a condition must name the exit its line leaves by
        : edge.source === id ? lasts.map((node) => ({ ...edge, source: rename(node.id), branch: node.kind === "condition" ? "then" : undefined }))
        : [edge]),
      ...group.dag.edges.map((edge) => ({ ...edge, source: rename(edge.source), target: rename(edge.target) })),
    ],
  };
}

export const templates: Record<string, Dag> = {
  "기능 구현 (병렬 합류)": {
    version: 2,
    nodes: [
      { id: "analyze", title: "요구사항 분석", prompt: "요청과 관련 코드를 읽고 변경이 닿아야 할 곳(호출부, 테스트, 설정)을 목록으로 정리한다.", x: 0, y: 80 },
      { id: "design", title: "설계", prompt: "기존 구조와 컨벤션을 따르는 가장 작은 변경안을 정한다.", x: 240, y: 80 },
      { id: "implement", title: "구현", prompt: "설계대로 구현한다. 요청하지 않은 추상화나 옵션은 넣지 않는다.", x: 480, y: 0 },
      { id: "test", title: "테스트 작성", prompt: "새 로직의 핵심 동작과 경계 조건을 검증하는 테스트를 작성한다.", x: 480, y: 160 },
      { id: "verify", title: "검증", prompt: "타입 검사, 테스트, 빌드를 실행하고 실패하면 원인을 고친다.", x: 720, y: 80 },
      { id: "report", title: "결과 보고", prompt: "바꾼 것, 확인한 것, 확인하지 못한 것과 남은 위험을 짧게 보고한다.", x: 960, y: 80 },
    ],
    edges: [
      { source: "analyze", target: "design" },
      { source: "design", target: "implement" },
      { source: "design", target: "test" },
      { source: "implement", target: "verify" },
      { source: "test", target: "verify" },
      { source: "verify", target: "report" },
    ],
  },
  "버그 수정 (조건 분기)": {
    version: 2,
    nodes: [
      { id: "reproduce", title: "재현", prompt: "버그를 재현하는 가장 작은 절차나 실패하는 테스트를 만든다.", x: 0, y: 28 },
      { id: "reproduced", kind: "condition", title: "재현되는가?", prompt: "보고된 증상이 같은 조건에서 다시 나타나는지 판단한다.", x: 240, y: 0 },
      { id: "diagnose", title: "원인 분석", prompt: "증상이 아닌 근본 원인을 찾는다. 수정할 함수의 호출부를 모두 확인한다.", x: 500, y: 28 },
      { id: "fix", title: "수정", prompt: "공유 코드에서 근본 원인을 한 번만 고친다.", x: 740, y: 28 },
      { id: "regress", title: "회귀 테스트", prompt: "재현 테스트가 통과하는지, 기존 테스트가 깨지지 않았는지 확인한다.", x: 980, y: 28 },
      { id: "ask", title: "추가 정보 요청", prompt: "시도한 재현 절차와 환경을 정리하고, 재현에 필요한 정보를 요청한 뒤 멈춘다.", x: 500, y: 180 },
    ],
    edges: [
      { source: "reproduce", target: "reproduced" },
      { source: "reproduced", target: "diagnose", branch: "then" },
      { source: "reproduced", target: "ask", branch: "else" },
      { source: "diagnose", target: "fix" },
      { source: "fix", target: "regress" },
    ],
  },
  "구현-검증 반복 (루프)": {
    version: 2,
    nodes: [
      { id: "plan", title: "변경 계획", prompt: "요청을 읽고 바꿀 파일과 검증 방법을 정한다.", x: 0, y: 28 },
      { id: "implement", title: "구현·수정", prompt: "계획대로 구현한다. 되돌아온 경우에는 직전 실패의 원인만 고친다.", x: 240, y: 28 },
      { id: "run", title: "테스트 실행", prompt: "타입 검사와 테스트를 실행하고 실패 내용을 기록한다.", x: 480, y: 28 },
      { id: "passed", kind: "condition", title: "모두 통과?", prompt: "실패가 하나도 없는지 판단한다.", x: 720, y: 0 },
      { id: "report", title: "결과 보고", prompt: "바꾼 것과 검증 결과, 반복 횟수를 보고한다.", x: 980, y: 28 },
    ],
    edges: [
      { source: "plan", target: "implement" },
      { source: "implement", target: "run" },
      { source: "run", target: "passed" },
      { source: "passed", target: "report", branch: "then" },
      { source: "passed", target: "implement", branch: "else", back: true, maxLoops: 3 },
    ],
  },
  "병렬 조사 후 종합 (팬아웃)": {
    version: 2,
    nodes: [
      { id: "question", title: "질문 정의", prompt: "답해야 할 질문과 답의 형태를 한 문단으로 정리한다.", x: 0, y: 120 },
      { id: "code", title: "코드 조사", prompt: "관련 모듈과 호출 흐름을 읽고 근거가 되는 파일과 줄을 모은다. 다른 조사와 독립적이므로 병렬로 진행해도 된다.", x: 260, y: 0 },
      { id: "docs", title: "문서 조사", prompt: "README, 설계 문서, 이슈에서 관련 결정과 제약을 찾는다. 다른 조사와 독립적이므로 병렬로 진행해도 된다.", x: 260, y: 120 },
      { id: "history", title: "변경 이력 조사", prompt: "git 이력에서 해당 영역이 왜 지금 모습이 됐는지 확인한다. 다른 조사와 독립적이므로 병렬로 진행해도 된다.", x: 260, y: 240 },
      { id: "synthesize", title: "종합", prompt: "세 조사의 결과를 맞춰 보고, 서로 어긋나는 부분은 근거가 더 강한 쪽을 택한다.", x: 520, y: 120 },
      { id: "answer", title: "답변 작성", prompt: "결론을 먼저 쓰고 근거와 확인하지 못한 점을 덧붙인다.", x: 760, y: 120 },
    ],
    edges: [
      { source: "question", target: "code" },
      { source: "question", target: "docs" },
      { source: "question", target: "history" },
      { source: "code", target: "synthesize" },
      { source: "docs", target: "synthesize" },
      { source: "history", target: "synthesize" },
      { source: "synthesize", target: "answer" },
    ],
  },
  "코드 리뷰 (중첩 조건)": {
    version: 2,
    nodes: [
      { id: "read", title: "변경 파악", prompt: "diff와 관련 이슈를 읽고 변경의 의도를 한 문장으로 적는다.", x: 0, y: 28 },
      { id: "tested", kind: "condition", title: "테스트가 있는가?", prompt: "바뀐 로직을 검증하는 테스트가 함께 들어왔는지 판단한다.", x: 240, y: 0 },
      { id: "request", title: "테스트 요청", prompt: "빠진 테스트 시나리오를 구체적으로 적어 요청한다.", x: 500, y: 200 },
      { id: "risky", kind: "condition", title: "위험한 변경인가?", prompt: "인증, 결제, 데이터 삭제, 마이그레이션에 닿는지 판단한다.", x: 500, y: 0 },
      { id: "deep", title: "정밀 리뷰", prompt: "경계 조건, 실패 경로, 되돌리기 방법을 줄 단위로 확인한다.", x: 760, y: -60 },
      { id: "quick", title: "빠른 리뷰", prompt: "컨벤션과 가독성 위주로 확인한다.", x: 760, y: 120 },
      { id: "summary", title: "리뷰 요약", prompt: "발견한 문제를 심각도 순으로 정리하고 승인 여부를 밝힌다.", x: 1020, y: 28 },
    ],
    edges: [
      { source: "read", target: "tested" },
      { source: "tested", target: "risky", branch: "then" },
      { source: "tested", target: "request", branch: "else" },
      { source: "risky", target: "deep", branch: "then" },
      { source: "risky", target: "quick", branch: "else" },
      { source: "deep", target: "summary" },
      { source: "quick", target: "summary" },
      { source: "request", target: "summary" },
    ],
  },
  "리팩터링 (직렬)": {
    version: 2,
    nodes: [
      { id: "pin", title: "현재 동작 고정", prompt: "바꾸려는 코드의 현재 동작을 테스트로 고정한다.", x: 0, y: 0 },
      { id: "reshape", title: "구조 변경", prompt: "동작을 바꾸지 않고 구조만 바꾼다. 한 번에 한 가지씩 옮긴다.", x: 240, y: 0 },
      { id: "check", title: "동작 확인", prompt: "고정해 둔 테스트가 그대로 통과하는지 확인한다.", x: 480, y: 0 },
      { id: "clean", title: "정리", prompt: "쓰이지 않게 된 코드와 임시 코드를 지운다.", x: 720, y: 0 },
    ],
    edges: [
      { source: "pin", target: "reshape" },
      { source: "reshape", target: "check" },
      { source: "check", target: "clean" },
    ],
  },
  "Ralph 루프": {
    version: 2,
    nodes: [
      { id: "load", title: "계획·진행 기록 읽기", prompt: "작업 목록(PRD)과 진행 기록 파일을 읽는다. 이전 반복의 기억에 기대지 않고 파일에 적힌 상태만 믿는다.", x: 0, y: 240 },
      { id: "pick", title: "다음 작업 하나 선택", prompt: "완료되지 않은 작업 중 우선순위가 가장 높은 것 하나만 고른다. 한 반복에서 여러 작업을 묶지 않는다.", x: 240, y: 240 },
      { id: "implement", title: "구현", prompt: "고른 작업만 구현한다. 되돌아온 경우에는 직전 검증 실패를 고친다.", x: 480, y: 28 },
      { id: "verify", title: "검증", prompt: "타입 검사, 린트, 테스트를 실행한다.", x: 720, y: 28 },
      { id: "passed", kind: "condition", title: "검증 통과?", prompt: "실패가 하나도 없는지 판단한다.", x: 960, y: 0 },
      { id: "commit", title: "커밋·기록 갱신", prompt: "변경을 커밋하고, 작업 목록에서 해당 작업을 완료로 표시하고, 다음 반복이 알아야 할 점을 진행 기록에 덧붙인다.", x: 1220, y: 28 },
      { id: "done", kind: "condition", title: "남은 작업이 없는가?", prompt: "작업 목록의 모든 항목이 완료로 표시됐는지 판단한다.", x: 1460, y: 0 },
      { id: "finish", title: "완료 선언", prompt: "모든 작업이 끝났음을 알리는 완료 신호(<promise>COMPLETE</promise>)를 출력하고 멈춘다.", x: 1720, y: 28 },
    ],
    edges: [
      { source: "load", target: "pick" },
      { source: "pick", target: "implement" },
      { source: "implement", target: "verify" },
      { source: "verify", target: "passed" },
      { source: "passed", target: "commit", branch: "then" },
      { source: "passed", target: "implement", branch: "else", back: true, maxLoops: 3 },
      { source: "commit", target: "done" },
      { source: "done", target: "finish", branch: "then" },
      { source: "done", target: "load", branch: "else", back: true },
    ],
  },
  "작업: 직각 연결선 (구현→커밋)": {
    version: 2,
    nodes: [
      { id: "scope", title: "범위 파악", prompt: "목표: 노드와 노드를 잇는 연결선을 90도로 꺾이는 직선으로도 그릴 수 있게 한다.\n코드를 읽고 변경이 닿는 곳을 목록으로 만든다: `src/entities/dag/model/document.ts`(문서 모델과 변환), `src/entities/dag/ui/bend-edge.tsx`(선 그리기), `src-tauri/src/domain`과 `infrastructure/document_data.rs`(검증과 저장 형식), `inbound/mcp_http.rs`(`set_dag` 스키마), 테스트, 템플릿.", x: 0, y: 28 },
      { id: "design", title: "가장 작은 변경안", prompt: "React Flow의 `getSmoothStepPath`처럼 이미 있는 기능을 먼저 쓴다. 곡선과 직각을 고르는 값을 선마다 둘지 문서 전체에 둘지 정한다. 끌어서 옮긴 위치(`bend`)와 반복 분기 표시가 직각 선에서도 유지되는지 확인한다. 요청하지 않은 옵션이나 추상화는 넣지 않는다.", x: 240, y: 28 },
      { id: "model", title: "모델·백엔드 변경", prompt: "문서 형식에 값을 추가한다면 TS 타입, `toDag`/`fromDag`, Rust 도메인과 DTO, MCP `set_dag` 스키마 설명을 함께 고친다. 기존 `.dag.json` 파일이 그대로 열리도록 새 값은 생략할 수 있게 둔다. 되돌아온 경우에는 직전 검증 실패의 원인만 고친다.", x: 480, y: 28 },
      { id: "ui", title: "화면 변경", prompt: "선 컴포넌트가 직각 경로를 그리게 하고, 사용자가 곡선과 직각을 바꾸는 조작을 붙인다. FSD 층(entities → features → pages)을 지키고, 마우스 없이도 쓸 수 있게 한다.", x: 720, y: 28 },
      { id: "tests", title: "테스트 갱신", prompt: "새 로직마다 작은 테스트를 하나씩 둔다: vitest에는 문서 왕복(`toDag` ↔ `fromDag`), cargo test에는 저장 왕복과 거부 사례. 변경으로 깨진 기존 테스트와 픽스처도 고친다.", x: 960, y: 28 },
      { id: "verify", title: "검증 실행", prompt: "저장소 루트에서 `pnpm check-types`, `pnpm test`(vitest와 cargo test), `pnpm build`를 실행하고 결과를 그대로 기록한다.", x: 1200, y: 28 },
      { id: "passed", kind: "condition", title: "모두 통과?", prompt: "실패가 하나도 없는지 판단한다.", x: 1440, y: 0 },
      { id: "run", title: "실제 앱에서 확인", prompt: "`pnpm dev`로 앱을 띄우고 화면에서 확인한다: 직각 선이 그려지는지, 끌어서 옮기기와 저장·열기가 되는지. MCP로 `set_dag`를 보낸 뒤 `get_dag`로 읽어 왕복도 확인한다. 확인하지 못한 항목은 적어 둔다.", x: 1700, y: 28 },
      { id: "commit", title: "커밋·푸시", prompt: "규칙:\n- 작업 단위 하나에 커밋 하나. 서로 다른 작업을 한 커밋에 섞지 않는다.\n- 제목은 영어 Conventional Commits(`feat:`, `fix:`, `chore:`)로 무엇을 했는지 쓰고, 본문에 동작이나 이유를 한두 문장 적는다.\n- 검증이 통과한 상태에서만 커밋한다.\n- 빌드 산출물(`dist`, `target`, `node_modules`)과 비밀값은 넣지 않는다.\n- `git push origin main`으로 올리고, 푸시 결과를 확인한다.", x: 1940, y: 28 },
      { id: "report", title: "결과 보고", prompt: "바꾼 것, 확인한 것, 확인하지 못한 것, 남은 위험을 짧게 보고한다. 커밋 해시와 건너뛴 항목을 함께 적는다.", x: 2180, y: 28 },
    ],
    edges: [
      { source: "scope", target: "design" },
      { source: "design", target: "model" },
      { source: "model", target: "ui" },
      { source: "ui", target: "tests" },
      { source: "tests", target: "verify" },
      { source: "verify", target: "passed" },
      { source: "passed", target: "run", branch: "then" },
      { source: "passed", target: "model", branch: "else", back: true, maxLoops: 3 },
      { source: "run", target: "commit" },
      { source: "commit", target: "report" },
    ],
  },
  "PR 생성 후 머지 (머지 조건)": {
    version: 2,
    nodes: [
      { id: "branch", title: "브랜치·커밋", prompt: "`main`에서 작업 브랜치를 만들고 현재 작업을 커밋한다. 작업 단위 하나에 커밋 하나, 제목은 영어 Conventional Commits로 쓴다. 검증(`pnpm check-types`, `pnpm test`, `pnpm build`)이 통과한 상태에서만 커밋한다.", x: 0, y: 28 },
      { id: "push", title: "푸시", prompt: "작업 브랜치를 원격에 올린다. 되돌아온 경우에는 머지를 막은 원인(실패한 검사, 충돌, 리뷰 지적)만 고쳐 커밋한 뒤 다시 올린다.", x: 240, y: 28 },
      { id: "pr", title: "PR 생성", prompt: "`gh pr create`로 `main` 대상 PR을 만든다. 제목은 커밋 제목과 같은 형식으로, 본문에는 바꾼 것과 확인한 것, 확인하지 못한 것을 적는다. 이미 열린 PR이 있으면 새로 만들지 않는다.", x: 480, y: 28 },
      { id: "checks", title: "검사·리뷰 확인", prompt: "`gh pr checks --watch`로 CI가 끝나기를 기다리고, `gh pr view`로 충돌 여부와 리뷰 상태를 확인한다.", x: 720, y: 28 },
      { id: "mergeable", kind: "condition", title: "머지해도 되는가?", prompt: "다음을 모두 만족할 때만 참이다: CI 검사가 전부 통과했다, `main`과 충돌이 없다, 변경 요청 리뷰가 남아 있지 않다, PR에 이번 작업과 무관한 변경이 섞여 있지 않다.", x: 960, y: 0 },
      { id: "merge", title: "머지", prompt: "`gh pr merge --squash --delete-branch`로 머지한다. 머지 커밋 제목이 Conventional Commits 형식인지 확인한다.", x: 1220, y: 28 },
      { id: "wrap", title: "정리·보고", prompt: "로컬 `main`을 최신으로 맞추고 작업 브랜치를 지운다. PR 번호와 머지 커밋, 확인하지 못한 것을 보고한다.", x: 1460, y: 28 },
    ],
    edges: [
      { source: "branch", target: "push" },
      { source: "push", target: "pr" },
      { source: "pr", target: "checks" },
      { source: "checks", target: "mergeable" },
      { source: "mergeable", target: "merge", branch: "then" },
      { source: "mergeable", target: "push", branch: "else", back: true, maxLoops: 3, shape: "step" },
      { source: "merge", target: "wrap" },
    ],
  },
  "Spec Driven Development (Spec Kit)": {
    version: 2,
    nodes: [
      { id: "constitution", kind: "context", title: "헌법 (/speckit.constitution)", prompt: "`.specify/memory/constitution.md`의 원칙을 모든 단계가 따른다. 원칙이 없거나 바꿔야 하면 `/speckit.constitution`으로 먼저 정한다. 원칙과 어긋나는 결정은 그 자체로 치명적 문제다.", x: 0, y: -150 },
      { id: "specify", title: "/speckit.specify 명세", prompt: "기능 설명으로 기능 브랜치(`NNN-짧은-이름`)와 `specs/NNN-짧은-이름/spec.md`를 만든다. 우선순위가 붙은 사용자 스토리(P1, P2…)와 수용 시나리오, 기능 요구사항(FR-001…), 측정할 수 있는 성공 기준을 적는다. 무엇을 왜 만드는지만 쓰고 기술 선택은 쓰지 않는다. 정할 수 없는 것은 `[NEEDS CLARIFICATION]`으로 표시하되 3개를 넘기지 않는다.", x: 0, y: 32 },
      { id: "clarify", title: "/speckit.clarify 명확화", prompt: "명세에서 덜 정해진 부분을 찾아 가장 영향이 큰 질문부터 최대 5개를 한 번에 하나씩 묻는다. 답을 받을 때마다 명세의 Clarifications 절과 해당 요구사항에 반영한다.", x: 250, y: 32 },
      { id: "spec-gate", kind: "condition", title: "명세 검토 승인?", prompt: "사람이 명세를 검토해 승인했는지 판단한다(Spec Kit 워크플로의 review-spec 게이트). 승인 전에는 계획으로 넘어가지 않는다.", x: 500, y: 0 },
      { id: "plan", title: "/speckit.plan 계획", prompt: "`plan.md`를 만든다: 기술 맥락(언어, 의존성, 저장소, 테스트), 헌법 점검, 프로젝트 구조. 이어서 설계 산출물을 만든다: 미정 사항을 조사한 `research.md`, `data-model.md`, `contracts/`, `quickstart.md`. 헌법 점검에서 위반이 나오면 근거를 적거나 설계를 바꾼다.", x: 760, y: 32 },
      { id: "plan-gate", kind: "condition", title: "계획 검토 승인?", prompt: "사람이 계획을 검토해 승인했는지 판단한다(review-plan 게이트). 승인 전에는 작업을 만들지 않는다.", x: 1010, y: 0 },
      { id: "tasks", title: "/speckit.tasks 작업 분해", prompt: "설계 산출물로 `tasks.md`를 만든다. 단계는 Setup → Foundational → 사용자 스토리별(우선순위 순) → Polish 순이다. 작업은 `- [ ] T001 [P] [US1] 설명과 파일 경로` 형식으로 쓰고, 서로 다른 파일이라 병렬로 할 수 있는 작업에만 `[P]`를 붙인다. 스토리 하나만 끝내도 따로 시험할 수 있게 나눈다.", x: 1270, y: 32 },
      { id: "analyze", title: "/speckit.analyze 일관성 분석", prompt: "`spec.md`, `plan.md`, `tasks.md`를 읽기 전용으로 교차 분석한다: 중복, 모호함, 작업이 없는 요구사항, 요구사항이 없는 작업, 용어 불일치, 헌법 위반. 발견 사항에 심각도(CRITICAL, HIGH, MEDIUM, LOW)를 매겨 보고하고, 이 단계에서는 파일을 고치지 않는다.", x: 1520, y: 32 },
      { id: "checklist", title: "/speckit.checklist 체크리스트", prompt: "`checklists/`에 요구사항 품질 체크리스트를 만든다. 구현을 시험하는 항목이 아니라 요구사항이 완전하고 명확하고 일관되게 쓰였는지를 묻는 항목이다(예: 실패 시 동작이 모든 요구사항에 정의돼 있는가).", x: 1520, y: 200 },
      { id: "analysis-gate", kind: "condition", title: "CRITICAL 문제가 없는가?", prompt: "분석 결과에 CRITICAL이 하나도 없는지 판단한다.", x: 1780, y: 0 },
      { id: "implement", title: "/speckit.implement 구현", prompt: "체크리스트가 모두 통과됐는지 먼저 확인한다. `tasks.md`를 단계 순서대로 수행하고, `[P]` 작업은 병렬로 해도 된다. 테스트 작업이 있으면 구현보다 먼저 한다. 작업을 끝낼 때마다 `tasks.md`에 `[X]`로 표시한다. 되돌아온 경우에는 새로 추가된 작업만 수행한다.", x: 2040, y: 32 },
      { id: "converge", title: "/speckit.converge 수렴 점검", prompt: "지금 코드를 명세, 계획, 작업 목록과 대조한다. 아직 만들어지지 않았거나 명세와 다르게 만들어진 부분을 찾아 `tasks.md` 끝에 새 작업으로 덧붙인다.", x: 2290, y: 32 },
      { id: "done-gate", kind: "condition", title: "남은 작업이 없는가?", prompt: "수렴 점검이 새 작업을 하나도 추가하지 않았고 `tasks.md`의 모든 작업이 `[X]`인지 판단한다.", x: 2540, y: 0 },
      { id: "report", title: "완료 보고", prompt: "사용자 스토리별로 구현한 것과 확인한 성공 기준, 확인하지 못한 것, 남은 위험을 보고한다. 필요하면 `/speckit.taskstoissues`로 남은 작업을 GitHub 이슈로 옮긴다.", x: 2800, y: 32 },
    ],
    edges: [
      { source: "constitution", target: "specify" },
      { source: "constitution", target: "plan" },
      { source: "constitution", target: "analyze" },
      { source: "specify", target: "clarify" },
      { source: "clarify", target: "spec-gate" },
      { source: "spec-gate", target: "plan", branch: "then" },
      { source: "spec-gate", target: "specify", branch: "else", back: true, shape: "step" },
      { source: "plan", target: "plan-gate" },
      { source: "plan-gate", target: "tasks", branch: "then" },
      { source: "plan-gate", target: "plan", branch: "else", back: true, shape: "step" },
      { source: "tasks", target: "analyze" },
      { source: "tasks", target: "checklist" },
      { source: "analyze", target: "analysis-gate" },
      { source: "analysis-gate", target: "implement", branch: "then" },
      { source: "analysis-gate", target: "plan", branch: "else", back: true, maxLoops: 3, shape: "step", bend: { x: 0, y: 150 } },
      { source: "checklist", target: "implement" },
      { source: "implement", target: "converge" },
      { source: "converge", target: "done-gate" },
      { source: "done-gate", target: "report", branch: "then" },
      { source: "done-gate", target: "implement", branch: "else", back: true, maxLoops: 3, shape: "step" },
    ],
  },
  "빈 문서": { version: 2, nodes: [], edges: [] },
};
