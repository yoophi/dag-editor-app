import { connectDocument, enqueueSync } from "./document-sync";
import { IncomingEdits } from "./incoming-edits";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { addEdge, useEdgesState, useNodesState, useReactFlow, type Connection, type EdgeChange, type NodeChange } from "@xyflow/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  agentRequestStatus, isActiveRequest, showsProgress, alignNodes, applyAgentDocument, documentBinding, sameCanvas, workspaceAfterChange, boxOf, distributeNodes, snapToGuides, type Alignment, type Guides,
  emptyRun, visibleRun, onCloseWindow, replyToClose, type CloseWindowRequest, getRunState, onRunState, setRunMode,
  connectionPort, boundary, changedNodes, collapse, composePrompt, createsCycle, defaultBlockColor, expand, holds, isGhost, lastSerial, renameNode, stackVertically, fromDag, listTemplates, liveDocument, maxNodes, onAgentDocument, openDocument, saveDocument, switchDocument, syncDocument,
  starter, starterName, toDag, type Branch, type Dag, type DagEdge, type DagNode, type EdgeShape, type Kind, type Status, type Workspace,
} from "../../../entities/dag";

const initial = fromDag(starter);
const blank: Dag = { version: 2, nodes: [], edges: [] };

/** Use the same canvas representation for disk snapshots and live edits when tracking unsaved changes. */
function rootDocument(source: Dag, template = false) {
  const canvas = fromDag(source);
  return { ...toDag(canvas.nodes, canvas.edges), serial: lastSerial(source) || undefined, ...documentBinding(source, template) };
}

function documentPrompts(document: Dag) {
  return {
    markdown: composePrompt(document, "markdown"), xml: composePrompt(document, "xml"), checklist: composePrompt(document, "checklist"),
  };
}

export function useEditor() {
  const flow = useReactFlow<DagNode, DagEdge>();
  const [nodes, setNodes, onNodesChange] = useNodesState(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initial.edges);
  // `view` is what the canvas shows: the whole DAG, or one sub DAG being edited on its own.
  // `stack` remembers the DAGs it was entered from, so `dag` is always the whole document.
  const [stack, setStack] = useState<{ parent: Dag; id: string }[]>([]);
  const currentNodes = useRef(nodes);
  currentNodes.current = nodes;
  const currentStack = useRef(stack);
  currentStack.current = stack;
  const view = useMemo(() => toDag(nodes, edges), [nodes, edges]);
  // the highest T-n number given out so far; it only grows, so a deleted step's id is never reused
  const [serial, setSerial] = useState(() => lastSerial(starter));
  const [binding, setBinding] = useState(() => documentBinding(starter));
  const graph = useMemo(() => ({
    ...stack.reduceRight<Dag>((inner, frame) => ({
      ...frame.parent,
      nodes: frame.parent.nodes.map((node) => node.id === frame.id ? { ...node, dag: inner } : node),
    }), view),
    serial: serial || undefined,
  }), [view, stack, serial]);
  const dag = useMemo(() => ({ ...graph, ...binding }), [graph, binding]);
  const graphSnapshot = useMemo(() => JSON.stringify(graph), [graph]);
  const snapshot = useMemo(() => JSON.stringify(dag), [dag]);
  // moving things around does not change the prompt, so it is only recomposed when the structure or wording does
  const structure = useMemo(() => JSON.stringify(graph, (key, value) =>
    key === "x" || key === "y" || key === "bend" || key === "sourceSide" || key === "targetSide" || key === "shape" || key === "width" || key === "height" ? undefined : value), [graph]);
  const prompts = useMemo(() => documentPrompts(graph), [structure]);
  const [saved, setSaved] = useState(snapshot);
  const [documentKey, setDocumentKey] = useState(0);
  const [documentGeneration, setDocumentGeneration] = useState(0);
  const [guides, setGuides] = useState<Guides>({});
  const [linked, setLinked] = useState(false);
  const [revision, setRevision] = useState(0);
  const pendingSync = useRef(Promise.resolve());
  const [path, setPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState(emptyRun);
  const [switchingRun, setSwitchingRun] = useState(false);
  const runEvents = useRef(0);
  const runLock = useRef(false);
  const locked = run.active || switchingRun;
  runLock.current = locked;
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const initialEvents = runEvents.current;
    const stop = onRunState((state) => {
      if (disposed) return;
      runEvents.current++;
      runLock.current = state.active;
      setRun(state);
    });
    void stop.then(() => getRunState()).then((state) => {
      if (!disposed && runEvents.current === initialEvents) {
        runLock.current = state.active;
        setRun(state);
      }
    }).catch((cause: unknown) => { if (!disposed) setError(String(cause)); });
    return () => {
      disposed = true;
      void stop.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);
  // the starter until the app's template files are read; outside the app (a browser) it stays that way
  const [templates, setTemplates] = useState<Record<string, Dag>>({ [starterName]: starter, "빈 문서": blank });
  useEffect(() => {
    if (!isTauri()) return;
    listTemplates()
      .then((list) => setTemplates({ ...Object.fromEntries(list.map(({ name, document }) => [name, document])), "빈 문서": blank }))
      .catch((cause: unknown) => setError(String(cause)));
  }, []);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const dropPosition = useRef<{ x: number; y: number } | null>(null);
  const forward = edges.filter((edge) => !edge.animated);
  const commonShape = edges.every((edge) => edge.data?.shape === edges[0].data?.shape) ? edges[0]?.data?.shape : undefined;
  const latest = useRef<Dag>(dag);
  const base = useRef<Dag>(dag);
  const activeId = useRef(binding.documentId);
  const seenRevision = useRef(-1);
  const attached = useRef(false);
  const incomingEdits = useRef(new IncomingEdits());
  const agentInput = useRef({ draft: false, unsentText: "", submitting: false });
  const carryAgentDraft = useRef("");
  latest.current = dag;
  const dirty = snapshot !== saved;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  function unsavedWork() {
    return [dirtyRef.current && "저장하지 않은 문서 변경", agentInput.current.draft && "작성 중인 에이전트 입력"].filter(Boolean).join(" 및 ");
  }

  async function canLeaveDocument(closing = false) {
    const documentId = activeId.current;
    let running = agentInput.current.submitting;
    let statusUnavailable = false;
    if (attached.current && !running) {
      try {
        running = isActiveRequest(await agentRequestStatus(documentId));
      } catch (cause) {
        if (!closing) throw cause;
        statusUnavailable = true;
      }
    }
    if (running || agentInput.current.submitting) {
      setError("에이전트 요청이 진행 중입니다. 완료를 기다리거나 에이전트 탭에서 취소해 주세요.");
      return false;
    }
    if (documentId !== activeId.current) return false;
    const unsaved = unsavedWork();
    if (statusUnavailable) {
      const close = unsaved ? `${unsaved}을 버리고 창을 닫을까요?` : "창을 닫을까요?";
      return window.confirm(`에이전트 요청 상태를 확인할 수 없어 진행 중인 요청이 중단될 수 있습니다. ${close}`);
    }
    return !unsaved || window.confirm(`${unsaved}을 버릴까요?`);
  }

  useEffect(() => {
    if (!isTauri()) return;
    const stop = onCloseWindow(async (request: CloseWindowRequest) => {
      const blocked = (reason: string) => replyToClose(request, "blocked", reason);
      if (busy.current || !attached.current) return blocked("파일 작업 중이거나 창을 여는 중입니다.");
      busy.current = true;
      setPending(true);
      try {
        if (activeId.current !== request.documentId) return blocked("창의 문서가 바뀌었습니다.");
        const status = await agentRequestStatus(request.documentId);
        if (agentInput.current.submitting || isActiveRequest(status)) return blocked("에이전트 요청이 진행 중입니다.");
        if (activeId.current !== request.documentId) return blocked("창의 문서가 바뀌었습니다.");
        const unsaved = unsavedWork();
        const snapshot = JSON.stringify(latest.current);
        const input = agentInput.current.unsentText;
        if (unsaved && !request.confirm) return blocked(unsaved);
        if (unsaved) {
          // Reply before the modal: the MCP caller need not wait for a human to choose.
          await replyToClose(request, "confirmation_requested", unsaved);
          if (!await window.confirm(`${unsaved}을 버리고 창을 닫을까요?`)) return;
        } else {
          await replyToClose(request, "closing");
        }
        if (activeId.current === request.documentId && snapshot === JSON.stringify(latest.current)
          && input === agentInput.current.unsentText && !agentInput.current.submitting) {
          await getCurrentWindow().destroy();
        }
      } catch (cause) {
        await blocked(String(cause));
      } finally {
        busy.current = false;
        setPending(false);
      }
    });
    return () => { void stop.then(unlisten => unlisten()); };
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested(async (event) => {
      if (busy.current) { event.preventDefault(); return; }
      busy.current = true;
      setPending(true);
      try {
        if (!await canLeaveDocument(true)) event.preventDefault();
      } catch (cause) {
        event.preventDefault();
        setError(String(cause));
      } finally {
        busy.current = false;
        setPending(false);
      }
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch((cause: unknown) => setError(String(cause)));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  function applyIncoming(incoming: Dag, revision: number) {
    if (!incomingEdits.current.shouldApply({ document: incoming, revision }, seenRevision.current, attached.current ? activeId.current : null)) return;
    const sameDocument = activeId.current === incoming.documentId;
    const canvas = fromDag(incoming);
    const canonical = { ...incoming, ...toDag(canvas.nodes, canvas.edges) };
    const { document, remote, conflicts } = sameDocument && !runLock.current
      ? applyAgentDocument(base.current, latest.current, canonical)
      : { document: canonical, remote: canonical, conflicts: [] };
    const nextBinding = documentBinding(document);
    const previous = latest.current;
    activeId.current = nextBinding.documentId;
    seenRevision.current = revision;
    base.current = remote;
    latest.current = document;
    setBinding(nextBinding);
    setRevision(revision);
    if (conflicts.length) setError(`동시 편집 충돌 · 로컬 편집을 유지했습니다 (${conflicts.join(", ")}).`);
    // The first answer to a question can supply only the session ID. Leave the canvas,
    // including the current sub-DAG, selection and viewport, in place in that case.
    if (sameDocument && sameCanvas(previous, document)) return;
    if (runLock.current) {
      // Keep the viewport, selection and nested location while a running step changes status.
      let inner = document;
      const frames: typeof stack = [];
      for (const { id } of currentStack.current) {
        const child = inner.nodes.find((node) => node.id === id)?.dag;
        if (!child) break;
        frames.push({ parent: inner, id });
        inner = child;
      }
      const selectedIds = new Set(currentNodes.current.filter((node) => node.selected).map((node) => node.id));
      show(inner, frames, false);
      setNodes((updated) => updated.map((node) => selectedIds.has(node.id) ? { ...node, selected: true } : node));
    } else {
      show(document, []);
    }
    const changed = changedNodes(previous, document);
    setNotice(`에이전트가 캔버스를 바꿨습니다 (노드 ${changed}개 변경).`);
  }

  // coding agents work on the same DAG over MCP: their replacement lands here, every edit here is reported back
  useEffect(() => {
    if (!isTauri()) return;
    return connectDocument(
      (active) => onAgentDocument(({ document, revision }) => { if (active()) applyIncoming(document, revision); }),
      async (active) => {
        // Subscribe first so an agent can write as soon as open_window returns.
        let saved = await liveDocument();
        if (!active()) return;
        if (!saved && seenRevision.current < 0) {
          // Bind the valid startup graph even if the user is still typing an incomplete edit.
          const initial = base.current;
          try {
            await syncDocument(initial, documentPrompts(initial), null, 0);
          } catch (cause) {
            saved = await liveDocument();
            if (!saved) throw cause;
          }
          if (!active()) return;
        }
        if (saved) {
          setPath(saved.path);
          if (saved.revision > seenRevision.current) applyIncoming(saved.document, saved.revision);
        }
        attached.current = true;
        setLinked(true);
      },
      (cause) => setError(String(cause)),
    );
  }, [setNodes, setEdges]);

  async function syncNow() {
    if (!isTauri()) return;
    if (!attached.current) throw new Error("문서 연결을 기다려 주세요.");
    // Deliver local snapshots in order. A pending debounced write must finish before
    // the explicit flush used by Direct Send, even when both share a webview revision.
    await enqueueSync(pendingSync, async () => {
      if (activeId.current !== dag.documentId || seenRevision.current > revision)
        throw new Error("문서가 갱신되었습니다. 최신 내용을 확인해 주세요.");
      await syncDocument(dag, prompts, path, revision);
      if (activeId.current === dag.documentId && seenRevision.current <= revision) base.current = dag;
    });
  }

  useEffect(() => {
    if (!isTauri() || !linked) return;
    // A temporarily invalid draft stays local. Explicit command sends surface the validation error.
    const timer = setTimeout(() => void syncNow().catch(() => {}), 200);
    return () => clearTimeout(timer);
  }, [snapshot, linked, path, revision]);

  /** Puts a DAG on the canvas. Inside a sub DAG (`frames` not empty) it is framed by ghosts for its surroundings. */
  function show(document: Dag, frames: typeof stack, refit = true) {
    const next = fromDag(document);
    const frame = frames[frames.length - 1];
    const around = frame ? boundary(frame.parent, frame.id, document) : { nodes: [], edges: [] };
    setNodes([...next.nodes, ...around.nodes]);
    setEdges([...next.edges, ...around.edges]);
    setStack(frames);
    // a whole document arriving (opened, a template, from an agent) brings its own count
    if (frames.length === 0) setSerial((current) => Math.max(document.serial ? 0 : current, lastSerial(document)));
    if (refit) setDocumentKey((key) => key + 1);
  }

  // the ghosts hang off the sub DAG's first and last steps, which change as lines are drawn and cut
  const frame = stack[stack.length - 1];
  const ghostEdges = frame ? boundary(frame.parent, frame.id, view).edges : [];
  useEffect(() => {
    if (frame) setEdges((current) => [...current.filter((edge) => !isGhost(edge.source) && !isGhost(edge.target)), ...ghostEdges]);
  }, [ghostEdges.map((edge) => edge.id).join()]);

  // Undo history: each entry is a canvas and the sub DAGs it was entered through, which together are a whole document.
  // `present` is the last settled state; a burst of changes (a drag, typing) settles into one entry.
  // `key` is the whole document as text, to tell a real change from the same state arriving again.
  type Moment = { view: Dag; stack: typeof stack; key: string };
  const history = useRef<{ past: Moment[]; future: Moment[]; present: Moment | null; restoring: boolean }>(
    { past: [], future: [], present: null, restoring: false },
  );
  const [steps, setSteps] = useState({ undo: 0, redo: 0 });
  useEffect(() => {
    const record = history.current;
    const moment = { view, stack, key: graphSnapshot };
    if (record.restoring || !record.present || record.present.key === graphSnapshot) {
      record.restoring = false;
      record.present = moment;
      return;
    }
    const timer = setTimeout(() => {
      record.past = [...record.past.slice(-99), record.present!];
      record.future = [];
      record.present = moment;
      setSteps({ undo: record.past.length, redo: 0 });
    }, 400);
    return () => clearTimeout(timer);
  }, [graphSnapshot]);

  /** Steps the document back (`undo`) or forward again. */
  function travel(undo: boolean) {
    if (runLock.current) return;
    const record = history.current;
    const [from, to] = undo ? [record.past, record.future] : [record.future, record.past];
    const now = { view, stack, key: graphSnapshot };
    // changes still settling are a state of their own: undoing them returns to `present` without popping
    const unsettled = record.present !== null && record.present.key !== graphSnapshot;
    const target = undo && unsettled ? record.present : from.pop();
    if (!target) return;
    to.push(undo && unsettled ? now : record.present ?? now);
    record.present = target;
    record.restoring = true;
    setSteps({ undo: record.past.length, redo: record.future.length });
    show(target.view, target.stack, false);
  }

  async function replace(document: Dag, filePath: string | null) {
    const normalized = rootDocument(document, filePath === null);
    const nextBinding = { title: normalized.title, documentId: normalized.documentId, workspace: normalized.workspace };
    let newRevision = revision;
    if (isTauri()) {
      incomingEdits.current.beginSwitch(nextBinding.documentId);
      try {
        newRevision = await switchDocument(normalized, documentPrompts(normalized), filePath, revision, activeId.current);
      } catch (cause) {
        const retained = incomingEdits.current.finishSwitch(activeId.current, seenRevision.current);
        if (retained) applyIncoming(retained.document, retained.revision);
        throw cause;
      }
    }
    activeId.current = nextBinding.documentId;
    seenRevision.current = newRevision;
    latest.current = normalized;
    base.current = normalized;
    history.current = { past: [], future: [], present: null, restoring: false };
    setSteps({ undo: 0, redo: 0 });
    setSaved(filePath && !document.documentId ? "" : JSON.stringify(normalized));
    setBinding(nextBinding);
    setRevision(newRevision);
    show(normalized, []);
    setSerial(lastSerial(normalized));
    setPath(filePath);
    setError(null);
    carryAgentDraft.current = "";
    setDocumentGeneration((generation) => generation + 1);
    const pendingEdit = incomingEdits.current.finishSwitch(nextBinding.documentId, newRevision);
    if (pendingEdit) applyIncoming(pendingEdit.document, pendingEdit.revision);
  }

  async function canReplace() {
    return (!isTauri() || attached.current) && !runLock.current && await canLeaveDocument();
  }

  async function runFileAction(action: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(String(cause));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function updateSelected(data: Partial<DagNode["data"]>) {
    setNodes((current) => current.map((node) => node.selected
      ? { ...node, data: { ...node.data, ...data } }
      : node));
  }

  return {
    nodes, edges, documentKey, documentGeneration, carryAgentDraft, agentInput, guides, locked, switchingRun, dag, revision, syncNow, documentReady: !isTauri() || linked,
    setWorkspace: (next: Workspace | undefined | ((current: Workspace | undefined) => Workspace | undefined)) =>
      setBinding((current) => ({ ...current, workspace: workspaceAfterChange(current.workspace, typeof next === "function" ? next(current.workspace) : next) })),
    /** Renames the document; a blank title clears it, since the document format has no empty title. */
    setTitle: (title: string) => setBinding((current) => ({ ...current, title: title.trim() || undefined })),
    run: visibleRun(run, stack.length > 0),
    toggleRun: async () => {
      if (switchingRun || busy.current || (isTauri() && !linked)) return;
      const before = runEvents.current;
      runLock.current = true;
      setSwitchingRun(true);
      try {
        if (isTauri() && !run.active) await syncNow();
        const state = isTauri() ? await setRunMode(!run.active) : { ...emptyRun, active: !run.active };
        if (runEvents.current === before) setRun(state);
      } catch (cause) {
        setError(String(cause));
      } finally {
        setSwitchingRun(false);
      }
    },
    canToggleRun: !switchingRun && !pending && (!isTauri() || linked),
    onEdgesChange: (changes: EdgeChange<DagEdge>[]) => onEdgesChange(runLock.current
      ? changes.filter((change) => change.type === "select") : changes),
    // while one node is dragged, pull it onto nearby alignment lines and show them
    onNodesChange: (changes: NodeChange<DagNode>[]) => {
      if (runLock.current) {
        onNodesChange(changes.filter((change) => change.type === "select" ||
          (change.type === "dimensions" && !change.setAttributes && !change.resizing)));
        return;
      }
      const [change] = changes;
      const moving = change?.type === "position" && nodes.find((node) => node.id === change.id);
      if (changes.length === 1 && change.type === "position" && change.dragging && change.position && moving) {
        const snapped = snapToGuides(
          { ...boxOf(moving), ...change.position },
          nodes.filter((node) => node !== moving).map(boxOf),
        );
        change.position = snapped.position;
        dropPosition.current = snapped.position;
        setGuides(snapped.guides);
      } else {
        // the drop reports the raw pointer position again, so keep the last snapped one
        if (changes.length === 1 && change.type === "position" && change.position && dropPosition.current) {
          change.position = dropPosition.current;
        }
        dropPosition.current = null;
        if (guides.x !== undefined || guides.y !== undefined) setGuides({});
      }
      // a locked block carries the nodes on it: move them by as much as the block is about to move
      // (after snapping above, so both move by the snapped amount)
      for (const move of changes) {
        if (move.type !== "position" || !move.position) continue;
        const to = move.position;
        setNodes((current) => {
          const block = current.find((node) => node.id === move.id && node.type === "block" && node.data.locked);
          if (!block) return current;
          const area = { ...block.position, width: block.width ?? 0, height: block.height ?? 0 };
          const [dx, dy] = [to.x - block.position.x, to.y - block.position.y];
          return current.map((node) => node.className === "locked-member" && holds(area, node.position)
            ? { ...node, position: { x: node.position.x + dx, y: node.position.y + dy } }
            : node);
        });
      }
      onNodesChange(changes);
    },
    /** Folds the selected nodes into one sub DAG node. */
    foldSelected: () => {
      const ids = new Set(nodes.filter((node) => node.selected && node.type !== "block").map((node) => node.id));
      const folded = collapse(view, ids, crypto.randomUUID());
      if (typeof folded === "string") return setError(folded);
      show(folded, stack);
    },
    /** The title of the sub DAG being edited on its own, or null on the whole DAG. */
    editing: frame ? frame.parent.nodes.find((node) => node.id === frame.id)?.title ?? "" : null,
    /** Opens a sub DAG on a canvas of its own. */
    enter: (id: string) => {
      const inner = view.nodes.find((node) => node.id === id)?.dag;
      if (inner) show(inner, [...stack, { parent: view, id }]);
    },
    /** Returns to the DAG the sub DAG was opened from, keeping the edits made inside. */
    back: () => {
      if (!frame) return;
      show({
        ...frame.parent,
        nodes: frame.parent.nodes.map((node) => node.id === frame.id ? { ...node, dag: view } : node),
      }, stack.slice(0, -1));
    },
    /** Puts the selected sub DAG's nodes back on the canvas so they can be edited. */
    unfoldSelected: () => {
      const id = nodes.find((node) => node.selected && node.type === "subdag")?.id;
      if (!id) return;
      show(expand(view, id), stack);
    },
    /** Locks or unlocks the selected block. Locked, it moves the nodes on it and they cannot be picked one by one. */
    toggleLock: () => {
      const id = nodes.find((node) => node.selected && node.type === "block")?.id;
      show({ ...view, blocks: view.blocks?.map((block) => block.id === id ? { ...block, locked: !block.locked } : block) }, stack, false);
    },
    canAddBlock: nodes.some((node) => node.selected && node.type !== "block"),
    /** Puts a background block behind the selected nodes, sized to hold them with room for its title. */
    addBlock: () => {
      const boxes = nodes.filter((node) => node.selected && node.type !== "block").map(boxOf);
      if (boxes.length === 0) return;
      const x = Math.min(...boxes.map((box) => box.x)) - 24;
      const y = Math.min(...boxes.map((box) => box.y)) - 44;
      const width = Math.max(...boxes.map((box) => box.x + box.width)) + 24 - x;
      const height = Math.max(...boxes.map((box) => box.y + box.height)) + 24 - y;
      const block = fromDag({
        version: 2, nodes: [], edges: [],
        blocks: [{ id: crypto.randomUUID(), title: "그룹", color: defaultBlockColor, x, y, width, height }],
      }).nodes[0];
      // first in the list so it is drawn underneath everything else
      setNodes((current) => [block, ...current]);
    },
    /** Turns a node (the selected one unless named) into a task, a condition or a context note, fixing its lines to suit. */
    setKind: (kind: Exclude<Kind, "subdag">, id = nodes.find((node) => node.selected)?.id) => {
      setNodes((current) => current.map((node) => node.id === id
        ? { ...node, type: kind }
        : node));
      setEdges((current) => current
        // only a condition can loop back, so anything else drops those lines; a new condition sends its lines out of 참
        .filter((edge) => edge.source !== id || kind === "condition" || !edge.animated)
        // a context note is not a step, so nothing leads into it; a note takes no lines at all
        .filter((edge) => edge.target !== id || kind !== "context")
        .filter((edge) => (edge.source !== id && edge.target !== id) || (kind !== "note" && kind !== "text"))
        .map((edge) => edge.source !== id ? edge : fromDag({
          version: 2,
          nodes: [],
          edges: [{ ...toDag([], [edge]).edges[0], branch: kind === "condition" ? (edge.sourceHandle as Branch | null) ?? "then" : undefined }],
        }).edges[0]));
    },
    /** Sets how far a step is; no status means still to do. With the node in a selection, the whole selection follows. */
    setStatus: (id: string, status: Status | undefined) => setNodes((current) => {
      const withSelection = current.find((node) => node.id === id)?.selected;
      return current.map((node) => (node.id === id || (withSelection && node.selected)) && showsProgress(node.type) && !isGhost(node.id)
        ? { ...node, data: { ...node.data, status } }
        : node);
    }),
    /** Gives the selected node another id. False when the id is empty or already taken. */
    renameSelected: (to: string) => {
      if (runLock.current) return false;
      const from = nodes.find((node) => node.selected)?.id;
      const renamed = from === undefined ? null : renameNode(view, from, to.trim());
      if (!renamed) return false;
      show(renamed, stack, false);
      setNodes((current) => current.map((node) => node.id === to.trim() ? { ...node, selected: true } : node));
      return true;
    },
    /** Reshapes one line, or the whole selection when that line is part of it. */
    setEdgeShape: (id: string, shape: EdgeShape | undefined) => setEdges((current) => {
      const withSelection = current.find((edge) => edge.id === id)?.selected;
      return current.map((edge) => edge.id === id || (withSelection && edge.selected)
        ? { ...edge, data: { ...edge.data, shape } }
        : edge);
    }),
    /** Caps how often a loop-back line may be taken; no number means no cap. */
    setMaxLoops: (id: string, maxLoops: number | undefined) => setEdges((current) => current.map((edge) => edge.id !== id ? edge : {
      // rebuilt from the document form so the label follows the cap
      ...fromDag({ version: 2, nodes: [], edges: [{ ...toDag([], [edge]).edges[0], maxLoops }] }).edges[0],
      selected: edge.selected,
    })),
    /** Cuts one connection, or every selected one when that line is part of the selection. */
    disconnect: (id: string) => {
      const withSelection = edges.find((edge) => edge.id === id)?.selected;
      void flow.deleteElements({ edges: edges.filter((edge) => edge.id === id || (withSelection && edge.selected)) });
    },
    canStack: nodes.filter((node) => node.selected && node.type !== "block").length > 1,
    /** Rearranges the selected nodes into vertical stacks, in place. */
    stackSelected: () => {
      const stacked = stackVertically(view, new Set(nodes.filter((node) => node.selected).map((node) => node.id)));
      if (typeof stacked === "string") return setError(stacked);
      show(stacked, stack, false);
    },
    /** Selects every node that can be selected, or clears the selection of nodes and lines. */
    selectAll: (on: boolean) => {
      setNodes((current) => current.map((node) => ({ ...node, selected: on && node.selectable !== false })));
      setEdges((current) => current.map((edge) => ({ ...edge, selected: false })));
    },
    canUndo: !locked && (steps.undo > 0 || (history.current.present !== null && history.current.present.key !== graphSnapshot)),
    canRedo: !locked && steps.redo > 0,
    undo: () => travel(true),
    redo: () => travel(false),
    canDistribute: nodes.filter((node) => node.selected).length > 2,
    distribute: (axis: "x" | "y") => setNodes((current) => distributeNodes(current, axis)),
    align: (alignment: Alignment) => setNodes((current) => alignNodes(current, alignment)), path, dirty, pending, error,
    selected: nodes.find((node) => node.selected),
    prompts,
    canAddNode: !locked && nodes.length < maxNodes,
    clearError: () => setError(null),
    notice,
    clearNotice: () => setNotice(null),
    updateSelected,
    // one edge per node pair: a condition's 참 and 거짓 cannot both point at the same target
    // only a condition branch may close a cycle; it then becomes a loop (back) edge
    isValidConnection: ({ source, target, sourceHandle }: Connection | DagEdge) =>
      !runLock.current && source !== target &&
      !edges.some((edge) => edge.source === source && edge.target === target) &&
      (!!connectionPort(sourceHandle).branch || !createsCycle(forward, source, target)),
    connect: ({ source, target, sourceHandle, targetHandle }: Connection) => !runLock.current && setEdges((current) => addEdge(fromDag({
      version: 2,
      nodes: [],
      // a new line takes the shape the others share
      edges: [{ source, target, branch: connectionPort(sourceHandle).branch, sourceSide: connectionPort(sourceHandle).side, targetSide: connectionPort(targetHandle).side, back: createsCycle(forward, source, target) || undefined, shape: commonShape }],
    }).edges[0], current)),
    addNode: (kind?: "condition" | "context" | "note" | "text" | "loop") => {
      if (runLock.current || nodes.length >= maxNodes) return;
      const offset = (nodes.length % 8) * 24; // keeps consecutive new nodes from stacking exactly
      const position = flow.screenToFlowPosition({ x: window.innerWidth / 2 - 200 + offset, y: window.innerHeight / 2 + offset });
      setSerial(serial + 1);
      setNodes((current) => [
        ...current.map((node) => ({ ...node, selected: false })),
        { ...fromDag({ version: 2, nodes: [{
          id: `T-${serial + 1}`, prompt: "", ...position,
          // a loop is a sub DAG that repeats: it starts empty, to be filled by opening it
          ...(kind === "loop"
            ? { kind: "subdag", title: "반복", each: "항목", dag: { version: 2, nodes: [], edges: [] } }
            : { kind, title: kind === "condition" ? "조건?" : kind === "context" ? "컨텍스트" : kind === "note" ? "노트" : kind === "text" ? "텍스트" : "새 작업" }),
        }], edges: [] }).nodes[0], selected: true },
      ]);
    },
    removeSelected: () => !runLock.current && void flow.deleteElements({
      nodes: nodes.filter((node) => node.selected),
      edges: edges.filter((edge) => edge.selected),
    }),
    templateNames: Object.keys(templates),
    createFrom: (template: string) => void runFileAction(async () => {
      if (templates[template] && await canReplace()) await replace(templates[template], null);
    }),
    open: () => void runFileAction(async () => {
      if (!await canReplace()) return;
      const opened = await openDocument();
      if (opened && !runLock.current) await replace(opened.document, opened.path);
    }),
    save: () => {
      void runFileAction(async () => {
        await syncNow();
        const sourceId = dag.documentId;
        const forkId = crypto.randomUUID();
        incomingEdits.current.beginSwitch(forkId);
        try {
          const result = await saveDocument(sourceId, forkId);
          if (!result || activeId.current !== sourceId) return;
          const committed = rootDocument(result.document);
          const disk = result.savedDocument ? rootDocument(result.savedDocument) : committed;
          const fork = committed.documentId !== sourceId;
          // Apply edits received while the picker was open, retaining any unflushed
          // local input. The old UUID is still the merge base until the fork commits.
          if (seenRevision.current < result.revision) {
            applyIncoming({ ...committed, documentId: sourceId }, result.revision);
          }
          if (fork) {
            carryAgentDraft.current = agentInput.current.unsentText;
            const ws = latest.current.workspace;
            const binding = { title: latest.current.title, documentId: committed.documentId, workspace: ws && { ...ws, sessionId: undefined } };
            activeId.current = committed.documentId;
            base.current = committed;
            latest.current = { ...latest.current, ...binding };
            setBinding(binding);
          }
          setPath(result.path);
          setSaved(JSON.stringify(disk));
        } finally {
          const retained = incomingEdits.current.finishSwitch(activeId.current, seenRevision.current);
          if (retained) applyIncoming(retained.document, retained.revision);
        }
      });
    },
  };
}
