import { expect, test } from "vitest";
import { formatAgentRequest } from "./agent-request";

const context = {
  documentId: crypto.randomUUID(), path: "/project/DAG A.yaml", windowId: "w-2", endpoint: "http://127.0.0.1:7891/mcp",
  workspace: { directory: "/project with spaces", agent: "pi" as const, sessionId: "actual-session" }, nodeId: "check",
};

test("clipboard text contains the persistent routing target, full context and exact input", () => {
  const request = "  첫 줄\n‘검증’ 노드 이름 변경\n\n";
  const text = formatAgentRequest(context, request);
  expect(text.split("\n", 1)).toEqual([`PromptDAG documentId: ${context.documentId}`]);
  for (const field of ["문서 경로: /project/DAG A.yaml", "복사 당시 창 ID: w-2", "작업 디렉터리: /project with spaces",
    "코딩 에이전트: pi", "세션 ID: actual-session", "관련 노드 ID: check", "http://127.0.0.1:7891/mcp", "expectedVersion", "tools/call"]) {
    expect(text).toContain(field);
  }
  expect(text.endsWith("추가 요구사항\n" + request)).toBe(true);
});

test("unassigned and unsaved documents can be copied, and relative work directories are reported", () => {
  const empty = formatAgentRequest({ ...context, path: null, workspace: undefined }, "hello");
  expect(empty).toContain("문서 경로: 미저장");
  expect(empty).toContain("작업 디렉터리: 미할당");
  expect(empty).toContain("세션 ID: 미할당");
  expect(() => formatAgentRequest({ ...context, workspace: { directory: "relative/path" } }, "hi")).toThrow("절대 경로");
});
