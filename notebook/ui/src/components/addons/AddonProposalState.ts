import type { AddonFieldValue, AddonProposal } from "@/lib/addon-chat";

type Draft = {
  proposal: AddonProposal;
  values: Record<string, AddonFieldValue>;
  checked: boolean;
};

type Snapshot = {
  draft?: Draft;
  waiting?: AddonProposal[];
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

  receive(proposal: AddonProposal, canOverlay: boolean, revises?: string) {
    const { draft, waiting = [] } = this.snapshot;
    const replacesDraft = draft && revises === draft.proposal.id &&
      proposal.fields.filter(field => field.explicit).length === Object.keys(draft.values).length &&
      proposal.fields.every(field => !field.explicit || Object.hasOwn(draft.values, field.id));
    if (canOverlay && (!draft || replacesDraft)) this.install(proposal, waiting);
    else this.publish({ ...this.snapshot, waiting: [...waiting, proposal] });
  }

  private install(proposal: AddonProposal, waiting: AddonProposal[]) {
    this.publish({ ...this.snapshot, waiting, draft: { proposal, values: explicitValues(proposal), checked: true } });
  }

  reviewWaiting(proposal: AddonProposal) {
    const { draft, waiting } = this.snapshot;
    if (draft || !waiting?.includes(proposal)) return;
    this.install(proposal, waiting.filter(item => item !== proposal));
  }

  edit(id: string, value: AddonFieldValue) {
    const { draft } = this.snapshot;
    if (!draft || !Object.hasOwn(draft.values, id)) return;
    this.publish({ ...this.snapshot, draft: { ...draft, values: { ...draft.values, [id]: value }, checked: false } });
  }

  checked(sent: Draft, proposal: AddonProposal) {
    const { draft } = this.snapshot;
    if (draft?.proposal.id !== sent.proposal.id) return;
    this.publish({ ...this.snapshot, draft: { ...draft, proposal, checked: draft === sent } });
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

  discard(ids: ReadonlySet<string>) {
    const { draft, waiting, operation } = this.snapshot;
    const next = waiting?.filter(proposal => !ids.has(proposal.id));
    const remaining = draft && ids.has(draft.proposal.id) && operation !== "saving" ? undefined : draft;
    if (remaining !== draft || next?.length !== waiting?.length) this.publish({ draft: remaining, waiting: next, operation });
  }

  undo() {
    this.publish({ waiting: this.snapshot.waiting, operation: this.snapshot.operation });
  }
}
