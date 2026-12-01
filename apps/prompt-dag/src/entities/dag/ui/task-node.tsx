import { SideHandles } from "./side-handles";
import { Handle, type NodeProps } from "@xyflow/react";
import { Check, Play } from "lucide-react";
import type { DagNode } from "../model/document";
import { NodeFailure } from "./run-report";
import { useNeighbourColor } from "./hovered";
import { useStackedSides } from "./stacked";
import "./task-node.css";

/** A step: its title in a box, with the id it is known by in the corner. */
export function TaskNode({ id, data }: NodeProps<DagNode>) {
  const hoverColor = useNeighbourColor(id);
  const sides = useStackedSides(id);
  return (
    <div className="task-node" data-near={Boolean(hoverColor)} data-done={data.status === "done"} data-status={data.status} style={{ background: hoverColor ?? data.color }}>
      <Handle type="target" position={sides.target} />
      <NodeFailure id={id} />
      <span className="node-id">{id}</span>
      {data.status === "done" && <span className="node-done" role="img" aria-label="완료"><Check size={11} strokeWidth={3.5} /></span>}
      {data.status === "doing" && <span className="node-done node-doing" role="img" aria-label="진행 중"><Play size={9} strokeWidth={3.5} fill="currentColor" /></span>}
      {data.label}
      <Handle type="source" position={sides.source} />
      <SideHandles />
    </div>
  );
}
