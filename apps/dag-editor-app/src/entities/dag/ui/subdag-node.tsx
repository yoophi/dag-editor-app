import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Workflow } from "lucide-react";
import { summarize, type DagNode } from "../model/document";
import "./subdag-node.css";

/** A sub DAG shown as one box: an icon, its title, and a line summarising the steps inside. */
export function SubdagNode({ data, selected }: NodeProps<DagNode>) {
  return (
    <div className="subdag-node" data-selected={selected}>
      <Handle type="target" position={Position.Left} />
      <Workflow size={18} aria-hidden="true" />
      <div>
        <strong>{data.label}</strong>
        <p>{data.dag ? summarize(data.dag) : "비어 있음"}</p>
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
