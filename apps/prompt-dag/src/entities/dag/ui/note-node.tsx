import type { NodeProps } from "@xyflow/react";
import { MessageSquareText } from "lucide-react";
import type { DagNode } from "../model/document";
import "./note-node.css";

/** A remark for people looking at the canvas. It has no connection points and never reaches the prompt. */
export function NoteNode({ data }: NodeProps<DagNode>) {
  return (
    <div className="note-node" style={{ background: data.color }}>
      <MessageSquareText size={15} aria-label="노트" />
      <div>
        <strong>{data.label}</strong>
        <p>{data.prompt}</p>
      </div>
    </div>
  );
}
