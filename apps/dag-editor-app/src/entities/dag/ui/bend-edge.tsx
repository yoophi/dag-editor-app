import { BaseEdge, EdgeLabelRenderer, Position, getBezierPath, getSmoothStepPath, useReactFlow, type EdgeProps } from "@xyflow/react";
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { DagEdge } from "../model/document";
import "./bend-edge.css";

const arrowSteps: Record<string, [number, number]> = {
  ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10],
};

/** An edge with a grip in the middle: drag the grip to reroute the line, double-click it to reset. */
export function BendEdge(props: EdgeProps<DagEdge>) {
  const { id, sourceX, sourceY, targetX, targetY, data, label, markerEnd } = props;
  const { screenToFlowPosition, updateEdgeData } = useReactFlow();
  const [hovered, setHovered] = useState(false);
  const midX = (sourceX + targetX) / 2;
  const midY = (sourceY + targetY) / 2;
  const bend = data?.bend;
  let [path, gripX, gripY] = data?.step
    // right angles: the grip slides the middle segment, so the bend becomes that segment's position
    ? getSmoothStepPath({ ...props, borderRadius: 0, centerX: midX + (bend?.x ?? 0), centerY: midY + (bend?.y ?? 0) })
    : getBezierPath(props);
  if (bend && data?.step && props.sourcePosition === Position.Bottom) {
    // React Flow ignores the centre for a line that leaves downwards (a condition's 거짓 exit), so route it by hand:
    // down to the grip's height, across, then into the target from its left
    const entry = targetX - 20;
    gripX = (sourceX + entry) / 2;
    gripY = midY + bend.y;
    path = `M ${sourceX},${sourceY} V ${gripY} H ${entry} V ${targetY} H ${targetX}`;
  } else if (bend && !data?.step) {
    gripX = midX + bend.x;
    gripY = midY + bend.y;
    // a quadratic curve whose control point makes it pass through the grip at its halfway mark
    path = `M ${sourceX},${sourceY} Q ${2 * gripX - midX},${2 * gripY - midY} ${targetX},${targetY}`;
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const pointer = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    updateEdgeData(id, { bend: { x: pointer.x - midX, y: pointer.y - midY } });
  }

  function onKeyDown(event: KeyboardEvent) {
    const step = arrowSteps[event.key];
    if (step) {
      event.preventDefault();
      updateEdgeData(id, { bend: { x: gripX - midX + step[0], y: gripY - midY + step[1] } });
    } else if (event.key === "Escape") {
      updateEdgeData(id, { bend: undefined });
    }
  }

  return (
    <>
      <g onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <BaseEdge id={id} path={path} markerEnd={markerEnd} />
      </g>
      <EdgeLabelRenderer>
        <div
          className="bend-edge-grip nodrag nopan"
          data-hovered={hovered}
          style={{ transform: `translate(-50%, -50%) translate(${gripX}px, ${gripY}px)` }}
          tabIndex={0}
          role="slider"
          aria-label="선 위치 조정"
          aria-valuetext={bend ? `${Math.round(bend.x)}, ${Math.round(bend.y)}` : "기본 위치"}
          title="끌어서 선 옮기기 · 더블클릭하면 원래대로"
          onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
          onPointerMove={onPointerMove}
          onDoubleClick={() => updateEdgeData(id, { bend: undefined })}
          onKeyDown={onKeyDown}
        >
          {label}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
