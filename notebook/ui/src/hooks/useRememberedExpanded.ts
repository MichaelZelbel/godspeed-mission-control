import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

// Which sections and folders of a tree are open, kept in the browser so a tree opens the way
// it was left: after switching to another page and back, and after the app is reloaded.
// Stored as a JSON array of keys. Nothing stored (or something unreadable) means the tree's
// own defaults; an empty array means the person closed everything, and stays that way.
// A browser that refuses site data never breaks the tree: it then just forgets on reload.
// The keys (godspeed:tree-open:...) stay in this browser: local/file-preferences.ts leaves them
// out of the preferences it saves to the notebook.

interface Entry {
  key: string | null;
  open: Set<string>;
  // Only a change the tree made is written back, so a tree nobody touched keeps
  // following its defaults instead of freezing today's defaults into storage.
  changed: boolean;
}

function readOpen(storageKey: string | null): Set<string> | null {
  if (!storageKey) return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw == null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return new Set(parsed.filter((value): value is string => typeof value === "string"));
  } catch {
    return null;
  }
}

function writeOpen(storageKey: string, open: Set<string>) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify([...open]));
  } catch {
    // Storage refused or full: the tree keeps working, it only forgets on reload.
  }
}

function load(storageKey: string | null, defaults: () => Iterable<string>): Entry {
  return { key: storageKey, open: readOpen(storageKey) ?? new Set(defaults()), changed: false };
}

/**
 * Like `useState<Set<string>>`, for the open sections of a tree, remembered under `storageKey`.
 * A `null` key remembers nothing (the tree behaves as before). When the key changes, for
 * example another collection, the set for the new key is read.
 */
export function useRememberedExpanded(
  storageKey: string | null,
  defaults: () => Iterable<string>,
): [Set<string>, Dispatch<SetStateAction<Set<string>>>] {
  const [entry, setEntry] = useState<Entry>(() => load(storageKey, defaults));

  let current = entry;
  if (entry.key !== storageKey) {
    current = load(storageKey, defaults);
    setEntry(current);
  }

  useEffect(() => {
    if (entry.changed && entry.key) writeOpen(entry.key, entry.open);
  }, [entry]);

  const setOpen = useCallback<Dispatch<SetStateAction<Set<string>>>>((action) => {
    setEntry((prev) => {
      const next = typeof action === "function" ? action(prev.open) : action;
      return next === prev.open ? prev : { key: prev.key, open: next, changed: true };
    });
  }, []);

  return [current.open, setOpen];
}

/**
 * Opens the sections that lead to the selected item, each at most once per selection. A tree's
 * data is refreshed often (a save, a sync); opening them on every refresh made a section the
 * person had closed, with the selected item inside, spring open again, and stay open once
 * remembered. Call it with the selected id (`null`: nothing selected, which also forgets the last
 * selection) and the keys that lead to it once the item is found; a key that only shows up when
 * more data arrives (a group the person belongs to) is still opened then, once.
 */
export function useRevealSelected(
  setOpen: Dispatch<SetStateAction<Set<string>>>,
): (selectedId: string | null, keys: Iterable<string>) => void {
  const revealed = useRef<{ id: string | null; keys: Set<string> }>({ id: null, keys: new Set() });
  return useCallback(
    (selectedId: string | null, keys: Iterable<string>) => {
      const memory = revealed.current;
      if (memory.id !== selectedId) {
        memory.id = selectedId;
        memory.keys = new Set();
      }
      if (!selectedId) return;
      const fresh = [...keys].filter((key) => !memory.keys.has(key));
      if (fresh.length === 0) return;
      fresh.forEach((key) => memory.keys.add(key));
      setOpen((current) => {
        if (fresh.every((key) => current.has(key))) return current;
        const next = new Set(current);
        fresh.forEach((key) => next.add(key));
        return next;
      });
    },
    [setOpen],
  );
}
