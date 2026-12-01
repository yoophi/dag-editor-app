import type { Dag } from "../../../entities/dag/model/document";

type Edit = { document: Dag; revision: number };

/** A native edit for the incoming file can arrive before its switch_dag reply. */
export class IncomingEdits {
  private switchingTo: string | null = null;
  private buffered: Edit | null = null;

  beginSwitch(documentId: string) {
    this.switchingTo = documentId;
    this.buffered = null;
  }

  shouldApply(edit: Edit, seenRevision: number, activeId: string | null) {
    if (edit.revision <= seenRevision) return false;
    if (this.switchingTo !== null && edit.document.documentId === this.switchingTo) {
      if (!this.buffered || edit.revision > this.buffered.revision) this.buffered = edit;
      return false;
    }
    return activeId === null || edit.document.documentId === activeId;
  }

  finishSwitch(documentId: string, revision: number) {
    const newest = this.buffered;
    this.switchingTo = null;
    this.buffered = null;
    return newest?.document.documentId === documentId && newest.revision > revision ? newest : null;
  }
}
