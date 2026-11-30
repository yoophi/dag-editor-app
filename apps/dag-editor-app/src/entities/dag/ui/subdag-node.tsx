import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Workflow } from "lucide-react";
import { createContext, useContext } from "react";
import { sizes, summarize, type Dag, type DagNode } from "../model/document";
import "./subdag-node.css";

/** A view setting for the whole canvas: true draws every sub DAG with its steps inside, false as a summary. */
export const SubdagsExpanded = createContext(false);

/**
 * A sub DAG on the canvas, in one of two modes: a box with an icon, its title and a one-line summary,
 * or a frame with its steps and their lines drawn inside. Either way it is edited by opening it.
 */
export function SubdagNode({ data, selected }: NodeProps<DagNode>) {
  const expanded = useContext(SubdagsExpanded);
  return (
    <div className="subdag-node" data-selected={selected} data-expanded={expanded} style={{ background: data.color }}>
      <Handle type="target" position={Position.Left} />
      <Workflow size={18} aria-hidden="true" />
      <div>
        <strong>{data.label}</strong>
        {expanded && data.dag ? <Inside dag={data.dag} /> : <p>{data.dag ? summarize(data.dag) : "비어 있음"}</p>}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

/** The steps of a sub DAG where the user placed them, joined by straight lines with an arrow at the halfway mark. */
function Inside({ dag }: { dag: Dag }) {
  const boxes = new Map(dag.nodes.map((node) => {
    const [width, height] = sizes[node.kind ?? "task"];
    return [node.id, { node, width, height, centerX: node.x + width / 2, centerY: node.y + height / 2 }];
  }));
  const all = [...boxes.values()];
  const left = Math.min(...all.map((box) => box.node.x));
  const top = Math.min(...all.map((box) => box.node.y));
  const width = Math.max(...all.map((box) => box.node.x + box.width)) - left;
  const height = Math.max(...all.map((box) => box.node.y + box.height)) - top;
  if (all.length === 0) return <p>비어 있음</p>;
  return (
    <div className="subdag-inside" style={{ width, height }} aria-label={summarize(dag)}>
      <svg width={width} height={height} aria-hidden="true">
        <marker id="subdag-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M 0 1 L 10 5 L 0 9 z" />
        </marker>
        {dag.edges.map((edge) => {
          const [from, to] = [boxes.get(edge.source), boxes.get(edge.target)];
          if (!from || !to) return null;
          const [x1, y1, x2, y2] = [from.centerX - left, from.centerY - top, to.centerX - left, to.centerY - top];
          return (
            <polyline
              key={`${edge.source}->${edge.target}`}
              points={`${x1},${y1} ${(x1 + x2) / 2},${(y1 + y2) / 2} ${x2},${y2}`}
              markerMid="url(#subdag-arrow)"
              data-back={!!edge.back}
            />
          );
        })}
      </svg>
      {all.map(({ node, width: boxWidth, height: boxHeight }) => (
        <span
          key={node.id}
          data-kind={node.kind ?? "task"}
          style={{ left: node.x - left, top: node.y - top, width: boxWidth, height: boxHeight }}
        >
          {node.title}
        </span>
      ))}
    </div>
  );
}
