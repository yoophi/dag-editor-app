import { isTauri, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Button } from "@yoophi/ui/components/button";
import { Input } from "@yoophi/ui/components/input";
import { Copy, FolderOpen, Send, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { agentRequestStatus, formatAgentRequest, isActiveRequest, type AgentKind, type RequestStatus } from "../../../entities/dag";
import type { useEditor } from "../../../features/edit-dag";

const agents: { value: AgentKind; name: string }[] = [
  { value: "claude", name: "Claude" }, { value: "codex", name: "Codex" }, { value: "pi", name: "pi" },
];

const stateNames: Record<RequestStatus["state"], string> = {
  queued: "전송 대기 중", running: "실행 중", done: "완료", failed: "실행 실패", uncertain: "실행 여부 확인 필요",
};

type Props = { editor: ReturnType<typeof useEditor>; visible: boolean };

export function AgentPanel({ editor, visible }: Props) {
  const workspace = editor.dag.workspace;
  const [picking, setPicking] = useState(false);
  const directoryBusy = useRef(false);
  const [directoryDraft, setDirectoryDraft] = useState<string | null>(null);
  const directory = workspace?.directory ?? "";
  const editedDirectory = directoryDraft ?? directory;
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const confirmationVersion = useRef(0);
  const [error, setError] = useState("");
  const [request, setRequest] = useState(() => editor.carryAgentDraft.current);
  const [delivered, setDelivered] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [copying, setCopying] = useState(false);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState<RequestStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [submitted, setSubmitted] = useState<{ requestId: string; prompt: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const sendingRef = useRef(false);
  const attempt = useRef<{ requestId: string; prompt: string } | null>(null);
  const waiting = isActiveRequest(status);
  editor.agentInput.current.unsentText = request !== delivered ? request : "";
  editor.agentInput.current.draft = editor.agentInput.current.unsentText.length > 0 || editedDirectory !== directory;
  const directoryConfirmed = !!directory && directory === confirmed && editedDirectory === directory;
  const mounted = useRef(true);
  useEffect(() => {
    editor.carryAgentDraft.current = "";
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const documentId = editor.dag.documentId;
  useEffect(() => {
    if (!isTauri() || !editor.documentReady) return;
    let disposed = false;
    const version = confirmationVersion.current;
    void invoke<string | null>("confirmed_work_directory", { documentId }).then((value) => {
      if (!disposed && confirmationVersion.current === version) setConfirmed(value);
    }).catch((cause) => { if (!disposed) setError(String(cause)); });
    return () => { disposed = true; };
    // the agent that made the document can fill in its folder over MCP, already confirmed
  }, [documentId, editor.documentReady, directory]);

  useEffect(() => {
    if (!isTauri() || !editor.documentReady || sending) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function readStatus() {
      try {
        const next = await agentRequestStatus(documentId);
        if (disposed || sendingRef.current) return;
        setStatus(next);
        setStatusError("");
        if (isActiveRequest(next)) timer = setTimeout(() => void readStatus(), 600);
      } catch (cause) {
        if (disposed || sendingRef.current) return;
        setStatusError(`실행 상태를 확인할 수 없습니다 · ${String(cause)}`);
        timer = setTimeout(() => void readStatus(), 2000);
      }
    }
    void readStatus();
    return () => { disposed = true; clearTimeout(timer); };
  }, [documentId, editor.documentReady, sending, refresh, visible]);

  async function sendRequest() {
    if (sendingRef.current || waiting || !request.trim() || editor.pending || !directoryConfirmed) return;
    editor.agentInput.current.submitting = true;
    sendingRef.current = true;
    setSending(true);
    setError("");
    setCopyStatus("");
    try {
      await editor.syncNow();
      if (!mounted.current) return;
      // Reuse the id when an IPC response was lost. A deliberate retry after a known result gets its own id.
      if (!attempt.current || attempt.current.prompt !== request ||
        (status?.requestId === attempt.current.requestId && (status.state === "failed" || status.state === "uncertain" || status.state === "done"))) {
        attempt.current = { requestId: crypto.randomUUID(), prompt: request };
      }
      setSubmitted(attempt.current);
      const next = await invoke<RequestStatus>("submit_agent_request", { documentId, ...attempt.current });
      if (!mounted.current) return;
      setStatus(next);
      setDelivered(request);
      setStatusError("");
    } catch (cause) {
      if (mounted.current) setError(`전송 실패 · ${String(cause)}`);
    } finally {
      sendingRef.current = false;
      editor.agentInput.current.submitting = false;
      if (mounted.current) { setSending(false); setRefresh((n) => n + 1); }
    }
  }

  async function cancelRequest() {
    if (sendingRef.current || !status || !waiting) return;
    sendingRef.current = true;
    editor.agentInput.current.submitting = true;
    setSending(true);
    setError("");
    try {
      const next = await invoke<RequestStatus>("cancel_agent_request", { documentId, requestId: status.requestId });
      if (mounted.current) setStatus(next);
    } catch (cause) {
      if (mounted.current) setError(`취소 실패 · ${String(cause)}`);
    } finally {
      sendingRef.current = false;
      editor.agentInput.current.submitting = false;
      if (mounted.current) { setSending(false); setRefresh((n) => n + 1); }
    }
  }

  async function commitDirectory(value: string | null, explicit = false) {
    if (directoryBusy.current) return;
    if (value === directory && !explicit) { setDirectoryDraft(null); return; }
    directoryBusy.current = true;
    setPicking(true);
    setError("");
    ++confirmationVersion.current;
    try {
      const selected = value ?? await invoke<string | null>("choose_work_directory");
      if (!mounted.current || selected === null) return;
      const checked = isTauri() && selected
        ? await invoke<string>("confirm_work_directory", { documentId, directory: selected }) : selected;
      if (!mounted.current) return;
      // Confirming the current path does not alter the document or reset its saved CLI session.
      if (checked !== directory) editor.setWorkspace((current) => ({ ...current, directory: checked || undefined }));
      setConfirmed(checked || null);
      setDirectoryDraft(null);
    } catch (cause) {
      if (mounted.current) setError(String(cause));
    } finally {
      directoryBusy.current = false;
      if (mounted.current) setPicking(false);
    }
  }

  async function copyRequest() {
    if (!request.trim()) return;
    setCopying(true);
    setCopyStatus("");
    setError("");
    try {
      const native = isTauri();
      const endpoint = native ? await invoke<string>("agent_endpoint") : null;
      if (!mounted.current) return;
      const text = formatAgentRequest({
        documentId: editor.dag.documentId, workspace, path: editor.path,
        windowId: native ? getCurrentWindow().label : null, endpoint, nodeId: editor.selected?.id,
      }, request);
      if (native) await invoke("copy_agent_text", { text });
      else await navigator.clipboard.writeText(text);
      if (mounted.current) {
        setCopyStatus("요청과 문서 컨텍스트를 복사했습니다.");
        setDelivered(request);
      }
    } catch (cause) {
      if (mounted.current) setError(`복사 실패 · ${String(cause)}`);
    } finally {
      if (mounted.current) setCopying(false);
    }
  }

  return (
    <section className="editor-agent" role="tabpanel" aria-label="에이전트" hidden={!visible}>
      <fieldset disabled={editor.locked || editor.pending || picking || sending || waiting}>
        <label htmlFor="agent-directory">작업 디렉터리</label>
        <div className="agent-row">
          <Input id="agent-directory" value={editedDirectory} placeholder="절대 경로" spellCheck={false}
            onChange={(event) => setDirectoryDraft(event.target.value)}
            onBlur={(event) => { if (directoryDraft !== null) void commitDirectory(event.currentTarget.value); }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void commitDirectory(event.currentTarget.value, true);
              } else if (event.key === "Escape") setDirectoryDraft(null);
            }} />
          {isTauri() && <Button variant="outline" size="icon" type="button" title="폴더 선택" aria-label="폴더 선택" onClick={() => void commitDirectory(null, true)}>
            <FolderOpen size={16} />
          </Button>}
        </div>
        {isTauri() && directory && !directoryConfirmed && <Button variant="outline" type="button"
          disabled={!editor.documentReady} onClick={() => void commitDirectory(editedDirectory, true)}>이 작업 폴더 확인</Button>}
        <label>코딩 에이전트
          <select value={workspace?.agent ?? ""}
            onChange={(event) => editor.setWorkspace({ ...workspace, agent: agents.find((item) => item.value === event.target.value)?.value })}>
            <option value="">미할당</option>
            {agents.map(({ value, name }) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
        <div className="agent-session">
          <span>세션 ID</span>
          <code>{workspace?.sessionId ?? "미할당"}</code>
          <Button variant="outline" type="button" disabled={!workspace?.sessionId}
            onClick={() => editor.setWorkspace({ ...workspace, sessionId: undefined })}>새 세션 시작</Button>
        </div>
      </fieldset>
      <label>추가 요구사항
        <textarea rows={5} value={request} onChange={(event) => { setRequest(event.target.value); setCopyStatus(""); }} />
      </label>
      <div className="agent-actions">
        <Button type="button" disabled={!isTauri() || !editor.documentReady || editor.pending || picking || !directoryConfirmed || !workspace?.agent || !request.trim() || sending || waiting}
          title="작업 디렉터리와 에이전트를 선택해 앱에서 전송" onClick={() => void sendRequest()}>
          <Send size={15} /> 직접 전송
        </Button>
        <Button variant="outline" type="button" disabled={!request.trim() || copying || picking || editedDirectory !== directory} onClick={() => void copyRequest()}>
          <Copy size={15} /> 컨텍스트와 함께 복사
        </Button>
      </div>
      {waiting && <Button variant="outline" type="button" disabled={sending} onClick={() => void cancelRequest()}>
        <Square size={14} /> 요청 취소
      </Button>}
      {status && <div className="agent-response" role="status" aria-live="polite">
        <strong>{stateNames[status.state]}</strong>
        {submitted?.requestId === status.requestId && <p>{submitted.prompt}</p>}
        {status.message && <pre>{status.message}</pre>}
        {(status.state === "failed" || status.state === "uncertain") && <p>요청을 다시 보내거나 새 세션을 시작할 수 있습니다.</p>}
      </div>}
      {statusError && <p role="alert">{statusError}</p>}
      {copyStatus && <p role="status">{copyStatus}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
