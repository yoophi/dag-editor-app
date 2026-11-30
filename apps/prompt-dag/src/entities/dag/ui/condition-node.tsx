import { Handle, Position, type NodeProps } from "@xyflow/react";
import { branchLabels, type DagNode } from "../model/document";
import "./condition-node.css";

/** A decision diamond: one way in, a 참 exit on the right and a 거짓 exit at the bottom. */
export function ConditionNode({ data, selected }: NodeProps<DagNode>) {
  return (
    <div className="condition-node" data-selected={selected}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polygon points="50,1 99,50 50,99 1,50" vectorEffect="non-scaling-stroke" style={{ fill: data.color }} />
      </svg>
      <span className="condition-node-title">{data.label}</span>
      <Handle type="target" position={Position.Left} />
      <Handle type="source" id="then" position={Position.Right} />
      <Handle type="source" id="else" position={Position.Bottom} />
      <span className="condition-node-branch" data-branch="then">{branchLabels.then}</span>
      <span className="condition-node-branch" data-branch="else">{branchLabels.else}</span>
    </div>
  );
}
