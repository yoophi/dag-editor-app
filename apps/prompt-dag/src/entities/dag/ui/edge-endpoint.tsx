import { useReactFlow } from "@xyflow/react";
import { useRef } from "react";
import type { Side } from "../model/document";
import { nearestSide, type Box, type Point } from "../model/edge-route";

const arrowSide: Record<string, Side> = { ArrowUp: "top", ArrowRight: "right", ArrowDown: "bottom", ArrowLeft: "left" };

export function EdgeEndpoint({ label, box, point, preview, commit }: {
  label: string; box: Box; point: Point; preview: (side?: Side) => void; commit: (side?: Side) => void;
}) {
  const { screenToFlowPosition } = useReactFlow();
  const dragging = useRef(false);
  const sideAt = (event: { clientX: number; clientY: number }) =>
    nearestSide(box, screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  return <button type="button" className="edge-endpoint nodrag nopan" aria-label={label}
    style={{ left: point.x, top: point.y }}
    title={label + " · 다른 면으로 끌기 또는 방향키 · 더블클릭하면 자동 배치"}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragging.current = true;
    }}
    onPointerMove={(event) => { if (dragging.current) preview(sideAt(event)); }}
    onPointerUp={(event) => {
      if (!dragging.current) return;
      dragging.current = false;
      commit(sideAt(event));
      preview();
    }}
    onLostPointerCapture={() => { dragging.current = false; preview(); }}
    onDoubleClick={() => commit()}
    onKeyDown={(event) => {
      if (event.key === "Escape") {
        dragging.current = false;
        preview();
      } else if (arrowSide[event.key]) {
        event.preventDefault();
        event.stopPropagation();
        commit(arrowSide[event.key]);
      }
    }} />;
}
