import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Check } from "lucide-react";
import type { DagNode } from "../model/document";
import { useNear } from "./hovered";
import "./task-node.css";

/** A step: its title in a box, with the id it is known by in the corner. */
export function TaskNode({ id, data }: NodeProps<DagNode>) {
  const near = useNear(id);
  return (
    <div className="task-node" data-near={near} data-done={!!data.done} style={{ background: data.color }}>
      <Handle type="target" position={Position.Left} />
      <span className="node-id">{id}</span>
      {data.done && <span className="node-done" role="img" aria-label="완료"><Check size={11} strokeWidth={3.5} /></span>}
      {data.label}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
