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
 */
// shortcut: a line leaving rightwards for a node behind it runs straight back across; give it the detour used for `down` if such lines become common
export function stepRoute(source: Point, target: Point, down: boolean, via?: Point): Point[] {
  if (!down) {
    const x = via?.x ?? (source.x + target.x) / 2;
    return [{ x, y: source.y }, { x, y: target.y }];
  }
  const entry = target.x - 20;
  const corner = via ?? {
    x: entry,
    // a target below and to the right is reached with one turn; anything else loops underneath both ends
    y: entry > source.x && target.y > source.y ? target.y : Math.max(source.y, target.y) + 30,
  };
  return [{ x: source.x, y: corner.y }, corner, { x: corner.x, y: target.y }];
}
