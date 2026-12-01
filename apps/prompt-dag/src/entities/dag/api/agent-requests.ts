import { invoke } from "@tauri-apps/api/core";

export type RequestStatus = {
  documentId: string;
  requestId: string;
  state: "queued" | "running" | "done" | "failed" | "uncertain";
  message: string | null;
};

export function agentRequestStatus(documentId: string) {
  return invoke<RequestStatus | null>("agent_request_status", { documentId });
}

export function isActiveRequest(status: RequestStatus | null) {
  return status?.state === "queued" || status?.state === "running";
}
