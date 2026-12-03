import type { DagNode } from "./document";

type Box = { x: number; y: number; width: number; height: number };

export function boxOf(node: DagNode): Box {
  return { ...node.position, width: node.measured?.width ?? 0, height: node.measured?.height ?? 0 };
}

export const alignments = {
  left: ["x", 0], center: ["x", 0.5], right: ["x", 1],
  top: ["y", 0], middle: ["y", 0.5], bottom: ["y", 1],
} as const;
export type Alignment = keyof typeof alignments;

/** Lines the selected nodes up. Two or more align within their own bounds; a single one aligns against the whole graph. */
export function alignNodes(nodes: DagNode[], alignment: Alignment): DagNode[] {
  const [axis, ratio] = alignments[alignment];
  const size = axis === "x" ? "width" : "height";
  const selected = nodes.filter((node) => node.selected);
  const reference = (selected.length > 1 ? selected : nodes).map(boxOf);
  const start = Math.min(...reference.map((box) => box[axis]));
  const end = Math.max(...reference.map((box) => box[axis] + box[size]));
  const line = start + (end - start) * ratio;
  return nodes.map((node) => node.selected
    ? { ...node, position: { ...node.position, [axis]: line - boxOf(node)[size] * ratio } }
    : node);
}

/** Spreads three or more selected nodes so the gaps between them are equal; the outermost two stay put. */
export function distributeNodes(nodes: DagNode[], axis: "x" | "y"): DagNode[] {
  const size = axis === "x" ? "width" : "height";
  const selected = nodes.filter((node) => node.selected).sort((a, b) => a.position[axis] - b.position[axis]);
  if (selected.length < 3) return nodes;
  const boxes = selected.map(boxOf);
  const last = boxes[boxes.length - 1];
  const free = last[axis] + last[size] - boxes[0][axis] - boxes.reduce((sum, box) => sum + box[size], 0);
  const gap = free / (boxes.length - 1);
  const placed = new Map<string, number>();
  let cursor = boxes[0][axis];
  selected.forEach((node, index) => {
    placed.set(node.id, cursor);
    cursor += boxes[index][size] + gap;
  });
  return nodes.map((node) => placed.has(node.id)
    ? { ...node, position: { ...node.position, [axis]: placed.get(node.id)! } }
    : node);
}

export type Guides = { x?: number; y?: number };

/** Snaps a dragged box so an edge or its centre lines up with the same edge or centre of another box, and reports the lines it snapped to. */
export function snapToGuides(moving: Box, others: Box[], threshold = 6) {
  const position = { x: moving.x, y: moving.y };
  const guides: Guides = {};
  for (const [axis, size] of [["x", "width"], ["y", "height"]] as const) {
    let nearest = threshold;
    for (const other of others) {
      // like meets like: start to start, centre to centre, end to end
      for (const anchor of [0, 0.5, 1]) {
        const line = other[axis] + other[size] * anchor;
        const delta = line - (moving[axis] + moving[size] * anchor);
        if (Math.abs(delta) < nearest) {
          nearest = Math.abs(delta);
          position[axis] = moving[axis] + delta;
          guides[axis] = line;
        }
      }
    }
  }
  return { position, guides };
}

type Point = { x: number; y: number };

/**
 * Corners of a right-angle line from `source` to `target`, which is always entered from its left.
 * `down` is a line leaving a condition's 거짓 exit downwards. `via` is the corner the user dragged.
 * `stacked` is a line running from the bottom of one node to the top of the node below it.
 */
export function stepRoute(source: Point, target: Point, down: boolean, via?: Point, stacked = false): Point[] {
  if (stacked) {
    // one node straight above the other: down, across at the dragged height, down again
    const y = via?.y ?? (source.y + target.y) / 2;
    return [{ x: source.x, y }, { x: target.x, y }];
  }
  if (!down && target.x - 20 >= source.x + 20) {
    const x = via?.x ?? (source.x + target.x) / 2;
    return [{ x, y: source.y }, { x, y: target.y }];
  }
  if (!down) {
    // the target is behind: step clear of the source, pass underneath both nodes, and come up in front of the target
    const y = via?.y ?? Math.max(source.y, target.y) + 70;
    return [{ x: source.x + 20, y: source.y }, { x: source.x + 20, y }, { x: target.x - 20, y }, { x: target.x - 20, y: target.y }];
  }
  // a target above, more or less over the condition, is reached up the condition's left side instead of through it
  const over = target.y < source.y && Math.abs(target.x - 20 - source.x) < 115;
  const entry = over ? source.x - 115 : target.x - 20;
  const corner = via ?? {
    x: entry,
    // a target below and to the right is reached with one turn; anything else loops underneath both ends
    y: entry > source.x && target.y > source.y ? target.y : Math.max(source.y, target.y) + 30,
  };
  return [{ x: source.x, y: corner.y }, corner, { x: corner.x, y: target.y }];
}

const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/**
 * How far an arrow key moves the selection whose top-left corner is `anchor`: 1px, or with Shift to the next
 * multiple of 10 in that direction. The whole selection moves by the same amount, so its spacing is kept.
 * Null for any other key.
 */
export function nudge(key: string, shift: boolean, anchor: Point): Point | null {
  const direction = arrows[key];
  if (!direction) return null;
  const step = (value: number, sign: number) =>
    !shift || sign === 0 ? sign : sign > 0 ? Math.floor(value / 10) * 10 + 10 - value : Math.ceil(value / 10) * 10 - 10 - value;
  return { x: step(anchor.x, direction[0]), y: step(anchor.y, direction[1]) };
}
