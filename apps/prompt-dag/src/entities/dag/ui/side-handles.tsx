import { Handle, Position } from "@xyflow/react";
import { sides } from "../model/edge-route";
import { branchLabels } from "../model/document";

const sideName = { top: "위", right: "오른쪽", bottom: "아래", left: "왼쪽" };

// The original handles keep their IDs and automatic placement for older diagrams.
// Additional ports select an explicit side when a new connection is drawn.
export function SideHandles({ condition, sourceOnly }: { condition?: boolean; sourceOnly?: boolean }) {
  const kinds = condition ? ["in", "then", "else"] as const : sourceOnly ? ["out"] as const : ["in", "out"] as const;
  return sides.flatMap((side) => kinds.map((kind, index) => {
    const along = side === "left" || side === "right" ? "top" : "left";
    const offset = [-10, 10, -20][index];
    const label = kind === "in" ? "도착" : kind === "out" ? "출발" : branchLabels[kind];
    return <Handle key={kind + side} type={kind === "in" ? "target" : "source"} id={kind + ":" + side}
      position={side as Position} className="side-port" title={sideName[side] + " · " + label}
      aria-label={sideName[side] + " · " + label} style={{ [along]: `calc(50% + ${offset}px)` }} />;
  }));
}
