import { NodeResizer, type NodeProps } from "@xyflow/react";
import { Lock } from "lucide-react";
import { CanvasRun } from "./run-report";
import { useContext, type CSSProperties } from "react";
import type { DagNode } from "../model/document";
import "./block-node.css";

/** A coloured rectangle behind the nodes. Drag it to move, drag its edges to resize while it is selected and unlocked. */
export function BlockNode({ data, selected }: NodeProps<DagNode>) {
  const run = useContext(CanvasRun);
  return (
    <>
      <NodeResizer isVisible={selected && !data.locked && !run.active} minWidth={80} minHeight={60} />
      <div className="block-node" data-selected={selected} style={{ "--block": data.color } as CSSProperties}>
        {data.locked && <Lock size={12} aria-label="잠김" />} {data.label}
      </div>
    </>
  );
}
