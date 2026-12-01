import type { Branch, Side } from "./document";

export type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
export const sides: Side[] = ["top", "right", "bottom", "left"];
const normal = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] } as const;

export function connectionPort(handle?: string | null): { branch?: Branch; side?: Side } {
  const [kind, side] = handle?.split(":") ?? [];
  return {
    branch: kind === "then" || kind === "else" ? kind : undefined,
    side: sides.find((value) => value === side),
  };
}

export function portPoint(box: Box, side: Side): Point {
  const [x, y] = normal[side];
  return { x: box.x + box.width * (1 + x) / 2, y: box.y + box.height * (1 + y) / 2 };
}

const distance = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

export function nearestSide(box: Box, point: Point): Side {
  return sides.reduce((best, side) =>
    distance(point, portPoint(box, side)) < distance(point, portPoint(box, best)) ? side : best);
}

export function outside(p: Point, side: Side, amount: number): Point {
  return { x: p.x + normal[side][0] * amount, y: p.y + normal[side][1] * amount };
}

function crosses(a: Point, b: Point, box: Box) {
  return Math.max(a.x, b.x) > box.x && Math.min(a.x, b.x) < box.x + box.width
    && Math.max(a.y, b.y) > box.y && Math.min(a.y, b.y) < box.y + box.height;
}

// Connect two points by orthogonal segments. Search the small grid formed by their
// coordinates and four lanes around each end node. Prefer shorter paths with fewer turns.
function routeLeg(a: Point, b: Point, boxes: Box[]): Point[] {
  const corner = { x: b.x, y: a.y };
  const other = { x: a.x, y: b.y };
  const clear = (p: Point, q: Point) => !boxes.some((box) => crosses(p, q, box));
  for (const turn of [corner, other]) {
    if (clear(a, turn) && clear(turn, b)) return [a, turn, b];
  }
  const lanes = (axis: "x" | "y", size: "width" | "height") => [...new Set([
    a[axis], b[axis], ...boxes.flatMap((box) => [box[axis] - 16, box[axis] + box[size] + 16]),
  ])].sort((l, r) => l - r);
  const xs = lanes("x", "width"), ys = lanes("y", "height");
  type Visit = { x: number; y: number; axis: string; cost: number; path: Point[] };
  const open: Visit[] = [{ x: xs.indexOf(a.x), y: ys.indexOf(a.y), axis: "", cost: 0, path: [a] }];
  const visited = new Set<string>();
  while (open.length) {
    open.sort((left, right) => right.cost - left.cost);
    const visit = open.pop()!;
    const key = [visit.x, visit.y, visit.axis].join(",");
    if (visited.has(key)) continue;
    visited.add(key);
    const point = visit.path[visit.path.length - 1];
    if (point.x === b.x && point.y === b.y) return visit.path;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = visit.x + dx, y = visit.y + dy;
      if (x < 0 || y < 0 || x >= xs.length || y >= ys.length) continue;
      const next = { x: xs[x], y: ys[y] };
      if (!clear(point, next)) continue;
      const axis = dx ? "x" : "y";
      const cost = visit.cost + distance(point, next) + (visit.axis === axis ? 0 : 4);
      open.push({ x, y, axis, cost, path: [...visit.path, next] });
    }
  }
  // Nodes can overlap or a user may deliberately drag the grip inside a node.
  return [a, corner, b];
}

export function pinnedStep(source: Point, sourceSide: Side, target: Point, targetSide: Side, boxes: Box[], via?: Point) {
  const start = outside(source, sourceSide, 16), end = outside(target, targetSide, 16);
  const legs = via ? [...routeLeg(start, via, boxes), ...routeLeg(via, end, boxes)] : routeLeg(start, end, boxes);
  const points: Point[] = [];
  for (const p of [source, ...legs, target]) {
    if (points.length && distance(points[points.length - 1], p) === 0) continue;
    const a = points[points.length - 2], b = points[points.length - 1];
    if (a && ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y)) && distance(a, b) + distance(b, p) === distance(a, p)) points.pop();
    points.push(p);
  }
  return points;
}
