import type { PersistedChatState } from "@/lib/chat-history";
import type { ActionReply } from "./AddonParts";
import { AddonProposalState } from "./AddonProposalState";
import { createContext, useContext, useState, type ReactNode } from "react";

export type FieldDraft<T> = {
  value: T;
  base: { value: T; section?: string; binding?: string };
  conflict: { current: T; base?: string } | null;
  error: string;
  warning: string;
  resolving: boolean;
};

export type DraftEntry<T> = {
  snapshot: FieldDraft<T>;
  blocked: boolean;
  busy: boolean;
  again: boolean;
  pending?: Promise<void>;
  listeners: Set<() => void>;
};

// The field kind is part of the key, so each entry is read by the same editor type.
export type PageDrafts = Map<string, DraftEntry<any>>;
type AddonDrafts = Map<string | undefined, PageDrafts>;
type ProposalPages = Map<string, AddonProposalState>;
const ProposalsContext = createContext<ProposalPages | null>(null);
export type ActionExchange = { reply: ActionReply; input: Record<string, string>; previous?: string | null; confirmed?: boolean; poll?: { job: string; deadline: number } };
export type ActionSlot = {
  command: string;
  exchange?: ActionExchange;
  pending?: symbol;
  form?: Record<string, string>;
  listeners: Set<() => void>;
};
type Presentation = {
  chats: Map<string, PersistedChatState>;
  actions: Map<string, ActionSlot>;
};
const PresentationContext = createContext<Map<string, Map<string, Presentation>> | null>(null);
const DraftsContext = createContext<Map<string, AddonDrafts> | null>(null);

export function AddonDraftsProvider({ children }: { children: ReactNode }) {
  const [addons] = useState(() => new Map<string, AddonDrafts>());
  const [proposals] = useState<ProposalPages>(() => new Map());
  const [presentation] = useState(() => new Map<string, Map<string, Presentation>>());
  return <PresentationContext.Provider value={presentation}><DraftsContext.Provider value={addons}>
    <ProposalsContext.Provider value={proposals}>{children}</ProposalsContext.Provider>
  </DraftsContext.Provider></PresentationContext.Provider>;
}

export function useAddonDrafts(id: string) {
  const addons = useContext(DraftsContext);
  const [local] = useState(() => new Map<string | undefined, PageDrafts>());
  if (!addons) return local;
  const existing = addons.get(id);
  if (existing) return existing;
  addons.set(id, local);
  return local;
}

export function useAddonProposalState(addon: string, page: string) {
  const pages = useContext(ProposalsContext);
  const [local] = useState(() => new AddonProposalState());
  if (!pages) return local;
  const key = JSON.stringify([addon, page]);
  const current = pages.get(key);
  if (current) return current;
  pages.set(key, local);
  return local;
}


export function useAddonPresentation(addon: string, page: string) {
  const presentation = useContext(PresentationContext);
  const [local] = useState(() => new Map<string, Presentation>());
  const pages = presentation?.get(addon) ?? local;
  if (presentation && !presentation.has(addon)) presentation.set(addon, pages);
  let state = pages.get(page);
  if (!state) {
    state = { chats: new Map(), actions: new Map() };
    pages.set(page, state);
  }
  return { state, pages };
}
