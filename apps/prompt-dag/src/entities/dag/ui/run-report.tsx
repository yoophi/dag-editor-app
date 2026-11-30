import { createContext, useContext } from "react";
import { emptyRun, reportFor } from "../model/run-state";

export const CanvasRun = createContext(emptyRun);

export function NodeFailure({ id }: { id: string }) {
  const reason = reportFor(useContext(CanvasRun).failures, id);
  return reason === undefined ? null : (
    <span className="node-failure" title={reason}>실패 · {reason}</span>
  );
}
