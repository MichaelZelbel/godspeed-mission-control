import type { AddonFieldValue, AddonProposal } from "@/lib/addon-chat";

type Draft = {
  proposal: AddonProposal;
  values: Record<string, AddonFieldValue>;
  checked: boolean;
};

type Snapshot = {
  draft?: Draft;
  waiting?: AddonProposal;
  operation?: "checking" | "saving";
};

const explicitValues = (proposal: AddonProposal) => Object.fromEntries(
  proposal.fields.filter(field => field.explicit).map(field => [field.id, field.value]),
);

export class AddonProposalState {
  private snapshot: Snapshot = {};
  private checking?: Promise<void>;
  private listeners = new Set<() => void>();
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(snapshot: Snapshot) {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }

  receive(proposal: AddonProposal, canOverlay: boolean) {
    if (canOverlay) this.publish({ operation: this.snapshot.operation, draft: { proposal, values: explicitValues(proposal), checked: true } });
    else this.publish({ ...this.snapshot, waiting: proposal });
  }

  reviewWaiting() {
    if (this.snapshot.waiting) this.receive(this.snapshot.waiting, true);
  }

  edit(id: string, value: AddonFieldValue) {
    const { draft } = this.snapshot;
    if (!draft || !Object.hasOwn(draft.values, id)) return;
    this.publish({ ...this.snapshot, draft: { ...draft, values: { ...draft.values, [id]: value }, checked: false } });
  }

  checked(sent: Draft, proposal: AddonProposal) {
    const { draft } = this.snapshot;
    if (draft?.proposal.id !== sent.proposal.id) return;
    // A newer local edit keeps its values but must prepare against the rotated token.
    const next = draft === sent
      ? { proposal, values: explicitValues(proposal), checked: true }
      : { ...draft, proposal, checked: false };
    this.publish({ ...this.snapshot, draft: next });
  }

  runCheck(work: () => Promise<void>) {
    if (this.checking) return this.checking;
    if (this.snapshot.operation === "saving") return Promise.resolve();
    this.checking = Promise.resolve().then(work).finally(() => {
      this.checking = undefined;
      this.publish({ ...this.snapshot, operation: undefined });
    });
    this.publish({ ...this.snapshot, operation: "checking" });
    return this.checking;
  }

  beginSave() {
    if (this.snapshot.operation) return false;
    this.publish({ ...this.snapshot, operation: "saving" });
    return true;
  }

  endSave() {
    this.publish({ ...this.snapshot, operation: undefined });
  }

  needsCheck() {
    const { draft } = this.snapshot;
    if (draft?.checked) this.publish({ ...this.snapshot, draft: { ...draft, checked: false } });
  }

  undo() {
    this.publish({ waiting: this.snapshot.waiting, operation: this.snapshot.operation });
  }
}
