import { Position, type Edge, type Node } from "@xyflow/react";

/** A step, or a background block (`type: "block"`) that only carries a label and a colour. */
export type DagNode = Node<{ label: string; prompt: string; color?: string; locked?: boolean; dag?: Dag; each?: string; style?: TextStyle; thenDown?: boolean; status?: Status }>;
type Point = { x: number; y: number };
/** `bend` is where the user dragged the line's grip, as an offset from the midpoint between its two ends. */
/** How a line is drawn; a curve when left out. `step` turns at right angles. */
export type EdgeShape = "straight" | "step";
export type Side = "top" | "right" | "bottom" | "left";
type EdgeLayout = { bend?: Point; shape?: EdgeShape; sourceSide?: Side; targetSide?: Side };
export type DagEdge = Edge<EdgeLayout & { maxLoops?: number }, "bend">;

/** The two exits of a condition. (Version 1 called them yes and no, which YAML 1.1 tools read as booleans.) */
export type Branch = "then" | "else";
export const branchLabels: Record<Branch, string> = { then: "참", else: "거짓" };

export type Kind = "task" | "condition" | "subdag" | "context" | "note" | "text";
/** How a text node is set: a heading, plain body text, or a highlighted warning. */
export type TextStyle = "title" | "body" | "caution";
export const textStyles: Record<TextStyle, string> = { title: "제목", body: "본문", caution: "주의사항" };
/** How far a step is. A step with no status is still to do. */
export type Status = "doing" | "done";
export const showsProgress = (kind?: string) => kind === undefined || kind === "task" || kind === "subdag";
export const statusLabels: Record<Status, string> = { doing: "진행 중", done: "완료" };
/**
 * A `subdag` step carries a nested DAG in `dag` and is drawn as one box. With `each` it is a loop: its steps run once
 * for every item `each` names ("열린 이슈", or "가져온 이슈" after a step that fetches them).
 * `status` says how far a step is: under way (`doing`) or finished (`done`); left out, it is still to do.
 * `thenDown` turns a condition for a vertical stack: 참 leaves at the bottom and 거짓 on the right.
 * A `context` node is not a step: it holds guidance, for the whole DAG or for the steps its lines point at.
 * A `note` is a remark for whoever looks at the canvas: it has no lines and nothing of it reaches the prompt.
 * A `text` node is display text set as a heading, body text or a warning (`style`); like a note, it stays off the prompt.
 */
type Step = { id: string; kind?: Kind; title: string; prompt: string; x: number; y: number; dag?: Dag; each?: string; style?: TextStyle; color?: string; thenDown?: boolean; status?: Status };
/**
 * `back` marks a condition branch that returns to an earlier step; it is a loop, so ordering and cycle checks skip it.
 * `maxLoops` caps how often that loop may be taken before the agent must stop and report.
 */
type Link = EdgeLayout & { source: string; target: string; branch?: Branch; back?: boolean; maxLoops?: number };
/** A coloured rectangle drawn behind the nodes to group them visually; it takes no part in the order. */
/** A `locked` block holds the nodes on it: they move with it and cannot be picked one by one. */
type Block = { id: string; title: string; color: string; x: number; y: number; width: number; height: number; locked?: boolean };
/** `serial` is the highest number ever given out in a `T-n` id, so a deleted step's id is never handed to another. */
export type AgentKind = "claude" | "codex" | "pi";
export type Workspace = { directory?: string; agent?: AgentKind; sessionId?: string };
export type Dag = { title?: string; documentId?: string; workspace?: Workspace; version: 2; nodes: Step[]; edges: Link[]; blocks?: Block[]; serial?: number };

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
      id: node.id, kind: node.type === "condition" || node.type === "subdag" || node.type === "context" || node.type === "note" || node.type === "text" ? node.type : undefined,
      style: node.type === "text" ? node.data.style ?? "body" : undefined,
      dag: node.data.dag, each: node.type === "subdag" ? node.data.each?.trim() || undefined : undefined, color: node.data.color, thenDown: node.data.thenDown || undefined, status: node.data.status, title: node.data.label, prompt: node.data.prompt, x: node.position.x, y: node.position.y,
    })),
    edges: edges.filter((edge) => !isGhost(edge.source) && !isGhost(edge.target)).map(({ source, target, sourceHandle, animated, data }) => ({
      source, target, branch: (sourceHandle as Branch | null) ?? undefined, back: animated || undefined, ...data,
    })),
  };
}

/** Whether a point lies on a block. A node belongs to a locked block when its top-left corner does. */
export function holds(block: { x: number; y: number; width: number; height: number }, point: { x: number; y: number }) {
  return point.x >= block.x && point.x <= block.x + block.width && point.y >= block.y && point.y <= block.y + block.height;
}

/** The highest `T-n` number in use anywhere in a DAG, sub DAGs included, or the one its `serial` remembers. */
export function lastSerial(dag: Dag): number {
  return Math.max(dag.serial ?? 0, ...dag.nodes.map((node) => Math.max(
    Number(/^T-(\d+)$/.exec(node.id)?.[1] ?? 0), node.dag ? lastSerial(node.dag) : 0,
  )));
}

/** Gives a node another id, carrying its lines along. Null when the id is empty, too long or already taken. */
export function renameNode(dag: Dag, from: string, to: string): Dag | null {
  if (to === from) return dag;
  if (!to.trim() || to.length > 128 || isGhost(to) || dag.nodes.some((node) => node.id === to)) return null;
  const moved = (id: string) => id === from ? to : id;
  return {
    ...dag,
    nodes: dag.nodes.map((node) => ({ ...node, id: moved(node.id) })),
    edges: dag.edges.map((edge) => ({ ...edge, source: moved(edge.source), target: moved(edge.target) })),
  };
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
    })), ...dag.nodes.map((node): DagNode => ({
      id: node.id,
      type: node.kind ?? "task",
      position: { x: node.x, y: node.y },
      data: { label: node.title, prompt: node.prompt, dag: node.dag, each: node.each, style: node.style, color: node.color, thenDown: node.thenDown, status: node.status },
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      // held by a locked block: clicks fall through to the block, which carries the node along
      ...(locked.some((block) => holds(block, node)) && { selectable: false, draggable: false, className: "locked-member" }),
    }))],
    // React Flow's own `animated` (dashed) flag is what carries `back` on the canvas
    edges: dag.edges.map(({ source, target, branch, back, ...layout }) => ({
      id: `${source}->${target}`, type: "bend", data: layout, source, target, sourceHandle: branch, animated: back,
      label: branch && branchLabels[branch] + (back ? " · 반복" : "") + (back && layout.maxLoops ? ` 최대 ${layout.maxLoops}회` : ""),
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
export const sizes = { task: [150, 40], condition: [190, 104], subdag: [220, 64], context: [190, 64], note: [190, 64], text: [240, 40] } as const;

/** Whether a node is only for people looking at the canvas: a note or display text, never part of the plan. */
const forPeople = (node: Step) => node.kind === "note" || node.kind === "text";

/** A DAG as the prompt sees it: notes and text are for people only, so they and any line touching them are dropped, sub DAGs too. */
function withoutNotes(dag: Dag): Dag {
  const notes = new Set(dag.nodes.filter(forPeople).map((node) => node.id));
  return {
    ...dag,
    nodes: dag.nodes.filter((node) => !notes.has(node.id)).map((node) => node.dag ? { ...node, dag: withoutNotes(node.dag) } : node),
    edges: dag.edges.filter((edge) => !notes.has(edge.source) && !notes.has(edge.target)),
  };
}

/**
 * Lays the chosen nodes out as vertical stacks, starting from their top-left corner: steps that follow one
 * another go straight down a column, and every extra line out of a step starts a new column to its right.
 * Nodes that were not chosen, and the lines that reach them, are left alone.
 * A stack reads top to bottom, so the chosen nodes must start with a single step and finish on a single step;
 * otherwise the reason comes back as text.
 */
export function stackVertically(whole: Dag, ids: Set<string>): Dag | string {
  const dag = withoutNotes({
    ...whole,
    nodes: whole.nodes.filter((node) => ids.has(node.id)),
    edges: whole.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
  });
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
      id: node.id,
      status: node.status,
      number: numbers.get(node.id)!,
      label: node.kind === "condition" ? "조건: " : node.each ? "반복: " : node.kind === "subdag" ? "묶음: " : "",
      title: node.title,
      requires: dag.edges
        .filter((edge) => edge.target === node.id && !edge.back)
        .sort((a, b) => position.get(a.source)! - position.get(b.source)!)
        .map(({ source, branch }) => branch ? `${numbers.get(source)}(${branchLabels[branch]}일 때)` : numbers.get(source)!),
      // a step next to a big graph could name hundreds of others; past a handful the list stops helping
      together: together.length > 8 ? [...together.slice(0, 8), `외 ${together.length - 8}개`] : together,
      guides: whole.edges.filter((edge) => guides.has(edge.source) && edge.target === node.id).map((edge) => guides.get(edge.source)!),
      // what a finished step says is no longer an instruction
      prompt: node.status === "done" ? "이미 끝난 작업이다. 건너뛴다."
        // a step under way keeps its instruction: the agent picks it up where it was left
        : [
          node.status === "doing" ? "진행 중인 작업이다. 한 것을 확인하고 이어서 끝낸다." : "",
          node.each ? `${node.each} 각각에 대해 안쪽 작업(${numbers.get(node.id)}.1부터)을 처음부터 끝까지 반복한다.` : "",
          node.prompt.trim(),
        ].filter(Boolean).join("\n\n"),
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
  id: string; status?: Status; number: string; label: string; title: string; requires: string[]; together: string[]; guides: string[];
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
      // the number is the order, the id in brackets is the step's name: it stays when lines change
      `${"#".repeat(Math.min(6, depth + 2))} ${item.number}. [${item.id}] ${item.label}${item.title}${item.status ? ` (${statusLabels[item.status]})` : ""}`,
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
      `<task id="${item.number}" ref="${escape(item.id)}" title="${escape(item.label + item.title)}"` +
        (item.status ? ` status="${item.status}"` : "") +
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
      `- [${item.status === "done" ? "x" : " "}] ${item.number}. [${item.id}] ${item.label}${item.title}${item.status === "doing" ? ` (${statusLabels.doing})` : ""}`,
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

export function composePrompt(whole: Dag, format: PromptFormat = "markdown") {
  const dag = withoutNotes(whole);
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
      ...(dag.nodes.some((node) => node.each) ? ["반복은 대상의 항목마다 안쪽 작업을 한 번씩 모두 수행해야 끝난 것입니다."] : []),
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
  const titles = topoSort(dag).filter((node) => node.kind !== "context" && !forPeople(node)).map((node) => node.title);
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
    const moved = from ? { source: id, target: edge.target, shape: edge.shape, targetSide: edge.targetSide } : to ? { ...edge, target: id, targetSide: undefined, bend: undefined } : edge;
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
  const flow = dag.nodes.filter((node) => node.kind !== "context" && !forPeople(node));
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

/** What a new window opens with. The other templates are YAML files the app reads (see `listTemplates`). */
export const starterName = "기능 구현 (병렬 합류)";
export const starter: Dag = {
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
};
