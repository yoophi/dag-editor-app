import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Check, Play } from "lucide-react";
import type { DagNode } from "../model/document";
import { useNear } from "./hovered";
import "./task-node.css";

/** A step: its title in a box, with the id it is known by in the corner. */
export function TaskNode({ id, data }: NodeProps<DagNode>) {
  const near = useNear(id);
  return (
    <div className="task-node" data-near={near} data-done={data.status === "done"} data-status={data.status} style={{ background: data.color }}>
      <Handle type="target" position={Position.Left} />
      <span className="node-id">{id}</span>
      {data.status === "done" && <span className="node-done" role="img" aria-label="완료"><Check size={11} strokeWidth={3.5} /></span>}
      {data.status === "doing" && <span className="node-done node-doing" role="img" aria-label="진행 중"><Play size={9} strokeWidth={3.5} fill="currentColor" /></span>}
      {data.label}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
