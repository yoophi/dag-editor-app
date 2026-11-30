import { NodeResizer, type NodeProps } from "@xyflow/react";
import type { CSSProperties } from "react";
import type { DagNode } from "../model/document";
import "./block-node.css";

/** A coloured rectangle behind the nodes. Drag it to move, drag its edges to resize while it is selected. */
export function BlockNode({ data, selected }: NodeProps<DagNode>) {
  return (
    <>
      <NodeResizer isVisible={selected} minWidth={80} minHeight={60} />
      <div className="block-node" data-selected={selected} style={{ "--block": data.color } as CSSProperties}>
        {data.label}
      </div>
    </>
  );
}
