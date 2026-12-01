import {
  BaseEdge, EdgeLabelRenderer, Position, getBezierPath, getStraightPath, useInternalNode, useReactFlow, type EdgeProps,
} from "@xyflow/react";
import { useContext, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { CanvasRun } from "./run-report";
import { reportFor } from "../model/run-state";
import { showsProgress, type DagEdge, type Side } from "../model/document";
import { outside, pinnedStep, portPoint } from "../model/edge-route";
import { EdgeEndpoint } from "./edge-endpoint";
import { stepRoute } from "../model/layout";
import { useTouching } from "./hovered";
import { isStackedBelow } from "./stacked";
import "./bend-edge.css";

type Point = { x: number; y: number };
/** A draggable spot on the line; `toBend` turns where it was dropped into the edge's stored bend. */
type Grip = Point & { label?: ReactNode; toBend: (to: Point) => Point };

const arrowSteps: Record<string, [number, number]> = {
  ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10],
};

/**
 * An edge the user can reroute: drag a grip, or double-click it to reset.
 * A curve or straight line has one grip in the middle; a right-angle line also has one on every corner.
 */
export function BendEdge(props: EdgeProps<DagEdge>) {
  const { id, data, label, markerEnd } = props;
  const { screenToFlowPosition, updateEdgeData } = useReactFlow();
  const [hovered, setHovered] = useState(false);
  const [preview, setPreview] = useState<{ sourceSide?: Side; targetSide?: Side }>({});
  const run = useContext(CanvasRun);
  const choice = reportFor(run.branches, props.source);
  const taken = choice !== undefined && choice.branch === props.sourceHandleId;
  const touching = useTouching(props.source, props.target);
  const from = useInternalNode(props.source);
  const to = useInternalNode(props.target);
  let ends = { ...props };
  // a task above the next one, which is not off to its right, is joined bottom to top: a sequence reads as one
  // vertical line, and a branch coming back from the next column drops in from above
  // a condition's exit keeps its own corner, but a line leaving its bottom also arrives from above
  if (from && to && (!props.sourceHandleId || props.sourcePosition === Position.Bottom)) {
    const [above, below] = [from.internals.positionAbsolute, to.internals.positionAbsolute];
    const [fromX, toX] = [above.x + (from.measured.width ?? 0) / 2, below.x + (to.measured.width ?? 0) / 2];
    const bottom = above.y + (from.measured.height ?? 0);
    if (isStackedBelow(from, to)) {
      ends = { ...props, targetX: toX, targetY: below.y, targetPosition: Position.Top };
      if (!props.sourceHandleId) ends = { ...ends, sourceX: fromX, sourceY: bottom, sourcePosition: Position.Bottom };
    }
  }
  const sourceBox = from && { ...from.internals.positionAbsolute, width: from.measured.width ?? 0, height: from.measured.height ?? 0 };
  const targetBox = to && { ...to.internals.positionAbsolute, width: to.measured.width ?? 0, height: to.measured.height ?? 0 };
  const sourceSide = preview.sourceSide ?? data?.sourceSide, targetSide = preview.targetSide ?? data?.targetSide;
  if (sourceSide && sourceBox) {
    const point = portPoint(sourceBox, sourceSide);
    ends = { ...ends, sourceX: point.x, sourceY: point.y, sourcePosition: sourceSide as Position };
  }
  if (targetSide && targetBox) {
    const point = portPoint(targetBox, targetSide);
    ends = { ...ends, targetX: point.x, targetY: point.y, targetPosition: targetSide as Position };
  }
  // how many of the two steps this line joins are finished, for the canvas's "finished work" view setting
  const finished = Number(showsProgress(from?.type) && from?.data.status === "done") + Number(showsProgress(to?.type) && to?.data.status === "done");
  const { sourceX, sourceY, targetX, targetY } = ends;
  const stacked = ends.targetPosition === Position.Top;
  const midX = (sourceX + targetX) / 2;
  const midY = (sourceY + targetY) / 2;
  const bend = data?.bend;
  const via = bend && { x: midX + bend.x, y: midY + bend.y };
  let path: string;
  let grips: Grip[];

  if (data?.shape === "step" && (sourceSide || targetSide) && sourceBox && targetBox) {
    const points = pinnedStep({ x: sourceX, y: sourceY }, ends.sourcePosition, { x: targetX, y: targetY },
      ends.targetPosition, [sourceBox, targetBox], via);
    path = points.map((p, i) => `${i ? "L" : "M"} ${p.x},${p.y}`).join(" ");
    const middle = Math.floor(points.length / 2);
    const a = points[middle - 1] ?? points[0], b = points[middle];
    const grip = via ?? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const toBend = (p: Point) => ({ x: p.x - midX, y: p.y - midY });
    grips = [{ ...grip, label, toBend }, ...points.slice(1, -1).map((point) => ({ ...point, toBend }))];
  } else if (data?.shape === "step") {
    const corners = stepRoute(
      { x: sourceX, y: sourceY }, { x: targetX, y: targetY }, props.sourcePosition === Position.Bottom, via, stacked,
    );
    path = `M ${sourceX},${sourceY} ${corners.map((corner) => `L ${corner.x},${corner.y}`).join(" ")} L ${targetX},${targetY}`;
    // the one stored point every corner hangs off: a corner moves it along whichever axes they share
    // (a detour of four corners only has a height to drag: the run that passes underneath)
    const anchor = via ?? (
      corners.length === 3 ? corners[1]
      : corners.length === 4 || stacked ? { x: midX, y: corners[corners.length === 4 ? 1 : 0].y }
      : { x: corners[0].x, y: midY }
    );
    const run = corners.length === 4 ? 1 : 0;
    const moves = (corner: Point) => (to: Point) => ({
      x: (corner.x === anchor.x ? to.x : anchor.x) - midX,
      y: (corner.y === anchor.y ? to.y : anchor.y) - midY,
    });
    grips = [
      // the label rides the segment a drag moves and slides it, as it does on the other shapes
      { x: (corners[run].x + corners[run + 1].x) / 2, y: (corners[run].y + corners[run + 1].y) / 2, label, toBend: moves(corners[run]) },
      ...corners.map((corner) => ({ ...corner, toBend: moves(corner) })),
    ];
  } else {
    let [x, y] = [0, 0];
    [path, x, y] = data?.shape === "straight" ? getStraightPath(ends) : getBezierPath(ends);
    if (via) {
      ({ x, y } = via);
      path = data?.shape === "straight"
        ? `M ${sourceX},${sourceY} L ${x},${y} L ${targetX},${targetY}`
        // a quadratic curve whose control point makes it pass through the grip at its halfway mark
        : `M ${sourceX},${sourceY} Q ${2 * x - midX},${2 * y - midY} ${targetX},${targetY}`;
    }
    if (via && data?.shape !== "straight" && (sourceSide || targetSide)) {
      const lead = Math.min(60, Math.hypot(targetX - sourceX, targetY - sourceY) / 4);
      const start = outside({ x: sourceX, y: sourceY }, ends.sourcePosition, lead);
      const end = outside({ x: targetX, y: targetY }, ends.targetPosition, lead);
      const dx = (targetX - sourceX) / 8, dy = (targetY - sourceY) / 8;
      path = `M ${sourceX},${sourceY} C ${start.x},${start.y} ${x - dx},${y - dy} ${x},${y} S ${end.x},${end.y} ${targetX},${targetY}`;
    }
    grips = [{ x, y, label, toBend: (to) => ({ x: to.x - midX, y: to.y - midY }) }];
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>, grip: Grip) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    updateEdgeData(id, { bend: grip.toBend(screenToFlowPosition({ x: event.clientX, y: event.clientY })) });
  }

  function onKeyDown(event: KeyboardEvent, grip: Grip) {
    const step = arrowSteps[event.key];
    if (step) {
      event.preventDefault();
      updateEdgeData(id, { bend: grip.toBend({ x: grip.x + step[0], y: grip.y + step[1] }) });
    } else if (event.key === "Escape") {
      updateEdgeData(id, { bend: undefined });
    }
  }

  return (
    <>
      <g data-taken={taken} data-finished={finished} data-touching={touching} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <BaseEdge id={id} path={path} markerEnd={markerEnd} />
      </g>
      <EdgeLabelRenderer>
        {run.active && label && (
          <span className="run-edge-label" data-taken={taken} data-finished={finished}
            style={{ transform: `translate(-50%, -50%) translate(${grips[0].x}px, ${grips[0].y}px)` }}>
            {label}{taken && ` · 선택${!props.animated || choice.iteration == null ? "" : ` · ${choice.iteration}회차`}`}
          </span>
        )}
        {!run.active && grips.map((grip, index) => (
          <div
            key={index}
            className="bend-edge-grip nodrag nopan"
            data-hovered={hovered || props.selected}
            data-finished={finished}
            style={{ transform: `translate(-50%, -50%) translate(${grip.x}px, ${grip.y}px)` }}
            tabIndex={0}
            role="slider"
            aria-label={index === 0 ? "선 위치 조정" : "꺾이는 점 이동"}
            aria-valuetext={`${Math.round(grip.x)}, ${Math.round(grip.y)}`}
            title="끌어서 옮기기 · 더블클릭하면 원래대로"
            onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
            onPointerMove={(event) => onPointerMove(event, grip)}
            onDoubleClick={() => updateEdgeData(id, { bend: undefined })}
            onKeyDown={(event) => onKeyDown(event, grip)}
          >
            {grip.label}
          </div>
        ))}
        {!run.active && props.selected && sourceBox && targetBox && <>
          <EdgeEndpoint label="연결선 시작점 이동" point={{ x: sourceX, y: sourceY }} box={sourceBox}
            preview={(side) => setPreview({ sourceSide: side })} commit={(side) => updateEdgeData(id, { sourceSide: side })} />
          <EdgeEndpoint label="연결선 끝점 이동" point={{ x: targetX, y: targetY }} box={targetBox}
            preview={(side) => setPreview({ targetSide: side })} commit={(side) => updateEdgeData(id, { targetSide: side })} />
        </>}
      </EdgeLabelRenderer>
    </>
  );
}
