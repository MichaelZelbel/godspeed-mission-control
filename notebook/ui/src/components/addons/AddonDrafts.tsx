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
  listeners: Set<() => void>;
};

// The field kind is part of the key, so each entry is read by the same editor type.
export type PageDrafts = Map<string, DraftEntry<any>>;
type AddonDrafts = Map<string | undefined, PageDrafts>;
const DraftsContext = createContext<Map<string, AddonDrafts> | null>(null);

export function AddonDraftsProvider({ children }: { children: ReactNode }) {
  const [addons] = useState(() => new Map<string, AddonDrafts>());
  return <DraftsContext.Provider value={addons}>{children}</DraftsContext.Provider>;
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
