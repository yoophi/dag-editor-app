import type { NodeProps } from "@xyflow/react";
import { TriangleAlert } from "lucide-react";
import type { DagNode } from "../model/document";
import "./text-node.css";

/** Display text on the canvas, set as a heading, body text or a warning. No connection points, never in the prompt. */
export function TextNode({ data }: NodeProps<DagNode>) {
  const style = data.style ?? "body";
  return (
    <div className="text-node" data-style={style} style={{ background: data.color }}>
      {style === "caution" && <TriangleAlert size={16} aria-label="주의" />}
      <div>
        <strong>{data.label}</strong>
        {data.prompt && <p>{data.prompt}</p>}
      </div>
    </div>
  );
}
