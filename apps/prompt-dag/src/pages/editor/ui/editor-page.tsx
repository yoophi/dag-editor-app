import { Button } from "@yoophi/ui/components/button";
import { Input } from "@yoophi/ui/components/input";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@yoophi/ui/components/resizable";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Background, Controls, MarkerType, Panel, ReactFlow, SelectionMode, ViewportPortal, useReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical,
  AlignHorizontalSpaceAround, AlignVerticalSpaceAround,
} from "lucide-react";
import { ArrowLeft, Circle, CircleCheck, CirclePlay, Copy, CornerDownRight, Eye, EyeOff, FolderOpen, Fullscreen, ListTree, Lock, MessageSquareText, Type, Repeat, LockOpen, GitFork, Minus, Package, PackageOpen, Redo2, Spline, Square, SquareDashed, StickyNote, Undo2, Unlink, Plus, Save, Trash2, Workflow, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { showsProgress, CanvasRun, reportFor, branchLabels, BendEdge, BlockNode, ConditionNode, ContextNode, NoteNode, TextNode, nudge, textStyles, type TextStyle, HoveredNode, onZoomMode, type ZoomMode, hoverRelations, SubdagNode, TaskNode, SubdagsExpanded, promptFormats, type PromptFormat, type Status, maxPromptLength, maxTitleLength } from "../../../entities/dag";
import { useEditor } from "../../../features/edit-dag";
import { AgentPanel } from "./agent-panel";
import "./editor-page.css";

const edgeOptions = { markerEnd: { type: MarkerType.ArrowClosed } };
const deleteKeys = ["Backspace", "Delete"];
// dragging on empty canvas draws a selection box, so panning moves to the middle button, scrolling, or Space + drag
const panButtons = [1];
// leaves room for the toolbar that floats over the top of the canvas
const fitOptions = { padding: 0.25 };
const nodeTypes = { task: TaskNode, condition: ConditionNode, block: BlockNode, subdag: SubdagNode, context: ContextNode, note: NoteNode, text: TextNode };
const edgeTypes = { bend: BendEdge };
const alignButtons = [
  ["left", "왼쪽 맞춤", AlignStartVertical],
  ["center", "가로 가운데 맞춤", AlignCenterVertical],
  ["right", "오른쪽 맞춤", AlignEndVertical],
  ["top", "위쪽 맞춤", AlignStartHorizontal],
  ["middle", "세로 가운데 맞춤", AlignCenterHorizontal],
  ["bottom", "아래쪽 맞춤", AlignEndHorizontal],
] as const;
const nodeKinds = [
  ["task", "작업", Square],
  ["condition", "조건", GitFork],
  ["context", "컨텍스트 (가이드 텍스트)", StickyNote],
  ["note", "노트 (화면 메모, 프롬프트 제외)", MessageSquareText],
  ["text", "텍스트 (제목·본문·주의사항, 프롬프트 제외)", Type],
] as const;
const nodeStates = [
  [undefined, "할 일", Circle],
  ["doing", "진행 중", CirclePlay],
  ["done", "완료", CircleCheck],
] as const;
const edgeShapes = [
  [undefined, "곡선", Spline],
  ["straight", "직선", Minus],
  ["step", "직각", CornerDownRight],
] as const;

export function EditorPage() {
  const editor = useEditor();
  const canvas = useRef<HTMLElement>(null);
  const { fitBounds, screenToFlowPosition } = useReactFlow();
  // the title being typed; it reaches the document on Enter or blur, so a half-typed title is never synced
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  // the window is named after its document, with the window id agents address it by
  const documentTitle = editor.dag.title;
  useEffect(() => {
    if (!isTauri()) return;
    const current = getCurrentWindow();
    void current.setTitle(`${documentTitle ?? "PromptDAG"} · ${current.label}`);
  }, [documentTitle]);
  const fitFrame = useRef(0);
  const fitDrawn = useCallback(() => {
    cancelAnimationFrame(fitFrame.current);
    // Allow pending node measurements and edge paths to settle after the agent's layout edit.
    fitFrame.current = requestAnimationFrame(() => { fitFrame.current = requestAnimationFrame(() => {
      const drawn = canvas.current?.querySelectorAll(".react-flow__node, .react-flow__edge-path");
      if (!drawn?.length) return;
      const boxes = Array.from(drawn).filter((el) => getComputedStyle(el).visibility !== "hidden").map((el) => el.getBoundingClientRect());
      if (!boxes.length) return;
      const start = screenToFlowPosition({ x: Math.min(...boxes.map(b => b.left)), y: Math.min(...boxes.map(b => b.top)) });
      const end = screenToFlowPosition({ x: Math.max(...boxes.map(b => b.right)), y: Math.max(...boxes.map(b => b.bottom)) });
      void fitBounds({ ...start, width: Math.max(1, end.x - start.x), height: Math.max(1, end.y - start.y) }, { padding: 0.08 });
    }); });
  }, [fitBounds, screenToFlowPosition]);
  // fit_view keeps every node in view while the canvas is resized; panning or zooming by hand frees the view again
  const [zoomMode, setZoomMode] = useState<ZoomMode>("free");
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    const stops: (() => void)[] = [];
    const keep = (stop: () => void) => { if (disposed) stop(); else stops.push(stop); };
    void getCurrentWebviewWindow().listen("fit-view", fitDrawn).then(keep);
    void onZoomMode(setZoomMode).then(keep);
    return () => { disposed = true; cancelAnimationFrame(fitFrame.current); stops.forEach((stop) => stop()); };
  }, [fitDrawn]);
  useEffect(() => {
    if (zoomMode !== "fit_view" || !canvas.current) return;
    // a ResizeObserver also reports once on observe, so switching the mode on fits straight away
    const observer = new ResizeObserver(fitDrawn);
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, [zoomMode, fitDrawn]);
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<"inspector" | "prompt" | "agent">("inspector");
  const [format, setFormat] = useState<PromptFormat>("markdown");
  // picking something on the canvas brings its inspector forward
  const selectedId = editor.selected?.id;
  useEffect(() => { if (selectedId) setTab("inspector"); }, [selectedId]);
  const [subdagsExpanded, setSubdagsExpanded] = useState(false);
  // the node under the pointer, with the nodes one line away: they and the lines between are drawn bolder
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const hovered = useMemo(() => hoveredId === null ? null : hoverRelations(hoveredId, editor.edges), [hoveredId, editor.edges]);
  // how finished steps are drawn: a view setting like the one above, never saved
  const [doneView, setDoneView] = useState<"show" | "dim" | "hide">("show");
  // the right-click menu of a line (its shape, cutting it) or of a node (its type)
  const [menu, setMenu] = useState<{ edge?: string; node?: string; x: number; y: number } | null>(null);
  const menuEdge = editor.edges.find((edge) => edge.id === menu?.edge);
  const menuShape = menuEdge?.data?.shape;
  const menuNode = editor.nodes.find((node) => node.id === menu?.node);
  const menuKind = menuNode?.type ?? "task";
  const failure = selectedId && reportFor(editor.run.failures, selectedId);
  const branch = selectedId ? reportFor(editor.run.branches, selectedId) : undefined;
  useEffect(() => { setMenu(null); }, [editor.locked]);
  const fileName = editor.path?.split(/[/\\]/).pop();

  function onKeyboard(event: KeyboardEvent) {
    if (event.isComposing || editor.pending) return;
    if (event.key === "Escape") {
      setMenu(null);
      editor.selectAll(false);
    }
    if (!(event.metaKey || event.ctrlKey)) return;
    // in a text field Cmd+A keeps meaning "select the text"
    const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea, select") !== null;
    switch (event.key.toLowerCase()) {
      case "a": if (!typing) { event.preventDefault(); editor.selectAll(true); } break;
      // in a text field Cmd+Z keeps undoing the typing
      case "z": if (!typing) { event.preventDefault(); if (event.shiftKey) editor.redo(); else editor.undo(); } break;
      case "y": if (!typing) { event.preventDefault(); editor.redo(); } break;
      case "o": event.preventDefault(); editor.open(); break;
      case "s": event.preventDefault(); editor.save(); break;
    }
  }

  useEffect(() => {
    window.addEventListener("keydown", onKeyboard);
    return () => window.removeEventListener("keydown", onKeyboard);
  });

  // arrow keys move the selected nodes: 1px, or with Shift to the next multiple of 10
  function onArrow(event: KeyboardEvent) {
    if (event.isComposing || editor.locked || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [role=menu]")) return;
    const moving = editor.nodes.filter((node) => node.selected && node.draggable !== false);
    if (moving.length === 0) return;
    const anchor = { x: Math.min(...moving.map((node) => node.position.x)), y: Math.min(...moving.map((node) => node.position.y)) };
    const by = nudge(event.key, event.shiftKey, anchor);
    if (!by) return;
    // caught before React Flow, whose own arrow handling on a focused node would move it a second time
    event.preventDefault();
    event.stopPropagation();
    editor.onNodesChange(moving.map((node) => ({
      type: "position", id: node.id, position: { x: node.position.x + by.x, y: node.position.y + by.y },
    })));
  }

  useEffect(() => {
    window.addEventListener("keydown", onArrow, true);
    return () => window.removeEventListener("keydown", onArrow, true);
  });

  // errors show as a toast that goes away on its own
  useEffect(() => {
    if (!editor.error) return;
    const timer = setTimeout(editor.clearError, 6000);
    return () => clearTimeout(timer);
  }, [editor.error]);

  useEffect(() => {
    if (!editor.notice) return;
    const timer = setTimeout(editor.clearNotice, 10000);
    return () => clearTimeout(timer);
  }, [editor.notice]);

  async function copyPrompt() {
    await navigator.clipboard.writeText(editor.prompts[format]);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <main className="editor">
      <header className="editor-chrome">
        <div className="editor-identity">
          <Workflow size={19} />
          <Input
            className="editor-title"
            aria-label="문서 제목"
            placeholder="제목 없는 문서"
            title="문서 제목. 창 제목에도 보입니다 (Enter로 적용, Esc로 취소)"
            maxLength={maxTitleLength}
            disabled={editor.locked}
            value={titleDraft ?? editor.dag.title ?? ""}
            onChange={(event) => setTitleDraft(event.target.value)}
            onBlur={() => { if (titleDraft !== null) editor.setTitle(titleDraft); setTitleDraft(null); }}
            // Esc only drops the draft: blurring in the same tick would still see it and apply it
            onKeyDown={(event) => {
              if (event.key === "Escape") setTitleDraft(null);
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
          {isTauri() && <strong>{getCurrentWindow().label}</strong>}
          <span role="status">{editor.pending ? "파일 선택 대기 중…" : editor.dirty ? "저장하지 않은 변경 있음" : fileName ?? "새 문서"}</span>
        </div>
        <div className="editor-actions" role="group" aria-label="문서 작업">
          <select
            aria-label="템플릿에서 새로 만들기"
            value=""
            disabled={editor.pending || editor.locked}
            onChange={(event) => editor.createFrom(event.target.value)}
          >
            <option value="" disabled>템플릿에서 새로 만들기</option>
            {editor.templateNames.map((name) => <option key={name}>{name}</option>)}
          </select>
          <Button variant="outline" type="button" disabled={editor.pending || editor.locked} onClick={editor.open}><FolderOpen size={16} /> 열기</Button>
          <Button type="button" disabled={editor.pending} onClick={editor.save}><Save size={16} /> 저장</Button>
          <span className="editor-divider" />
          <Button variant="ghost" size="icon" type="button" disabled={!editor.canUndo} aria-label="실행 취소" title="실행 취소 (Cmd+Z)" onClick={editor.undo}><Undo2 size={16} /></Button>
          <Button variant="ghost" size="icon" type="button" disabled={!editor.canRedo} aria-label="다시 실행" title="다시 실행 (Shift+Cmd+Z)" onClick={editor.redo}><Redo2 size={16} /></Button>
          <span className="editor-divider" />
          <Button variant="outline" type="button" disabled={!editor.canAddNode} onClick={() => editor.addNode()}><Plus size={16} /> 작업 추가</Button>
          <Button variant="outline" type="button" disabled={!editor.canAddNode} onClick={() => editor.addNode("condition")}><GitFork size={16} /> 조건 추가</Button>
          <Button variant="outline" type="button" disabled={!editor.canAddNode} onClick={() => editor.addNode("context")}><StickyNote size={16} /> 컨텍스트 추가</Button>
          <Button variant="outline" type="button" disabled={!editor.canAddNode} onClick={() => editor.addNode("note")}><MessageSquareText size={16} /> 노트 추가</Button>
          <Button variant="outline" type="button" disabled={!editor.canAddNode} onClick={() => editor.addNode("text")} title="제목·본문·주의사항 같은 화면 표시용 텍스트"><Type size={16} /> 텍스트 추가</Button>
          <Button variant="outline" type="button" disabled={!editor.canAddNode} onClick={() => editor.addNode("loop")} title="항목마다 안쪽 작업을 반복하는 묶음"><Repeat size={16} /> 반복 추가</Button>
          <Button variant="outline" type="button" disabled={editor.locked} onClick={editor.removeSelected} title="선택 항목 삭제 (Delete)"><Trash2 size={16} /> 삭제</Button>
        </div>
      </header>
      {editor.error && (
        <div className="editor-error" role="alert">
          <span>{editor.error}</span>
          <Button variant="ghost" size="icon" type="button" aria-label="오류 닫기" onClick={editor.clearError}><X size={16} /></Button>
        </div>
      )}
      {editor.notice && (
        <div className="editor-error editor-notice" role="status">
          <span>{editor.notice}</span>
          <Button variant="outline" type="button" disabled={editor.locked} onClick={() => { editor.undo(); editor.clearNotice(); }}><Undo2 size={15} /> 되돌리기</Button>
          <Button variant="ghost" size="icon" type="button" aria-label="알림 닫기" onClick={editor.clearNotice}><X size={16} /></Button>
        </div>
      )}
      <ResizablePanelGroup className="editor-workspace">
        <ResizablePanel id="canvas" defaultSize="72%" minSize="45%">
        <section ref={canvas} className="editor-canvas" aria-label="DAG 캔버스" data-done-view={doneView}>
          <CanvasRun.Provider value={editor.run}>
          <HoveredNode.Provider value={hovered}>
          <SubdagsExpanded.Provider value={subdagsExpanded}>
          <ReactFlow
            key={editor.documentKey}
            nodes={editor.nodes}
            edges={editor.edges}
            onNodesChange={editor.onNodesChange}
            onEdgesChange={editor.onEdgesChange}
            onConnect={editor.connect}
            isValidConnection={editor.isValidConnection}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            defaultEdgeOptions={edgeOptions}
            deleteKeyCode={editor.locked ? null : deleteKeys}
            nodesDraggable={!editor.locked}
            nodesConnectable={!editor.locked}
            edgesReconnectable={!editor.locked}
            selectionOnDrag
            selectionMode={SelectionMode.Partial}
            panOnDrag={panButtons}
            panOnScroll
            fitViewOptions={fitOptions}
            onNodeMouseEnter={(_, node) => { if (node.type !== "block") setHoveredId(node.id); }}
            onNodeMouseLeave={() => setHoveredId(null)}
            onNodeDoubleClick={(_, node) => { if (node.type === "subdag") editor.enter(node.id); }}
            onEdgeContextMenu={(event, edge) => {
              event.preventDefault();
              if (editor.locked || edge.className === "ghost-edge") return;
              setMenu({ edge: edge.id, x: event.clientX, y: event.clientY });
            }}
            onNodeContextMenu={(event, node) => {
              event.preventDefault();
              if (editor.locked && !showsProgress(node.type)) return;
              // blocks, sub DAGs and ghosts have no type to switch
              if (node.type === "task" || node.type === "condition" || node.type === "context" || node.type === "note" || node.type === "text" || node.type === "subdag") {
                setMenu({ node: node.id, x: event.clientX, y: event.clientY });
              }
            }}
            minZoom={0.01}
            onMoveStart={(event) => { if (event) setZoomMode("free"); }}
            fitView
          >
            <Background />
            {editor.editing !== null && (
              <Panel position="top-center" className="editor-inside">
                <Button variant="outline" type="button" onClick={editor.back}><ArrowLeft size={16} /> 돌아가기</Button>
                <span role="status">서브 DAG{editor.locked ? "" : " 편집"}: {editor.editing}</span>
              </Panel>
            )}
            <Panel position="top-left" className="editor-align" role="group" aria-label="선택한 노드 정렬">
              {!editor.locked && <>
                {alignButtons.map(([alignment, label, Icon]) => (
                  <Button variant="outline" key={alignment} type="button" disabled={!editor.selected} aria-label={label} title={label} onClick={() => editor.align(alignment)}>
                    <Icon size={16} />
                  </Button>
                ))}
                <span className="editor-divider" />
                <Button variant="outline" type="button" disabled={!editor.canDistribute} aria-label="가로 간격 균등" title="가로 간격 균등 (3개 이상 선택)" onClick={() => editor.distribute("x")}>
                  <AlignHorizontalSpaceAround size={16} />
                </Button>
                <Button variant="outline" type="button" disabled={!editor.canDistribute} aria-label="세로 간격 균등" title="세로 간격 균등 (3개 이상 선택)" onClick={() => editor.distribute("y")}>
                  <AlignVerticalSpaceAround size={16} />
                </Button>
                <Button variant="outline" type="button" className="editor-align-wide" disabled={!editor.canStack} title="선택한 노드를 세로 스택으로 정리합니다. 이어지는 작업은 아래로 쌓고, 갈라지는 작업은 오른쪽에 둡니다 (2개 이상 선택)" onClick={editor.stackSelected}>
                  <ListTree size={16} /> 스택으로 정리
                </Button>
                <span className="editor-divider" />
                <Button variant="outline" type="button" className="editor-align-wide" disabled={!editor.canAddBlock} title="선택한 노드 뒤에 배경 블록 만들기" onClick={editor.addBlock}>
                  <SquareDashed size={16} /> 배경 만들기
                </Button>
                <Button variant="outline" type="button" className="editor-align-wide" disabled={!editor.canAddBlock} title="선택한 노드를 서브 DAG 하나로 묶기" onClick={editor.foldSelected}>
                  <Package size={16} /> 서브 DAG로 묶기
                </Button>
              </>}
              <Button variant="outline"
                type="button"
                className="editor-align-wide"
                aria-pressed={subdagsExpanded}
                title="모든 서브 DAG를 안의 작업까지 그려 보이거나, 요약 한 줄로 줄입니다"
                onClick={() => setSubdagsExpanded(!subdagsExpanded)}
              >
                {subdagsExpanded ? <><EyeOff size={16} /> 서브 DAG 간략히</> : <><Eye size={16} /> 서브 DAG 펼쳐 보기</>}
              </Button>
              <Button variant="outline"
                type="button"
                className="editor-align-wide"
                aria-pressed={zoomMode === "fit_view"}
                title="켜 두면 창 크기가 바뀌어도 모든 노드가 보이게 맞춥니다. 직접 확대하거나 옮기면 꺼집니다"
                onClick={() => setZoomMode(zoomMode === "fit_view" ? "free" : "fit_view")}
              >
                <Fullscreen size={16} /> 화면 맞춤 유지
              </Button>
              <select
                aria-label="완료한 작업 보기"
                title="완료로 표시한 작업과 거기 연결된 선을 어떻게 보일지 고릅니다. 문서와 프롬프트는 바뀌지 않습니다"
                value={doneView}
                onChange={(event) => setDoneView(event.target.value as typeof doneView)}
              >
                <option value="show">완료 작업: 보이기</option>
                <option value="dim">완료 작업: 반투명</option>
                <option value="hide">완료 작업: 숨기기</option>
              </select>
            </Panel>
            <ViewportPortal>
              {editor.guides.x !== undefined && <div className="editor-guide" data-axis="x" style={{ left: editor.guides.x }} />}
              {editor.guides.y !== undefined && <div className="editor-guide" data-axis="y" style={{ top: editor.guides.y }} />}
            </ViewportPortal>
            <Panel position="bottom-right">
              <Button variant="outline" type="button" className="run-toggle" aria-pressed={editor.run.active}
                disabled={!editor.canToggleRun} onClick={() => void editor.toggleRun()}
                title={editor.run.active ? "실행 보기를 끝내고 편집합니다" : "구조를 잠그고 실행 결과를 봅니다"}>
                {editor.run.active ? <Lock size={15} /> : <CirclePlay size={15} />} 실행 보기
              </Button>
            </Panel>
            <Controls showInteractive={!editor.locked} />
          </ReactFlow>
          </SubdagsExpanded.Provider>
          </HoveredNode.Provider>
          </CanvasRun.Provider>
          {menu && (!editor.locked || (menuNode && showsProgress(menuNode.type))) && (
            <div
              className="editor-menu"
              role="menu"
              aria-label={menu.edge ? "연결선 메뉴" : "노드 유형"}
              style={{ left: menu.x, top: menu.y }}
              // WebKit does not focus a clicked button, which would blur the menu shut before the click lands
              onMouseDown={(event) => event.preventDefault()}
              onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null); }}
              onClick={() => setMenu(null)}
              onKeyDown={(event) => {
                const item = document.activeElement;
                if (event.key === "Escape") setMenu(null);
                else if (event.key === "ArrowDown") (item?.nextElementSibling as HTMLElement | null)?.focus();
                else if (event.key === "ArrowUp") (item?.previousElementSibling as HTMLElement | null)?.focus();
              }}
            >
              {!editor.locked && menuNode && menuNode.type !== "subdag" && nodeKinds.map(([kind, label, Icon]) => (
                <button
                  key={kind}
                  type="button"
                  role="menuitemradio"
                  aria-checked={menuKind === kind}
                  autoFocus={menuKind === kind}
                  onClick={() => editor.setKind(kind, menu.node)}
                >
                  <Icon size={15} /> {label}
                </button>
              ))}
              {menuNode && showsProgress(menuNode.type) && (
<div className="editor-menu-states" role="group" aria-label="상태">
                  {nodeStates.map(([status, label, Icon]) => (
                    <button
                      key={label}
                      type="button"
                      role="menuitemradio"
                      aria-checked={menuNode.data.status === status}
                      onClick={() => editor.setStatus(menuNode.id, status)}
                    >
                      <Icon size={15} /> {label}
                    </button>
                  ))}
                </div>
              )}
              {menu.edge && edgeShapes.map(([shape, label, Icon]) => (
                <button
                  key={label}
                  type="button"
                  role="menuitemradio"
                  aria-checked={menuShape === shape}
                  autoFocus={menuShape === shape}
                  onClick={() => editor.setEdgeShape(menu.edge!, shape)}
                >
                  <Icon size={15} /> {label}
                </button>
              ))}
              {menuEdge?.animated && (
                // clicks inside the field must neither close the menu nor be swallowed by its focus guard
                <label className="editor-menu-field" onClick={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()}>
                  최대 반복 횟수
                  <input
                    type="number"
                    min={1}
                    max={100}
                    placeholder="제한 없음"
                    value={menuEdge.data?.maxLoops ?? ""}
                    onChange={(event) => {
                      const count = Math.min(100, Math.floor(Number(event.target.value)));
                      editor.setMaxLoops(menuEdge.id, count >= 1 ? count : undefined);
                    }}
                  />
                </label>
              )}
              {menu.edge && (
                <button type="button" role="menuitem" className="editor-menu-cut" onClick={() => editor.disconnect(menu.edge!)}>
                  <Unlink size={15} /> 연결 끊기
                </button>
              )}
            </div>
          )}
        </section>
        </ResizablePanel>
        <ResizableHandle className="bg-input" aria-label="캔버스와 사이드바 너비 조절" />
        <ResizablePanel id="inspector" defaultSize="28%" minSize="270px" maxSize="50%">
        <aside className="editor-side">
          <div className="editor-tabs" role="tablist" aria-label="사이드바">
            <Button variant="ghost" type="button" role="tab" aria-selected={tab === "inspector"} onClick={() => setTab("inspector")}>인스펙터</Button>
            <Button variant="ghost" type="button" role="tab" aria-selected={tab === "prompt"} onClick={() => setTab("prompt")}>실행 프롬프트</Button>
            <Button variant="ghost" type="button" role="tab" aria-selected={tab === "agent"} onClick={() => setTab("agent")}>에이전트</Button>
          </div>
          <AgentPanel key={`${editor.dag.documentId}:${editor.documentGeneration}`} editor={editor} visible={tab === "agent"} />
          {tab === "inspector" && (
          <section role="tabpanel" aria-label="선택한 작업">
            <h2>{{ block: "선택한 배경", subdag: "선택한 서브 DAG", condition: "선택한 조건", context: "선택한 컨텍스트", note: "선택한 노트", text: "선택한 텍스트" }[editor.selected?.type ?? ""] ?? "선택한 작업"}</h2>
            {failure && <p className="run-failure-reason" role="status"><strong>실패 사유</strong>{failure}</p>}
            {branch && <p role="status">선택한 분기 · {branchLabels[branch.branch]}{branch.iteration != null && ` · ${branch.iteration}회차`}</p>}
            {editor.selected?.type === "block" ? (
              <>
                <label>
                  제목
                  <Input
                    disabled={editor.locked}
                    value={editor.selected.data.label}
                    maxLength={maxTitleLength}
                    onChange={(event) => editor.updateSelected({ label: event.target.value })}
                  />
                </label>
                <label>
                  색
                  <input
                    disabled={editor.locked}
                    type="color"
                    value={editor.selected.data.color}
                    onChange={(event) => editor.updateSelected({ color: event.target.value })}
                  />
                </label>
                <Button variant="outline"
                  type="button"
                  aria-pressed={!!editor.selected.data.locked}
                  title="잠그면 배경을 옮길 때 위의 노드가 함께 움직이고, 노드를 하나씩 선택할 수 없습니다"
                  disabled={editor.locked}
                  onClick={editor.toggleLock}
                >
                  {editor.selected.data.locked ? <><LockOpen size={16} /> 잠금 풀기</> : <><Lock size={16} /> 잠그기</>}
                </Button>
              </>
            ) : editor.selected ? (
              <>
                {editor.selected.type === "subdag" ? (
                  <div className="editor-row">
                    <Button variant="outline" type="button" onClick={() => editor.enter(editor.selected!.id)} title="이 서브 DAG를 별도 화면에서 열기 (더블클릭)"><Package size={16} /> {editor.locked ? "열기" : "편집"}</Button>
                    <Button variant="outline" type="button" disabled={editor.locked} onClick={editor.unfoldSelected} title="묶음을 풀어 안의 노드를 캔버스에 되돌림"><PackageOpen size={16} /> 묶음 풀기</Button>
                  </div>
                ) : null}
                {editor.selected.type === "subdag" ? (
                  <label>
                    반복 대상
                    <Input
                      disabled={editor.locked}
                      value={editor.selected.data.each ?? ""}
                      maxLength={maxTitleLength}
                      placeholder="비우면 한 번만 수행하는 묶음 (예: 열린 이슈)"
                      onChange={(event) => editor.updateSelected({ each: event.target.value || undefined })}
                    />
                  </label>
                ) : (
                  <label>
                    유형
                    <select
                      disabled={editor.locked}
                      value={editor.selected.type ?? "task"}
                      onChange={(event) => editor.setKind(event.target.value as "task" | "condition" | "context" | "note" | "text")}
                    >
                      {nodeKinds.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
                    </select>
                  </label>
                )}
                {editor.selected.type === "text" && (
                  <label>
                    스타일
                    <select
                      disabled={editor.locked}
                      value={editor.selected.data.style ?? "body"}
                      onChange={(event) => editor.updateSelected({ style: event.target.value as TextStyle })}
                    >
                      {Object.entries(textStyles).map(([style, label]) => <option key={style} value={style}>{label}</option>)}
                    </select>
                  </label>
                )}
                {showsProgress(editor.selected.type) && (
                  <label>
                    상태
                    <select
                      value={editor.selected.data.status ?? ""}
                      title="진행 중은 파란 테두리, 완료는 체크로 보인다. 완료한 작업은 프롬프트에서 건너뛸 작업으로 적힌다"
                      onChange={(event) => editor.setStatus(editor.selected!.id, (event.target.value || undefined) as Status | undefined)}
                    >
                      {nodeStates.map(([status, label]) => <option key={label} value={status ?? ""}>{label}</option>)}
                    </select>
                  </label>
                )}
                {editor.selected.type === "condition" && (
                  <label className="editor-check">
                    <input
                      disabled={editor.locked}
                      type="checkbox"
                      checked={!!editor.selected.data.thenDown}
                      onChange={(event) => editor.updateSelected({ thenDown: event.target.checked || undefined })}
                    />
                    세로 흐름: 참을 아래로, 거짓을 옆으로
                  </label>
                )}
                <div className="editor-row">
                  <label>
                    ID
                    <Input
                      disabled={editor.locked}
                      key={editor.selected.id}
                      defaultValue={editor.selected.id}
                      maxLength={128}
                      spellCheck={false}
                      title="이 작업을 가리키는 이름. 프롬프트와 MCP 도구가 이 값으로 작업을 부른다"
                      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                      onBlur={(event) => {
                        // an id that is empty or already taken is not applied: the field goes back to the current one
                        if (!editor.renameSelected(event.target.value)) event.target.value = editor.selected!.id;
                      }}
                    />
                  </label>
                  <Button variant="outline" type="button" onClick={() => void navigator.clipboard.writeText(editor.selected!.id)}><Copy size={14} /> 복사</Button>
                </div>
                <div className="editor-row">
                  <label>
                    배경색
                    <input
                      disabled={editor.locked}
                      type="color"
                      value={editor.selected.data.color ?? "#ffffff"}
                      onChange={(event) => editor.updateSelected({ color: event.target.value })}
                    />
                  </label>
                  <Button variant="outline" type="button" disabled={editor.locked || !editor.selected.data.color} onClick={() => editor.updateSelected({ color: undefined })}>기본색으로</Button>
                </div>
                <label>
                  제목
                  <Input
                    disabled={editor.locked}
                    value={editor.selected.data.label}
                    maxLength={maxTitleLength}
                    onChange={(event) => editor.updateSelected({ label: event.target.value })}
                  />
                </label>
                <label>
                  {{ condition: "판단 기준", subdag: "설명", context: "가이드 텍스트", note: "메모 (프롬프트에 들어가지 않음)", text: "본문 (프롬프트에 들어가지 않음)" }[editor.selected.type ?? ""] ?? "프롬프트"}
                  <textarea
                    readOnly={editor.locked}
                    value={editor.selected.data.prompt}
                    maxLength={maxPromptLength}
                    rows={7}
                    onChange={(event) => editor.updateSelected({ prompt: event.target.value })}
                  />
                </label>
              </>
            ) : <p>{editor.locked ? "실행 정보를 보려면 작업을 선택하세요." : "캔버스에서 작업을 선택하면 제목과 프롬프트를 고칠 수 있습니다."}</p>}
          </section>
          )}
          {tab === "prompt" && (
          <section className="editor-output" role="tabpanel" aria-label="실행 프롬프트">
            <h2>
              실행 프롬프트
              <Button variant="outline" type="button" onClick={() => void copyPrompt()}><Copy size={14} /> {copied ? "복사됨" : "복사"}</Button>
            </h2>
            <label className="editor-check">
              형식
              <select value={format} onChange={(event) => setFormat(event.target.value as PromptFormat)}>
                {Object.entries(promptFormats).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <pre tabIndex={0}>{editor.prompts[format]}</pre>
          </section>
          )}
        </aside>
        </ResizablePanel>
      </ResizablePanelGroup>
    </main>
  );
}
