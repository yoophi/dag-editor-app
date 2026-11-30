import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { DagNode } from "../model/document";
import "./task-node.css";

/** A step: its title in a box, with the id it is known by in the corner. */
export function TaskNode({ id, data }: NodeProps<DagNode>) {
  return (
    <div className="task-node" style={{ background: data.color }}>
      <Handle type="target" position={Position.Left} />
      <span className="node-id">{id}</span>
      {data.label}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
