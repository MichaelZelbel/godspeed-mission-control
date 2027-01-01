import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileText, Loader2, Download } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NoteSearchInput } from "@/components/profile/NoteSearchInput";
import { supabase } from "@/integrations/supabase/client";
import { useAICredits } from "@/hooks/useAICredits";
import { invalidateFactViews } from "@/hooks/useFacts";
import { showToast } from "@/lib/toast";
import { functionErrorMessage } from "@/lib/function-error";
import { usePeopleSync } from "@/hooks/usePeopleSync";
import {
  AI_CONNECTION_UNREADABLE_STATUS,
  AI_REFUSED,
  AI_STALLED,
  AI_UNREACHABLE,
  NO_AI_ANALYSIS,
} from "../../../../core/no-ai.mjs";

/**
 * "Import from a note" on a person's page: the owner picks one saved note,
 * Godspeed reads that note alone for what it says about this one person, and
 * nothing is written until they tick what to keep and press Save
 * (core/note-facts.mjs holds the reading, the checks and the writing).
 *
 * A value that disagrees with one already on the profile starts unticked and
 * says what it would replace, so a replacement is always the owner's own
 * choice. Looking changes nothing, and Cancel changes nothing.
 */

interface ExistingValue {
  claim_id: string;
  claim_hash: string;
  value: string;
  label: string;
  valid_from: string | null;
}

interface ProposedFact {
  key: string;
  label: string;
  value: string;
  attribute: string;
  category_slug: string | null;
  evidence_quote: string;
  conflict: boolean;
  existing: ExistingValue[];
}

interface Preview {
  note: { id: string; title: string | null; fingerprint: string; truncated?: boolean };
  person: { id: string; name: string };
  facts: ProposedFact[];
  left_out: number;
}

interface ImportFactsFromNoteProps {
  contactId: string;
  contactName: string;
  /** The notes already linked to this person, offered first. */
  relatedNotes?: Array<{ id: string; title: string | null }>;
}

const noteName = (title: string | null | undefined) => (title && title.trim()) || "Untitled";

export function ImportFactsFromNote({ contactId, contactName, relatedNotes = [] }: ImportFactsFromNoteProps) {
  const qc = useQueryClient();
  const { triggerPeopleSync } = usePeopleSync();
  const { providerConfigured, aiAvailability } = useAICredits();
  const [open, setOpen] = useState(false);
  const [noteId, setNoteId] = useState<string | null>(null);
  const [noteTitle, setNoteTitle] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  // Which read the dialog is waiting for. Picking another note, saving and closing all move it on,
  // so an answer for an earlier note (or for a person whose page was left) is dropped instead of
  // filling the dialog with proposals that belong to something else. Comparing the note id alone
  // would not do it: the same note picked again would accept the first, stale answer.
  const readRun = useRef(0);

  // The reason the reading cannot run, in the words every other AI action uses (core/no-ai.mjs).
  const noAI = providerConfigured
    ? null
    : aiAvailability === "refused"
      ? AI_REFUSED
      : aiAvailability === "unreachable"
        ? AI_UNREACHABLE
        : aiAvailability === "stalled"
          ? AI_STALLED
          : aiAvailability === "unreadable"
            ? AI_CONNECTION_UNREADABLE_STATUS
            : NO_AI_ANALYSIS;

  const reset = () => {
    // The read this dialog was waiting for is abandoned here, and its own `finally` will leave the
    // spinner alone because the run has moved on - so this clears it. Without it, cancelling while
    // a read was in flight left the picker disabled for good.
    readRun.current += 1;
    setReading(false);
    setNoteId(null);
    setNoteTitle(null);
    setPreview(null);
    setChosen({});
  };

  const close = (next: boolean) => {
    setOpen(next);
    if (!next) reset();
  };

  const pick = (id: string | null, title: string | null) => {
    readRun.current += 1;
    setNoteId(id);
    setNoteTitle(title);
    // A different note means different proposals; the old ones are dropped unsaved.
    setPreview(null);
    setChosen({});
  };

  const read = async () => {
    if (!noteId) return;
    const run = readRun.current;
    setReading(true);
    try {
      const { data, error } = await supabase.functions.invoke<Preview>("preview-note-facts", {
        body: { contact_id: contactId, note_id: noteId },
      });
      if (readRun.current !== run) return;
      if (error) throw new Error(await functionErrorMessage(error, "Could not read this note."));
      const result = data as Preview;
      setPreview(result);
      // A new value starts ticked; one that disagrees with a value already on the
      // profile starts unticked, because keeping it means replacing that value.
      setChosen(Object.fromEntries(result.facts.map((fact) => [fact.key, !fact.conflict])));
      if (result.facts.length === 0) {
        showToast.info(
          result.left_out > 0
            ? `Nothing new in this note: what it says about ${contactName} is already known or was set aside before.`
            : `This note says nothing durable about ${contactName}.`,
        );
      }
    } catch (err) {
      if (readRun.current === run) showToast.error(err instanceof Error ? err.message : "Could not read this note.");
    } finally {
      if (readRun.current === run) setReading(false);
    }
  };

  const selected = preview ? preview.facts.filter((fact) => chosen[fact.key]) : [];

  const save = async () => {
    // The preview's own person and note, never a stale one: the page remounts per person, and this
    // says so in one place rather than trusting that it always will.
    if (!preview || selected.length === 0 || preview.person.id !== contactId) return;
    readRun.current += 1;
    setSaving(true);
    try {
      const { data, error } = await supabase.functions.invoke<{ saved: number; replaced: number; already_recorded: number }>(
        "import-note-facts",
        {
          body: {
            contact_id: contactId,
            note_id: preview.note.id,
            note_fingerprint: preview.note.fingerprint,
            facts: selected.map((fact) => ({
              key: fact.key,
              label: fact.label,
              value: fact.value,
              attribute: fact.attribute,
              category_slug: fact.category_slug,
              evidence_quote: fact.evidence_quote,
              replaces: fact.existing.map((old) => ({ claim_id: old.claim_id, claim_hash: old.claim_hash })),
            })),
          },
        },
      );
      if (error) throw new Error(await functionErrorMessage(error, "The facts were not saved."));
      const result = data ?? { saved: 0, replaced: 0, already_recorded: 0 };
      invalidateFactViews(qc);
      triggerPeopleSync({ people: [contactId] });
      if (result.saved > 0) {
        showToast.success(
          `${result.saved} fact${result.saved === 1 ? "" : "s"} saved${result.replaced > 0 ? ` · ${result.replaced} previous value${result.replaced === 1 ? "" : "s"} moved to history` : ""}`,
        );
      } else {
        // A save sent twice, and a value marked "was wrong" since the preview, both land here.
        showToast.info(result.already_recorded > 0 ? "Already recorded" : "Nothing was saved.");
      }
      close(false);
    } catch (err) {
      // A note or a value that moved on since the preview saves nothing at all: the
      // proposals are dropped, so the next decision is made on what is there now.
      setPreview(null);
      setChosen({});
      showToast.error(err instanceof Error ? err.message : "The facts were not saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Download className="mr-2 h-3.5 w-3.5" />
        Import from a note
      </Button>

      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Import facts from a note</DialogTitle>
            <DialogDescription>
              One note is read for what it says about {contactName}. Nothing is saved until you choose it below.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
            {relatedNotes.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium">Notes linked to {contactName}</p>
                <div className="space-y-1">
                  {relatedNotes.map((note) => (
                    <button
                      key={note.id}
                      type="button"
                      aria-pressed={noteId === note.id}
                      disabled={reading || saving}
                      onClick={() => pick(note.id, note.title)}
                      className={`flex w-full items-center gap-2 rounded-md border p-2 text-left text-sm hover:bg-accent ${noteId === note.id ? "border-primary bg-accent" : ""}`}
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{noteName(note.title)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className={`space-y-2 ${reading || saving ? "pointer-events-none opacity-60" : ""}`}>
              <p className="text-sm font-medium">{relatedNotes.length > 0 ? "Or another note" : "Choose a note"}</p>
              <NoteSearchInput
                selectedNoteId={noteId && !relatedNotes.some((note) => note.id === noteId) ? noteId : null}
                selectedNoteTitle={noteTitle ?? undefined}
                onSelect={pick}
                placeholder="Search your notes..."
                searchLabel="Search notes to import from"
                clearLabel="Choose another note"
              />
            </div>

            {noAI && (
              <p role="status" className="text-sm text-muted-foreground">
                {noAI}{" "}
                <Link to="/dashboard/settings#connect-ai" className="underline text-primary">
                  Open Settings, Your AI
                </Link>
              </p>
            )}

            {preview && (
              <div className="space-y-2">
                <p className="text-sm font-medium">
                  From “{noteName(preview.note.title)}”
                  {preview.left_out > 0 && (
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      · {preview.left_out} left out as already known or set aside before
                    </span>
                  )}
                </p>
                {preview.note.truncated && (
                  <p role="status" className="text-xs text-muted-foreground">
                    This note is long, so only its first 20,000 characters were read.
                  </p>
                )}
                {preview.facts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing new to add from this note.</p>
                ) : (
                  <ul className="space-y-2">
                    {preview.facts.map((fact) => (
                      <li key={fact.key} className="rounded-lg border p-3">
                        <label className="flex items-start gap-2">
                          <Checkbox
                            className="mt-0.5"
                            checked={!!chosen[fact.key]}
                            onCheckedChange={(value) => setChosen((old) => ({ ...old, [fact.key]: value === true }))}
                            aria-label={
                              fact.conflict
                                ? `Replace ${fact.existing.map((old) => old.value).join(", ")} with ${fact.value}`
                                : `Add ${fact.label}: ${fact.value}`
                            }
                          />
                          <span className="min-w-0 space-y-1 text-sm">
                            <span className="block [overflow-wrap:anywhere]">
                              <span className="text-muted-foreground">{fact.label}: </span>
                              <span className="font-medium">{fact.value}</span>
                            </span>
                            {fact.conflict && (
                              <span className="block text-xs text-amber-700 dark:text-amber-500 [overflow-wrap:anywhere]">
                                Replace the current value: {fact.existing.map((old) => old.value).join(", ")}
                              </span>
                            )}
                            {/* The note's own words, shown as text: a note is data, never markup. */}
                            <span className="block border-l-2 border-muted pl-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                              {fact.evidence_quote}
                            </span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="ghost" onClick={() => close(false)} disabled={saving}>
              Cancel
            </Button>
            <Button variant="outline" onClick={read} disabled={!noteId || reading || saving || !!noAI}>
              {reading ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
              {preview ? "Read again" : "Read this note"}
            </Button>
            <Button onClick={save} disabled={selected.length === 0 || saving || reading}>
              {saving ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : null}
              Save {selected.length} fact{selected.length === 1 ? "" : "s"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
