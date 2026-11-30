import { Handle, Position, type NodeProps } from "@xyflow/react";
import { StickyNote } from "lucide-react";
import type { DagNode } from "../model/document";
import { useNear } from "./hovered";
import "./context-node.css";

/** Guidance rather than a step: a note showing its text. A line from it marks a step the guidance is for. */
export function ContextNode({ id, data }: NodeProps<DagNode>) {
  const near = useNear(id);
  return (
    <div className="context-node" data-near={near} style={{ background: data.color }}>
      <StickyNote size={15} aria-label="컨텍스트" />
      <div>
        <strong>{data.label}</strong>
        <p>{data.prompt}</p>
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
