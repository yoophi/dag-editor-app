import { ReactFlowProvider } from "@xyflow/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ConditionNode } from "./condition-node";
import { showsProgress } from "../model/document";

test("conditions keep their exits and omit task progress even in documents that store a status", () => {
  for (const status of ["doing", "done"] as const) {
    const html = renderToStaticMarkup(<ReactFlowProvider><ConditionNode id="decision" type="condition"
      data={{ label: "검증 통과?", prompt: "", status }} selected={false} dragging={false} draggable
      selectable deletable isConnectable zIndex={0} positionAbsoluteX={0} positionAbsoluteY={0} /></ReactFlowProvider>);
    expect(html).toContain("검증 통과?");
    expect(html).toContain("거짓");
    expect(html).not.toMatch(/node-done|data-status=|data-done=/);
  }
  expect(showsProgress("condition")).toBe(false);
  expect(showsProgress("task")).toBe(true);
  expect(showsProgress("subdag")).toBe(true);
});
