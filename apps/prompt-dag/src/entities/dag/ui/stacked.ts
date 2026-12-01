import { Position, useStore, useUpdateNodeInternals, type InternalNode } from "@xyflow/react";
import { useEffect } from "react";

/**
 * Whether `to` sits below `from` and not off to its right: such a pair is joined bottom centre to top centre,
 * so a sequence reads as one vertical line and a branch coming back from the next column drops in from above.
 */
export function isStackedBelow(from: InternalNode, to: InternalNode) {
  const [above, below] = [from.internals.positionAbsolute, to.internals.positionAbsolute];
  return below.y > above.y + (from.measured.height ?? 0) && below.x < above.x + (from.measured.width ?? 0);
}

/**
 * Where a node's connection points sit: on top and bottom where its lines run down a stack, at the sides otherwise.
 * `exits` is false for a condition, whose exits are placed by its own `thenDown`.
 */
export function useStackedSides(id: string, exits = true) {
  const sides = useStore((state) => {
    const node = state.nodeLookup.get(id);
    let top = false;
    let bottom = false;
    for (const edge of state.edges) {
      const [from, to] = [state.nodeLookup.get(edge.source), state.nodeLookup.get(edge.target)];
      if (!node || !from || !to) continue;
      // a condition's exits stay where they are, but a line leaving its bottom corner still arrives from above
      const plain = !edge.sourceHandle || edge.sourceHandle === (from.data.thenDown ? "then" : "else");
      if (edge.target === id && plain && isStackedBelow(from, to)) top = true;
      if (exits && edge.source === id && !edge.sourceHandle && isStackedBelow(from, to)) bottom = true;
    }
    return `${top ? Position.Top : Position.Left} ${bottom ? Position.Bottom : Position.Right}`;
  });
  // React Flow only notices a handle that moved when told to look again
  const refresh = useUpdateNodeInternals();
  useEffect(() => refresh(id), [id, sides, refresh]);
  const [target, source] = sides.split(" ") as [Position, Position];
  return { target, source };
}
