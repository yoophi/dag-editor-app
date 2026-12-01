import { SideHandles } from "./side-handles";
import { Handle, type NodeProps } from "@xyflow/react";
import { Check, Play, Repeat, Workflow } from "lucide-react";
import { createContext, useContext } from "react";
import { ends, sizes, summarize, type Dag, type DagNode } from "../model/document";
import { NodeFailure } from "./run-report";
import { useNeighbourColor } from "./hovered";
import { useStackedSides } from "./stacked";
import "./subdag-node.css";

/** A view setting for the whole canvas: true draws every sub DAG with its steps inside, false as a summary. */
export const SubdagsExpanded = createContext(false);

/**
 * A sub DAG on the canvas, in one of two modes: a box with an icon, its title and a one-line summary,
 * or a frame with its steps and their lines drawn inside. Either way it is edited by opening it.
 */
export function SubdagNode({ id, data, selected }: NodeProps<DagNode>) {
  const hoverColor = useNeighbourColor(id);
  // a loop always shows the steps it repeats, on its own background, whatever the canvas setting
  const expanded = useContext(SubdagsExpanded) || Boolean(data.each);
  const sides = useStackedSides(id);
  return (
    <div className="subdag-node" data-near={Boolean(hoverColor)} data-done={data.status === "done"} data-status={data.status} data-selected={selected} data-expanded={expanded} data-loop={Boolean(data.each)} style={{ background: hoverColor ?? data.color }}>
      <Handle type="target" position={sides.target} />
      <NodeFailure id={id} />
      <span className="node-id">{id}</span>
      {data.status === "done" && <span className="node-done" role="img" aria-label="완료"><Check size={11} strokeWidth={3.5} /></span>}
      {data.status === "doing" && <span className="node-done node-doing" role="img" aria-label="진행 중"><Play size={9} strokeWidth={3.5} fill="currentColor" /></span>}
      {data.each ? <Repeat size={18} aria-label="반복" /> : <Workflow size={18} aria-hidden="true" />}
      <div>
        <strong>{data.label}</strong>
        {data.each && <em className="subdag-each">{data.each} 각각</em>}
        {expanded && data.dag ? <Inside dag={data.dag} /> : <p>{data.dag ? summarize(data.dag) : "비어 있음"}</p>}
      </div>
      <Handle type="source" position={sides.source} />
      <SideHandles />
    </div>
  );
}

// where the steps area sits inside the frame, matching subdag-node.css: the space above it, left of it and right of it
const frame = { top: 38, left: 39, right: 12, bottom: 10 };

/**
 * The steps of a sub DAG where the user placed them, joined by straight lines with an arrow at the halfway mark.
 * Two more lines tie it to the outside: from the frame's input handle to its first steps, and from its last steps
 * to the output handle.
 */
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
  // the handles sit halfway down the frame's sides
  const handleY = (frame.top + height + frame.bottom) / 2 - frame.top;
  const { firsts, lasts } = ends(dag);
  const lines = [
    ...dag.edges.flatMap((edge) => {
      const [from, to] = [boxes.get(edge.source), boxes.get(edge.target)];
      return from && to ? [{
        key: `${edge.source}->${edge.target}`, back: !!edge.back,
        x1: from.centerX - left, y1: from.centerY - top, x2: to.centerX - left, y2: to.centerY - top,
      }] : [];
    }),
    ...firsts.map((node) => {
      const box = boxes.get(node.id)!;
      return { key: `in->${node.id}`, back: false, x1: -frame.left, y1: handleY, x2: box.centerX - left, y2: box.centerY - top };
    }),
    ...lasts.map((node) => {
      const box = boxes.get(node.id)!;
      return { key: `${node.id}->out`, back: false, x1: box.centerX - left, y1: box.centerY - top, x2: width + frame.right, y2: handleY };
    }),
  ];
  return (
    <div className="subdag-inside" style={{ width, height }} aria-label={summarize(dag)}>
      <svg width={width} height={height} aria-hidden="true">
        <marker id="subdag-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M 0 1 L 10 5 L 0 9 z" />
        </marker>
        {lines.map(({ key, back, x1, y1, x2, y2 }) => (
          <polyline
            key={key}
            points={`${x1},${y1} ${(x1 + x2) / 2},${(y1 + y2) / 2} ${x2},${y2}`}
            markerMid="url(#subdag-arrow)"
            data-back={back}
          />
        ))}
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
