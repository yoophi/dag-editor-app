import { expect, test } from "vitest";
import type { DagNode } from "./document";
import { alignNodes, snapToGuides } from "./layout";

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
