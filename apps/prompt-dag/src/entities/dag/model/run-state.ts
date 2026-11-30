import type { Branch } from "./document";

export type RunState = {
  active: boolean;
  failures: Record<string, string>;
  branches: Record<string, { branch: Branch; iteration?: number }>;
};

export const emptyRun: RunState = { active: false, failures: {}, branches: {} };

/** Reports refer to root node IDs. A nested DAG has its own ID namespace. */
export function visibleRun(run: RunState, nested: boolean): RunState {
  if (!run.active) return emptyRun;
  return nested ? { ...emptyRun, active: true } : run;
}

/** Node IDs come from documents, including valid names such as "constructor". */
export function reportFor<T>(reports: Record<string, T>, id: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(reports, id) ? reports[id] : undefined;
}
