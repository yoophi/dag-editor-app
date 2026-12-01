import { SideHandles } from "./side-handles";
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import { useEffect } from "react";
import { Check, Play } from "lucide-react";
import { branchLabels, type DagNode } from "../model/document";
import { NodeFailure } from "./run-report";
import { useNeighbourColor } from "./hovered";
import { useStackedSides } from "./stacked";
import "./condition-node.css";

/**
 * A decision diamond with one way in and two exits. Laid out left to right, 참 leaves on the right and 거짓 at the
 * bottom; in a vertical stack (`thenDown`) the two swap, so the main flow keeps running down the column.
 */
export function ConditionNode({ id, data, selected }: NodeProps<DagNode>) {
  const hoverColor = useNeighbourColor(id);
  const sides = useStackedSides(id, false);
  const [right, bottom] = data.thenDown ? (["else", "then"] as const) : (["then", "else"] as const);
  // React Flow only notices a handle that moved when told to look again
  const refresh = useUpdateNodeInternals();
  useEffect(() => refresh(id), [id, data.thenDown, refresh]);
  return (
    <div className="condition-node" data-near={Boolean(hoverColor)} data-done={data.status === "done"} data-status={data.status} data-selected={selected}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon points="50,1 99,50 50,99 1,50" vectorEffect="non-scaling-stroke" style={{ fill: hoverColor ?? data.color }} />
      </svg>
      <NodeFailure id={id} />
      <span className="node-id">{id}</span>
      {data.status === "done" && <span className="node-done" role="img" aria-label="완료"><Check size={11} strokeWidth={3.5} /></span>}
      {data.status === "doing" && <span className="node-done node-doing" role="img" aria-label="진행 중"><Play size={9} strokeWidth={3.5} fill="currentColor" /></span>}
      <span className="condition-node-title">{data.label}</span>
      <Handle type="target" position={sides.target} />
      <Handle type="source" id={right} position={Position.Right} />
      <Handle type="source" id={bottom} position={Position.Bottom} />
      <SideHandles condition />
      <span className="condition-node-branch" data-side="right">{branchLabels[right]}</span>
      <span className="condition-node-branch" data-side="bottom">{branchLabels[bottom]}</span>
    </div>
  );
}
