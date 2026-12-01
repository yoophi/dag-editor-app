import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { addEdge, useEdgesState, useNodesState, useReactFlow, type Connection, type EdgeChange, type NodeChange } from "@xyflow/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  alignNodes, boxOf, distributeNodes, snapToGuides, type Alignment, type Guides,
  emptyRun, visibleRun, getRunState, onRunState, setRunMode,
  boundary, changedNodes, collapse, composePrompt, createsCycle, defaultBlockColor, expand, holds, isGhost, lastSerial, renameNode, stackVertically, fromDag, listTemplates, liveDocument, maxNodes, onAgentDocument, openDocument, saveDocument, syncDocument,
  starter, starterName, toDag, type Branch, type Dag, type DagEdge, type DagNode, type EdgeShape, type Kind, type Status,
} from "../../../entities/dag";

const initial = fromDag(starter);
const blank: Dag = { version: 2, nodes: [], edges: [] };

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
  const dag = useMemo(() => ({
    ...stack.reduceRight<Dag>((inner, frame) => ({
      ...frame.parent,
      nodes: frame.parent.nodes.map((node) => node.id === frame.id ? { ...node, dag: inner } : node),
    }), view),
    serial: serial || undefined,
  }), [view, stack, serial]);
  const snapshot = useMemo(() => JSON.stringify(dag), [dag]);
  // moving things around does not change the prompt, so it is only recomposed when the structure or wording does
  const structure = useMemo(() => JSON.stringify(dag, (key, value) =>
    key === "x" || key === "y" || key === "bend" || key === "width" || key === "height" ? undefined : value), [dag]);
  const prompts = useMemo(() => ({
    markdown: composePrompt(dag, "markdown"), xml: composePrompt(dag, "xml"), checklist: composePrompt(dag, "checklist"),
  }), [structure]);
  const [saved, setSaved] = useState(snapshot);
  const [documentKey, setDocumentKey] = useState(0);
  const [guides, setGuides] = useState<Guides>({});
  const [linked, setLinked] = useState(false);
  const [revision, setRevision] = useState(0);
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
  const latest = useRef(dag);
  latest.current = dag;
  const dirty = snapshot !== saved;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested((event) => {
      if (busy.current || (dirtyRef.current && !window.confirm("저장하지 않은 변경 사항을 버리고 닫을까요?"))) {
        event.preventDefault();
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

  // coding agents work on the same DAG over MCP: their replacement lands here, every edit here is reported back
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let latestRevision = -1;
    const stop = onAgentDocument(({ document, revision }) => {
      if (disposed || revision <= latestRevision) return;
      latestRevision = revision;
      const next = fromDag(document);
      const changed = changedNodes(latest.current, toDag(next.nodes, next.edges));
      if (runLock.current) {
        // Keep the user's viewport, selection and nested location while a running step changes status.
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
      setRevision(revision);
      setNotice(`에이전트가 캔버스를 바꿨습니다 (노드 ${changed}개 변경).`);
    });
    // Subscribe first so an agent can write as soon as open_window returns.
    void stop.then(() => liveDocument()).then((saved) => {
      if (disposed) return;
      if (saved) {
        setPath(saved.path);
        if (saved.revision > latestRevision) {
          latestRevision = saved.revision;
          show(saved.document, []);
          setRevision(saved.revision);
        }
      }
      setLinked(true);
    }).catch((cause: unknown) => { if (!disposed) setError(String(cause)); });
    return () => {
      disposed = true;
      void stop.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [setNodes, setEdges]);

  useEffect(() => {
    if (!isTauri() || !linked) return;
    // a DAG that is invalid for a moment (say, a title being retyped) is not reported; agents keep the last valid one
    const timer = setTimeout(() => void syncDocument(dag, prompts, path, revision).catch(() => {}), 200);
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
    const moment = { view, stack, key: snapshot };
    if (record.restoring || !record.present || record.present.key === snapshot) {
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
  }, [snapshot]);

  /** Steps the document back (`undo`) or forward again. */
  function travel(undo: boolean) {
    if (runLock.current) return;
    const record = history.current;
    const [from, to] = undo ? [record.past, record.future] : [record.future, record.past];
    const now = { view, stack, key: snapshot };
    // changes still settling are a state of their own: undoing them returns to `present` without popping
    const unsettled = record.present !== null && record.present.key !== snapshot;
    const target = undo && unsettled ? record.present : from.pop();
    if (!target) return;
    to.push(undo && unsettled ? now : record.present ?? now);
    record.present = target;
    record.restoring = true;
    setSteps({ undo: record.past.length, redo: record.future.length });
    show(target.view, target.stack, false);
  }

  function replace(document: Dag, filePath: string | null) {
    // another document starts a history of its own
    history.current = { past: [], future: [], present: null, restoring: false };
    setSteps({ undo: 0, redo: 0 });
    const next = fromDag(document);
    setSaved(JSON.stringify(toDag(next.nodes, next.edges)));
    show(document, []);
    setPath(filePath);
    setError(null);
  }

  function canReplace() {
    return !runLock.current && !busy.current && (!dirty || window.confirm("저장하지 않은 변경 사항을 버릴까요?"));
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
    nodes, edges, documentKey, guides, locked, switchingRun,
    run: visibleRun(run, stack.length > 0),
    toggleRun: async () => {
      if (switchingRun || busy.current || (isTauri() && !linked)) return;
      const before = runEvents.current;
      runLock.current = true;
      setSwitchingRun(true);
      try {
        if (isTauri() && !run.active) await syncDocument(dag, prompts, path, revision);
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
        .filter((edge) => (edge.source !== id && edge.target !== id) || kind !== "note")
        .map((edge) => edge.source !== id ? edge : fromDag({
          version: 2,
          nodes: [],
          edges: [{ ...toDag([], [edge]).edges[0], branch: kind === "condition" ? (edge.sourceHandle as Branch | null) ?? "then" : undefined }],
        }).edges[0]));
    },
    /** Sets how far a step is; no status means still to do. With the node in a selection, the whole selection follows. */
    setStatus: (id: string, status: Status | undefined) => setNodes((current) => {
      const withSelection = current.find((node) => node.id === id)?.selected;
      return current.map((node) => (node.id === id || (withSelection && node.selected)) && node.type !== "block" && node.type !== "context" && node.type !== "note" && !isGhost(node.id)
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
    canUndo: !locked && (steps.undo > 0 || (history.current.present !== null && history.current.present.key !== snapshot)),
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
      (!!sourceHandle || !createsCycle(forward, source, target)),
    connect: ({ source, target, sourceHandle }: Connection) => !runLock.current && setEdges((current) => addEdge(fromDag({
      version: 2,
      nodes: [],
      // a new line takes the shape the others share
      edges: [{ source, target, branch: (sourceHandle as Branch | null) ?? undefined, back: createsCycle(forward, source, target) || undefined, shape: commonShape }],
    }).edges[0], current)),
    addNode: (kind?: "condition" | "context" | "note" | "loop") => {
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
            : { kind, title: kind === "condition" ? "조건?" : kind === "context" ? "컨텍스트" : kind === "note" ? "노트" : "새 작업" }),
        }], edges: [] }).nodes[0], selected: true },
      ]);
    },
    removeSelected: () => !runLock.current && void flow.deleteElements({
      nodes: nodes.filter((node) => node.selected),
      edges: edges.filter((edge) => edge.selected),
    }),
    templateNames: Object.keys(templates),
    createFrom: (template: string) => { if (templates[template] && canReplace()) replace(templates[template], null); },
    open: () => {
      if (canReplace()) void runFileAction(async () => {
        const opened = await openDocument();
        if (opened && !runLock.current) replace(opened.document, opened.path);
      });
    },
    save: () => {
      void runFileAction(async () => {
        const savedPath = await saveDocument(dag, path);
        if (savedPath !== null) {
          setPath(savedPath);
          setSaved(snapshot);
        }
      });
    },
  };
}
