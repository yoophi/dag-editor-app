import { expect, test } from "vitest";
import { connectionPort, nearestSide, pinnedStep, portPoint, sides } from "./edge-route";
import { fromDag, toDag } from "./document";

test("all 16 pairs of sides remain attached and orthogonal, including a detour through a moved grip", () => {
  const boxes = [{ x: 0, y: 20, width: 190, height: 90 }, { x: 240, y: 100, width: 150, height: 60 }];
  for (const source of sides) for (const target of sides) {
    const a = portPoint(boxes[0], source), b = portPoint(boxes[1], target);
    expect(nearestSide(boxes[0], a)).toBe(source);
    for (const via of [undefined, { x: 200, y: -80 }]) {
      const points = pinnedStep(a, source, b, target, boxes, via);
      expect(points[0]).toEqual(a);
      expect(points[points.length - 1]).toEqual(b);
      for (const [i, p] of points.slice(1).entries()) {
        const q = points[i];
        expect(p.x === q.x || p.y === q.y).toBe(true);
        expect(boxes.some(box => Math.max(p.x, q.x) > box.x && Math.min(p.x, q.x) < box.x + box.width &&
          Math.max(p.y, q.y) > box.y && Math.min(p.y, q.y) < box.y + box.height)).toBe(false);
      }
      if (via) expect(points.some((p, i) => i > 0 && via.x >= Math.min(p.x, points[i - 1].x) &&
        via.x <= Math.max(p.x, points[i - 1].x) && via.y >= Math.min(p.y, points[i - 1].y) && via.y <= Math.max(p.y, points[i - 1].y))).toBe(true);
    }
  }
});

test("physical ports stay independent from dependency and branch IDs across canvas edits", () => {
  expect(connectionPort("out:left")).toEqual({ side: "left" });
  expect(connectionPort("else:top")).toEqual({ side: "top", branch: "else" });
  expect(connectionPort("then")).toEqual({ branch: "then" });
  const edge = { source: "c", target: "a", branch: "else", back: true, maxLoops: 3,
    sourceSide: "top", targetSide: "right", shape: "step", bend: { x: 12, y: 40 } } as const;
  const canvas = fromDag({ version: 2, nodes: [], edges: [edge] });
  expect(toDag(canvas.nodes, canvas.edges).edges).toEqual([edge]);
});
