import type { AddonFieldValue, AddonProposal } from "@/lib/addon-chat";

export type Draft = {
  identity: symbol;
  proposal: AddonProposal;
  values: Record<string, AddonFieldValue>;
  checked: boolean;
  expired?: boolean;
  checkFailure?: string;
};

type Snapshot = {
  draft?: Draft;
  waiting?: Draft[];
  operation?: "checking" | "saving";
  operationOwner?: symbol;
};

const explicitValues = (proposal: AddonProposal) => Object.fromEntries(
  proposal.fields.filter(field => field.explicit).map(field => [field.id, field.value]),
);

export class AddonProposalState {
  private snapshot: Snapshot = {};
  private checking?: { draft: Draft; promise: Promise<void> };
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

  receive(proposal: AddonProposal, canOverlay: boolean, revises?: string, prioritize = false) {
    const { draft, waiting = [] } = this.snapshot;
    const replacesDraft = draft && revises === draft.proposal.id &&
      proposal.fields.filter(field => field.explicit).length === Object.keys(draft.values).length &&
      proposal.fields.every(field => !field.explicit || Object.hasOwn(draft.values, field.id));
    const next = { identity: Symbol(), proposal, values: explicitValues(proposal), checked: true };
    if (canOverlay && (!draft || replacesDraft || prioritize)) {
      this.publish({ ...this.snapshot, draft: next, waiting: draft && !replacesDraft ? [draft, ...waiting] : waiting });
    } else {
      this.publish({ ...this.snapshot, waiting: [...waiting, next] });
    }
  }

  reviewWaiting(proposal: AddonProposal) {
    const { draft, waiting } = this.snapshot;
    const selected = waiting?.find(item => item.proposal === proposal);
    if (draft || !selected) return;
    this.publish({ ...this.snapshot, draft: selected, waiting: waiting?.filter(item => item !== selected) });
  }

  edit(id: string, value: AddonFieldValue) {
    const { draft } = this.snapshot;
    if (!draft || !Object.hasOwn(draft.values, id)) return;
    this.publish({ ...this.snapshot, draft: { ...draft, values: { ...draft.values, [id]: value }, checked: false, checkFailure: undefined } });
  }

  private updateDraft(identity: symbol, update: (draft: Draft) => Draft) {
    const { draft, waiting } = this.snapshot;
    if (draft?.identity === identity) {
      this.publish({ ...this.snapshot, draft: update(draft) });
    } else if (waiting?.some(item => item.identity === identity)) {
      this.publish({ ...this.snapshot, waiting: waiting.map(item => item.identity === identity ? update(item) : item) });
    }
  }

  checked(sent: Draft, proposal: AddonProposal) {
    this.updateDraft(sent.identity, draft => ({
      ...draft,
      proposal,
      values: draft === sent ? explicitValues(proposal) : draft.values,
      checked: draft === sent,
      expired: false,
      checkFailure: undefined,
    }));
  }

  expire(sent: Draft) {
    this.updateDraft(sent.identity, draft => draft.proposal === sent.proposal ? { ...draft, expired: true, checkFailure: undefined } : draft);
  }

  checkFailed(sent: Draft, message: string) {
    this.updateDraft(sent.identity, draft => draft === sent ? { ...draft, checkFailure: message } : draft);
  }

  runCheck(draft: Draft, work: () => Promise<void>): Promise<void> {
    if (this.checking?.draft === draft) return this.checking.promise;
    if (this.checking) {
      return this.checking.promise.catch(() => {}).then(() => this.runCheck(draft, work));
    }
    if (this.snapshot.operation === "saving" || this.snapshot.draft !== draft) return Promise.resolve();
    const promise = Promise.resolve().then(work).finally(() => {
      this.checking = undefined;
      this.publish({ ...this.snapshot, operation: undefined, operationOwner: undefined });
    });
    this.checking = { draft, promise };
    this.publish({ ...this.snapshot, operation: "checking", operationOwner: draft.identity });
    return promise;
  }

  beginSave() {
    if (this.snapshot.operation) return false;
    this.publish({ ...this.snapshot, operation: "saving", operationOwner: this.snapshot.draft?.identity });
    return true;
  }

  endSave() {
    this.publish({ ...this.snapshot, operation: undefined, operationOwner: undefined });
  }

  needsCheck() {
    const { draft } = this.snapshot;
    if (draft?.checked) this.publish({ ...this.snapshot, draft: { ...draft, checked: false } });
  }

  park(ids: ReadonlySet<string>) {
    const { draft, waiting = [] } = this.snapshot;
    if (draft && ids.has(draft.proposal.id)) {
      this.publish({ ...this.snapshot, draft: undefined, waiting: [draft, ...waiting] });
    }
  }

  discard(ids: ReadonlySet<string>) {
    const { draft, waiting, operation } = this.snapshot;
    const next = waiting?.filter(item => !ids.has(item.proposal.id));
    const remaining = draft && ids.has(draft.proposal.id) && operation !== "saving" ? undefined : draft;
    if (remaining !== draft || next?.length !== waiting?.length) this.publish({ ...this.snapshot, draft: remaining, waiting: next });
  }

  undo() {
    this.publish({ ...this.snapshot, draft: undefined });
  }
}
