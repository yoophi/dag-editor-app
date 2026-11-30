import { Handle, Position, type NodeProps } from "@xyflow/react";
import { StickyNote } from "lucide-react";
import type { DagNode } from "../model/document";
import "./context-node.css";

/** Guidance rather than a step: a note showing its text. A line from it marks a step the guidance is for. */
export function ContextNode({ data }: NodeProps<DagNode>) {
  return (
    <div className="context-node" style={{ background: data.color }}>
      <StickyNote size={15} aria-label="컨텍스트" />
      <div>
        <strong>{data.label}</strong>
        <p>{data.prompt}</p>
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
