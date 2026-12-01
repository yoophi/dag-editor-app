import type { Workspace } from "./document";

type Context = {
  documentId: string;
  workspace?: Workspace;
  path: string | null;
  windowId: string | null;
  endpoint: string | null;
  nodeId?: string;
};

export function formatAgentRequest(context: Context, request: string) {
  const { documentId, workspace, path, windowId, endpoint, nodeId } = context;
  const directory = workspace?.directory;
  if (directory && !/^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\)/.test(directory)) {
    throw new Error("작업 디렉터리에 절대 경로를 입력해 주세요.");
  }
  return [
    `PromptDAG documentId: ${documentId}`,
    `작업 디렉터리: ${directory ?? "미할당"}`,
    `문서 경로: ${path ?? "미저장"}`,
    `복사 당시 창 ID: ${windowId ?? "브라우저 미리보기"}`,
    `코딩 에이전트: ${workspace?.agent ?? "미할당"}`,
    `세션 ID: ${workspace?.sessionId ?? "미할당"}`,
    `PromptDAG MCP: ${endpoint ?? "브라우저 미리보기 · 앱에서 문서를 열어 연결하세요."}`,
    ...(nodeId ? [`관련 노드 ID: ${nodeId}`] : []),
    "",
    "get_dag에 위 documentId를 지정해 현재 열린 문서를 조회하세요. 모든 편집에 같은 documentId와 방금 읽은 version을 expectedVersion으로 전달하세요. 충돌 시 다시 조회하세요. 일치하는 문서가 없거나 여러 개면 사용자에게 대상을 확인하세요.",
    ...(endpoint ? ["MCP 플러그인이 없는 CLI에서는 위 주소에 JSON-RPC tools/call 요청을 보내 같은 도구를 호출할 수 있습니다."] : []),
    "",
    "추가 요구사항",
    request,
  ].join("\n");
}
