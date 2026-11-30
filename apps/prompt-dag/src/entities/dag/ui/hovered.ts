import { createContext, useContext } from "react";

/** The node under the pointer and the nodes one line away from it, so they and the lines between can stand out. */
export const HoveredNode = createContext<{ id: string; near: Set<string> } | null>(null);

/** Whether a node is the hovered one's neighbour. */
export function useNear(id: string) {
  return useContext(HoveredNode)?.near.has(id) ?? false;
}

/** Whether a line touches the hovered node. */
export function useTouching(source: string, target: string) {
  const hovered = useContext(HoveredNode)?.id;
  return hovered !== undefined && (hovered === source || hovered === target);
}
