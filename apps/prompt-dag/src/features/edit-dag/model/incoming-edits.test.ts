import { expect, test } from "vitest";
import { IncomingEdits } from "./incoming-edits";

const edit = (documentId: string, revision: number) => ({
  document: { documentId, version: 2 as const, nodes: [], edges: [] }, revision,
});

test("a document switch replays only the newest incoming edit above its acknowledged revision", () => {
  const events = new IncomingEdits();
  events.beginSwitch("B");
  expect(events.shouldApply(edit("A", 2), 1, "A")).toBe(true);
  expect(events.shouldApply(edit("B", 4), 2, "A")).toBe(false);
  expect(events.shouldApply(edit("B", 3), 2, "A")).toBe(false);
  expect(events.shouldApply(edit("other", 8), 2, "A")).toBe(false);
  expect(events.finishSwitch("B", 3)).toEqual(edit("B", 4));
  expect(events.shouldApply(edit("A", 8), 4, "B")).toBe(false);
  expect(events.shouldApply(edit("B", 3), 4, "B")).toBe(false);
});

test("reopening the same UUID buffers events too; a failed switch retains only active-document edits", () => {
  const events = new IncomingEdits();
  events.beginSwitch("A");
  expect(events.shouldApply(edit("A", 8), 5, "A")).toBe(false);
  expect(events.finishSwitch("A", 7)).toEqual(edit("A", 8));
  events.beginSwitch("A");
  events.shouldApply(edit("A", 9), 8, "A");
  expect(events.finishSwitch("A", 9)).toBeNull();
  events.beginSwitch("B");
  events.shouldApply(edit("B", 10), 9, "A");
  expect(events.finishSwitch("A", 9)).toBeNull();
  expect(events.shouldApply(edit("B", 12), 9, "A")).toBe(false);
});
