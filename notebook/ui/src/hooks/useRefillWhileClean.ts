import { useCallback, useEffect, useRef, useState } from "react";

// A FORM THAT FILLS ITSELF FROM A STORED THING, AND NEVER OVER WHAT THE PERSON TYPED.
// Until 28 December 2026 several screens refilled their fields every time the stored copy was read
// again (the page being shown again, a sync, the assistant changing the file): twenty seconds of typing
// vanished without a word. Now the form is refilled only while it still equals what it was last filled
// with. When the stored copy changes under typed words, the words stay, `changedMeanwhile` turns
// true, and `base` is still the copy the words were written against, so saving can send its hash and
// the server refuses to overwrite the other change.
//
//   source   the stored thing (undefined while it loads)
//   make     turns it into the form's own values
//   draft    the form's values; null until the first fill
//   commit   put values in as the new clean state (after a save)
export function useRefillWhileClean<S, D>(source: S | undefined, make: (source: S) => D) {
  const [draft, setDraftState] = useState<D | null>(null);
  const [base, setBase] = useState<S | undefined>(undefined);
  const clean = useRef<string | null>(null);
  const draftRef = useRef<D | null>(null);
  draftRef.current = draft;
  useEffect(() => {
    if (source === undefined) return;
    const now = draftRef.current;
    if (now !== null && JSON.stringify(now) !== clean.current) return; // typed on: keep it
    const next = make(source);
    clean.current = JSON.stringify(next);
    setBase(source);
    setDraftState(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);
  const setDraft = useCallback((next: D | ((previous: D) => D)) => {
    setDraftState((previous) => (typeof next === "function" ? (next as (p: D) => D)(previous as D) : next));
  }, []);
  const commit = useCallback((next: D) => {
    clean.current = JSON.stringify(next);
    setDraftState(next);
  }, []);
  const dirty = draft !== null && JSON.stringify(draft) !== clean.current;
  return { draft, setDraft, commit, base, dirty, changedMeanwhile: dirty && source !== undefined && source !== base };
}
