import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { addEdge, useEdgesState, useNodesState, useReactFlow, type Connection, type NodeChange } from "@xyflow/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  alignNodes, boxOf, distributeNodes, snapToGuides, type Alignment, type Guides,
  collapse, composePrompt, createsCycle, defaultBlockColor, expand, fromDag, liveDocument, maxNodes, onAgentDocument, openDocument, saveDocument, syncDocument,
  templates, toDag, type Branch, type Dag, type DagEdge, type DagNode, type EdgeShape,
} from "../../../entities/dag";

const initial = fromDag(templates["기능 구현 (병렬 합류)"]);

export function useEditor() {
  const flow = useReactFlow<DagNode, DagEdge>();
  const [nodes, setNodes, onNodesChange] = useNodesState(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initial.edges);
  const dag = useMemo(() => toDag(nodes, edges), [nodes, edges]);
  const snapshot = useMemo(() => JSON.stringify(dag), [dag]);
  const prompt = useMemo(() => composePrompt(dag), [dag]);
  const [saved, setSaved] = useState(snapshot);
  const [documentKey, setDocumentKey] = useState(0);
  const [guides, setGuides] = useState<Guides>({});
  const [linked, setLinked] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const dropPosition = useRef<{ x: number; y: number } | null>(null);
  const forward = edges.filter((edge) => !edge.animated);
  const commonShape = edges.every((edge) => edge.data?.shape === edges[0].data?.shape) ? edges[0]?.data?.shape : undefined;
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
    function apply(document: Dag) {
      const next = fromDag(document);
      setNodes(next.nodes);
      setEdges(next.edges);
      setDocumentKey((key) => key + 1);
    }
    const stop = onAgentDocument(apply);
    // pick up a DAG an agent set before this window was listening, and only then start reporting ours
    void liveDocument()
      .then((document) => { if (document.nodes.length > 0) apply(document); })
      .finally(() => setLinked(true));
    return () => void stop.then((unlisten) => unlisten());
  }, [setNodes, setEdges]);

  useEffect(() => {
    if (!isTauri() || !linked) return;
    // a DAG that is invalid for a moment (say, a title being retyped) is not reported; agents keep the last valid one
    const timer = setTimeout(() => void syncDocument(dag, prompt).catch(() => {}), 200);
    return () => clearTimeout(timer);
  }, [snapshot, linked]);

  function replace(document: Dag, filePath: string | null) {
    const next = fromDag(document);
    setNodes(next.nodes);
    setEdges(next.edges);
    setSaved(JSON.stringify(toDag(next.nodes, next.edges)));
    setDocumentKey((key) => key + 1);
    setPath(filePath);
    setError(null);
  }

  function canReplace() {
    return !busy.current && (!dirty || window.confirm("저장하지 않은 변경 사항을 버릴까요?"));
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
    setNodes((current) => current.map((node) => node.selected ? { ...node, data: { ...node.data, ...data } } : node));
  }

  return {
    nodes, edges, onEdgesChange, documentKey, guides,
    // while one node is dragged, pull it onto nearby alignment lines and show them
    onNodesChange: (changes: NodeChange<DagNode>[]) => {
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
      onNodesChange(changes);
    },
    /** Folds the selected nodes into one sub DAG node. */
    foldSelected: () => {
      const ids = new Set(nodes.filter((node) => node.selected && node.type !== "block").map((node) => node.id));
      const folded = collapse(dag, ids, crypto.randomUUID());
      if (!folded) return setError("선택한 노드 사이에 선택하지 않은 노드가 끼어 있어 묶을 수 없습니다. 그 노드도 함께 선택하세요.");
      const next = fromDag(folded);
      setNodes(next.nodes);
      setEdges(next.edges);
    },
    /** Puts the selected sub DAG's nodes back on the canvas so they can be edited. */
    unfoldSelected: () => {
      const id = nodes.find((node) => node.selected && node.type === "subdag")?.id;
      if (!id) return;
      const next = fromDag(expand(dag, id));
      setNodes(next.nodes);
      setEdges(next.edges);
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
        version: 1, nodes: [], edges: [],
        blocks: [{ id: crypto.randomUUID(), title: "그룹", color: defaultBlockColor, x, y, width, height }],
      }).nodes[0];
      // first in the list so it is drawn underneath everything else
      setNodes((current) => [block, ...current]);
    },
    /** Turns the selected node into a task or a condition, fixing the lines that leave it to suit. */
    setKind: (kind: "task" | "condition") => {
      const id = nodes.find((node) => node.selected)?.id;
      setNodes((current) => current.map((node) => node.id === id
        ? { ...node, type: kind === "condition" ? "condition" : undefined }
        : node));
      setEdges((current) => current
        // only a condition can loop back, so a task drops those lines; a new condition sends its lines out of 참
        .filter((edge) => edge.source !== id || kind === "condition" || !edge.animated)
        .map((edge) => edge.source !== id ? edge : fromDag({
          version: 1,
          nodes: [],
          edges: [{ ...toDag([], [edge]).edges[0], branch: kind === "condition" ? (edge.sourceHandle as Branch | null) ?? "yes" : undefined }],
        }).edges[0]));
    },
    /** Reshapes one line, or the whole selection when that line is part of it. */
    setEdgeShape: (id: string, shape: EdgeShape | undefined) => setEdges((current) => {
      const withSelection = current.find((edge) => edge.id === id)?.selected;
      return current.map((edge) => edge.id === id || (withSelection && edge.selected)
        ? { ...edge, data: { ...edge.data, shape } }
        : edge);
    }),
    /** Cuts one connection, or every selected one when that line is part of the selection. */
    disconnect: (id: string) => {
      const withSelection = edges.find((edge) => edge.id === id)?.selected;
      void flow.deleteElements({ edges: edges.filter((edge) => edge.id === id || (withSelection && edge.selected)) });
    },
    canDistribute: nodes.filter((node) => node.selected).length > 2,
    distribute: (axis: "x" | "y") => setNodes((current) => distributeNodes(current, axis)),
    align: (alignment: Alignment) => setNodes((current) => alignNodes(current, alignment)), path, dirty, pending, error,
    selected: nodes.find((node) => node.selected),
    prompt,
    canAddNode: nodes.length < maxNodes,
    clearError: () => setError(null),
    updateSelected,
    // one edge per node pair: a condition's 참 and 거짓 cannot both point at the same target
    // only a condition branch may close a cycle; it then becomes a loop (back) edge
    isValidConnection: ({ source, target, sourceHandle }: Connection | DagEdge) =>
      source !== target &&
      !edges.some((edge) => edge.source === source && edge.target === target) &&
      (!!sourceHandle || !createsCycle(forward, source, target)),
    connect: ({ source, target, sourceHandle }: Connection) => setEdges((current) => addEdge(fromDag({
      version: 1,
      nodes: [],
      // a new line takes the shape the others share
      edges: [{ source, target, branch: (sourceHandle as Branch | null) ?? undefined, back: createsCycle(forward, source, target) || undefined, shape: commonShape }],
    }).edges[0], current)),
    addNode: (kind?: "condition") => {
      if (nodes.length >= maxNodes) return;
      const offset = (nodes.length % 8) * 24; // keeps consecutive new nodes from stacking exactly
      const position = flow.screenToFlowPosition({ x: window.innerWidth / 2 - 200 + offset, y: window.innerHeight / 2 + offset });
      setNodes((current) => [
        ...current.map((node) => ({ ...node, selected: false })),
        { ...fromDag({ version: 1, nodes: [{ id: crypto.randomUUID(), kind, title: kind ? "조건?" : "새 작업", prompt: "", ...position }], edges: [] }).nodes[0], selected: true },
      ]);
    },
    removeSelected: () => void flow.deleteElements({
      nodes: nodes.filter((node) => node.selected),
      edges: edges.filter((edge) => edge.selected),
    }),
    createFrom: (template: string) => { if (canReplace()) replace(templates[template], null); },
    open: () => {
      if (canReplace()) void runFileAction(async () => {
        const opened = await openDocument();
        if (opened) replace(opened.document, opened.path);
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
