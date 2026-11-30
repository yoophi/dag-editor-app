import { createContext, useContext } from "react";

type Relation = "predecessor" | "successor" | "both";

const colors: Record<Relation, string> = {
  predecessor: "#bfdbfe",
  successor: "#fed7aa",
  both: "#e9d5ff",
};

/** Classify direct neighbours by arrow direction, including a return edge in a loop. */
export function hoverRelations(id: string, edges: readonly { source: string; target: string }[]) {
  const neighbours = new Map<string, Relation>();
  function add(node: string, relation: Relation) {
    if (node === id) return;
    const previous = neighbours.get(node);
    neighbours.set(node, previous && previous !== relation ? "both" : relation);
  }
  for (const { source, target } of edges) {
    if (target === id) add(source, "predecessor");
    if (source === id) add(target, "successor");
  }
  return { id, neighbours };
}

export const HoveredNode = createContext<ReturnType<typeof hoverRelations> | null>(null);

export function useNeighbourColor(id: string) {
  const relation = useContext(HoveredNode)?.neighbours.get(id);
  return relation && colors[relation];
}

export function useTouching(source: string, target: string) {
  const hovered = useContext(HoveredNode)?.id;
  return hovered !== undefined && (hovered === source || hovered === target);
}
