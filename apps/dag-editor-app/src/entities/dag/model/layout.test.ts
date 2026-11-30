import { expect, test } from "vitest";
import type { DagNode } from "./document";
import { alignNodes, distributeNodes, snapToGuides, stepRoute } from "./layout";

const node = (id: string, x: number, y: number, selected: boolean): DagNode => ({
  id, position: { x, y }, data: { label: id, prompt: "" }, selected, measured: { width: 100, height: 40 },
});

test("alignNodes aligns a multi-selection within its own bounds", () => {
  const nodes = [node("a", 0, 0, true), node("b", 300, 90, true), node("c", 900, 500, false)];
  expect(alignNodes(nodes, "right").map((n) => n.position.x)).toEqual([300, 300, 900]);
  expect(alignNodes(nodes, "middle").map((n) => n.position.y)).toEqual([45, 45, 500]);
  expect(alignNodes(nodes, "top").map((n) => n.position.y)).toEqual([0, 0, 500]);
});

test("alignNodes aligns a single selection against the whole graph", () => {
  const nodes = [node("a", 0, 0, false), node("b", 300, 90, true), node("c", 900, 500, false)];
  expect(alignNodes(nodes, "left")[1].position.x).toBe(0);
  expect(alignNodes(nodes, "bottom")[1].position.y).toBe(500);
});

test("snapToGuides snaps only within the threshold and reports the guide", () => {
  const other = { x: 200, y: 0, width: 100, height: 40 };
  const near = snapToGuides({ x: 203, y: 300, width: 100, height: 40 }, [other]);
  expect(near).toEqual({ position: { x: 200, y: 300 }, guides: { x: 200 } });
  const centres = snapToGuides({ x: 400, y: 13, width: 60, height: 20 }, [other]);
  expect(centres).toEqual({ position: { x: 400, y: 10 }, guides: { y: 20 } });
  expect(snapToGuides({ x: 96, y: 38, width: 100, height: 40 }, [other]).guides).toEqual({});
  expect(snapToGuides({ x: 520, y: 300, width: 100, height: 40 }, [other]).guides).toEqual({});
});

test("stepRoute turns only at right angles and follows a dragged corner", () => {
  const rightAngled = (points: { x: number; y: number }[]) =>
    points.every((point, index) => index === 0 || point.x === points[index - 1].x || point.y === points[index - 1].y);
  const source = { x: 100, y: 50 };
  for (const [target, down, via] of [
    [{ x: 300, y: 120 }, false, undefined],
    [{ x: 300, y: 120 }, false, { x: 180, y: 0 }],
    [{ x: 300, y: 120 }, true, undefined],
    [{ x: 0, y: 10 }, true, undefined],
    [{ x: 0, y: 10 }, true, { x: -60, y: 200 }],
  ] as const) {
    expect(rightAngled([source, ...stepRoute(source, target, down, via), { x: target.x - 1, y: target.y }, target])).toBe(true);
  }
  expect(stepRoute(source, { x: 300, y: 120 }, false, { x: 180, y: 0 })[0]).toEqual({ x: 180, y: 50 });
  // stacked nodes: the line turns at the height between them, or wherever it was dragged
  expect(stepRoute(source, { x: 130, y: 250 }, false, undefined, true)).toEqual([{ x: 100, y: 150 }, { x: 130, y: 150 }]);
  expect(stepRoute(source, { x: 130, y: 250 }, false, { x: 0, y: 90 }, true)).toEqual([{ x: 100, y: 90 }, { x: 130, y: 90 }]);
  // a loop back to an earlier node dips below both ends by default
  expect(stepRoute(source, { x: 0, y: 10 }, true)[1]).toEqual({ x: -20, y: 80 });
  expect(stepRoute(source, { x: 0, y: 10 }, true, { x: -60, y: 200 })).toEqual([{ x: 100, y: 200 }, { x: -60, y: 200 }, { x: -60, y: 10 }]);
});

test("distributeNodes evens out the gaps and leaves the ends alone", () => {
  const nodes = [node("c", 600, 0, true), node("a", 0, 0, true), node("b", 110, 0, true), node("d", 50, 0, false)];
  // 600 + 100 - 0 minus three widths of 100 leaves 400 of gap, 200 each
  expect(distributeNodes(nodes, "x").map((n) => n.position.x)).toEqual([600, 0, 300, 50]);
  expect(distributeNodes([node("a", 0, 0, true), node("b", 0, 30, true), node("c", 0, 280, true)], "y").map((n) => n.position.y)).toEqual([0, 140, 280]);
  // fewer than three selected: nothing to even out
  expect(distributeNodes(nodes.slice(0, 2), "x")).toEqual(nodes.slice(0, 2));
});
