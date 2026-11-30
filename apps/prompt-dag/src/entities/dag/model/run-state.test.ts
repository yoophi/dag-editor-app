import { expect, it } from "vitest";
import { emptyRun, reportFor, visibleRun, type RunState } from "./run-state";

it("keeps a nested DAG locked without borrowing reports from same-name root nodes", () => {
  const state: RunState = {
    active: true,
    failures: { test: "Timeout" },
    branches: { retry: { branch: "else", iteration: 2 } },
  };
  expect(visibleRun(state, false)).toEqual(state);
  expect(visibleRun(state, true)).toEqual({ ...emptyRun, active: true });
  expect(visibleRun({ ...state, active: false }, false)).toEqual(emptyRun);
});

it("looks up only reported node IDs, including names inherited from Object", () => {
  expect(reportFor({}, "constructor")).toBeUndefined();
  expect(reportFor({ constructor: "timeout" }, "constructor")).toBe("timeout");
});
