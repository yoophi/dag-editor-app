import { expect, it } from "vitest";
import { hoverRelations } from "./hovered";

it("distinguishes incoming, outgoing and reciprocal neighbours one edge away", () => {
  const edges = [
    { source: "setup", target: "run" },
    { source: "run", target: "ship" },
    { source: "run", target: "verify" },
    { source: "verify", target: "run" },
    { source: "ship", target: "archive" },
    { source: "run", target: "run" },
  ];
  expect(Object.fromEntries(hoverRelations("run", edges).neighbours)).toEqual({
    setup: "predecessor", ship: "successor", verify: "both",
  });
});
