// @vitest-environment jsdom
// "Import from a note" on a person's page: reading one chosen note proposes facts and writes
// nothing, a value that disagrees with one on the profile starts unticked and says what it would
// replace, Save sends only what is ticked, Cancel sends nothing, and a save the server refuses as
// stale drops the proposals instead of offering the same stale selection again.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ImportFactsFromNote } from "./ImportFactsFromNote";
import { WAIT } from "@/test/wait-limits";

// The server's own sentence for a note that changed since the preview (core/note-facts.mjs
// NOTE_CHANGED); the dialog shows what the server sent, so the test sends it the same way.
const NOTE_CHANGED = "This note changed since these facts were proposed. Preview it again before saving.";

const PREVIEW = {
  note: { id: "note-1", title: "Coffee with Ada", fingerprint: "fingerprint-1" },
  person: { id: "ada", name: "Ada Fictionalsson" },
  left_out: 1,
  facts: [
    {
      key: "fact-handle", label: "Mastodon", value: "https://example.invalid/@adafictional", attribute: "social-handle",
      category_slug: "communication", evidence_quote: "Her mastodon is https://example.invalid/@adafictional",
      conflict: false, existing: [],
    },
    {
      key: "fact-employer", label: "Employer", value: "Fictional Labs", attribute: "employer",
      category_slug: "professional", evidence_quote: "Ada is a staff engineer at Fictional Labs now.",
      conflict: true,
      existing: [{ claim_id: "claim-old", claim_hash: "hash-old", value: "Fictional Ferries", label: "Employer", valid_from: null }],
    },
  ],
};

const state = vi.hoisted(() => ({ connected: true }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
const invoke = vi.hoisted(() => vi.fn(async (name: string, _options?: { body?: unknown }): Promise<{ data: unknown; error: unknown }> =>
  name === "preview-note-facts" ? { data: PREVIEW, error: null } : { data: { saved: 1, replaced: 0, already_recorded: 0 }, error: null }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke }, from: () => ({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null }) }) }) }) },
}));
vi.mock("@/hooks/useAICredits", () => ({
  useAICredits: () => ({ providerConfigured: state.connected, aiAvailability: state.connected ? "ready" : "none" }),
}));
vi.mock("@/hooks/useFacts", () => ({ invalidateFactViews: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/hooks/usePeopleSync", () => ({ usePeopleSync: () => ({ triggerPeopleSync: vi.fn() }) }));
vi.mock("@/lib/toast", () => ({ showToast: toast }));
vi.mock("react-router-dom", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a href="#settings">{children}</a> }));

const NOTES = [{ id: "note-1", title: "Coffee with Ada" }, { id: "note-2", title: "Harbour walk" }];
const open = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ImportFactsFromNote contactId="ada" contactName="Ada Fictionalsson" relatedNotes={NOTES} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Import from a note" }));
};
const readNote = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Coffee with Ada" }));
  fireEvent.click(screen.getByRole("button", { name: "Read this note" }));
  return screen.findByRole("checkbox", { name: "Add Mastodon: https://example.invalid/@adafictional" }, WAIT);
};
const addition = () => screen.getByRole("checkbox", { name: "Add Mastodon: https://example.invalid/@adafictional" });
const replacement = () => screen.getByRole("checkbox", { name: "Replace Fictional Ferries with Fictional Labs" });
const bodies = (name: string) => invoke.mock.calls.filter((call) => call[0] === name).map((call) => (call[1] as any).body);

afterEach(() => {
  cleanup();
  invoke.mockClear();
  state.connected = true;
  for (const fn of Object.values(toast)) fn.mockClear();
});

describe("Import from a note", () => {
  it("reads only the chosen note, shows its words, and keeps a disagreement unticked", async () => {
    open();
    expect(invoke).not.toHaveBeenCalled();
    await readNote();
    expect(bodies("preview-note-facts")).toEqual([{ contact_id: "ada", note_id: "note-1" }]);
    // A new fact is ticked; the one that disagrees with a value on the profile is not, and says so.
    expect(addition()).toBeChecked();
    expect(replacement()).not.toBeChecked();
    expect(screen.getByText("Replace the current value: Fictional Ferries")).toBeInTheDocument();
    // The note's own words sit under each proposal.
    expect(screen.getByText("Ada is a staff engineer at Fictional Labs now.")).toBeInTheDocument();
    // Left out counts what is already known and what was set aside before, and says both.
    expect(screen.getByText(/1 left out as already known or set aside before/)).toBeInTheDocument();
    // Reading saves nothing.
    expect(bodies("import-note-facts")).toEqual([]);
    expect(screen.getByRole("button", { name: "Save 1 fact" })).toBeEnabled();
  });

  it("saves only what is ticked, with the note it came from", async () => {
    open();
    await readNote();
    fireEvent.click(screen.getByRole("button", { name: "Save 1 fact" }));
    await waitFor(() => expect(bodies("import-note-facts")).toHaveLength(1), WAIT);
    expect(bodies("import-note-facts")[0]).toEqual({
      contact_id: "ada", note_id: "note-1", note_fingerprint: "fingerprint-1",
      facts: [{ key: "fact-handle", label: "Mastodon", value: "https://example.invalid/@adafictional", attribute: "social-handle",
        category_slug: "communication", evidence_quote: "Her mastodon is https://example.invalid/@adafictional", replaces: [] }],
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalled(), WAIT);
  });

  it("sends a replacement only once it is ticked, and names the value it replaces", async () => {
    open();
    await readNote();
    fireEvent.click(replacement());
    await waitFor(() => expect(replacement()).toBeChecked(), WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Save 2 facts" }));
    await waitFor(() => expect(bodies("import-note-facts")).toHaveLength(1), WAIT);
    const sent = bodies("import-note-facts")[0].facts;
    expect(sent.map((fact: any) => fact.attribute)).toEqual(["social-handle", "employer"]);
    expect(sent[1].replaces).toEqual([{ claim_id: "claim-old", claim_hash: "hash-old" }]);
  });

  it("saves nothing when the dialog is cancelled", async () => {
    open();
    await readNote();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull(), WAIT);
    expect(bodies("import-note-facts")).toEqual([]);
  });

  it("drops the proposals when the server refuses the save as stale", async () => {
    open();
    await readNote();
    invoke.mockImplementationOnce(async () => ({
      data: null,
      error: { message: "non-2xx", context: new Response(JSON.stringify({ error: NOTE_CHANGED, code: "CONFLICT" }), { status: 409 }) },
    }));
    fireEvent.click(screen.getByRole("button", { name: "Save 1 fact" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(NOTE_CHANGED), WAIT);
    // Nothing is left ticked, so the same stale selection cannot be sent again.
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Save 0 facts" })).toBeDisabled();
    expect(bodies("import-note-facts")).toHaveLength(1);
  });

  it("drops a read that lands after the dialog was closed and opened again", async () => {
    open();
    // The first read never answers until the test releases it, after the dialog was closed.
    let release: (value: { data: unknown; error: unknown }) => void = () => {};
    invoke.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Coffee with Ada" }));
    fireEvent.click(screen.getByRole("button", { name: "Read this note" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1), WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Import from a note" }));
    // Cancelling gave up on that read, so the reopened dialog is usable again: picking a note and
    // reading it works, where before the picker stayed disabled for as long as the page lived.
    const second = screen.getByRole("button", { name: "Harbour walk" });
    expect(second).toBeEnabled();
    fireEvent.click(second);
    fireEvent.click(screen.getByRole("button", { name: "Read this note" }));
    await waitFor(() => expect(bodies("preview-note-facts")).toHaveLength(2), WAIT);
    expect(bodies("preview-note-facts")[1]).toEqual({ contact_id: "ada", note_id: "note-2" });
    // The first read answers while the second is still in flight: its proposals belong to a read
    // the dialog gave up on, so they never appear.
    release({ data: { ...PREVIEW, facts: [{ ...PREVIEW.facts[0], key: "stale-fact", value: "https://example.invalid/@stale" }] }, error: null });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("checkbox", { name: /@stale/ })).toBeNull();
    // The second read's own proposals are there, so the abandoned one did not take it down with it.
    expect(addition()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save 1 fact" })).toBeEnabled();
  });

  it("will not switch notes while a read is in flight, and ignores the answer once it did", async () => {
    open();
    let release: (value: { data: unknown; error: unknown }) => void = () => {};
    invoke.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Coffee with Ada" }));
    fireEvent.click(screen.getByRole("button", { name: "Read this note" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Harbour walk" })).toBeDisabled(), WAIT);
    release({ data: PREVIEW, error: null });
    await screen.findByRole("checkbox", { name: "Add Mastodon: https://example.invalid/@adafictional" }, WAIT);
    expect(screen.getByRole("button", { name: "Harbour walk" })).toBeEnabled();
  });

  it("says so when only the first part of a long note was read", async () => {
    invoke.mockImplementationOnce(async () => ({ data: { ...PREVIEW, note: { ...PREVIEW.note, truncated: true } }, error: null }));
    open();
    await readNote();
    expect(screen.getByText("This note is long, so only its first 20,000 characters were read.")).toBeInTheDocument();
  });

  it("explains itself and reads nothing while no AI is connected", async () => {
    state.connected = false;
    open();
    fireEvent.click(screen.getByRole("button", { name: "Coffee with Ada" }));
    expect(await screen.findByRole("status", {}, WAIT)).toHaveTextContent("No AI is connected yet");
    expect(screen.getByRole("button", { name: "Read this note" })).toBeDisabled();
    expect(invoke).not.toHaveBeenCalled();
  });
});
