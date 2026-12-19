// @vitest-environment jsdom
// The fields of a person's page while it is being edited can be found by their
// labels (#756): the New topic box, the Notes box and the box next to Facts.
// Clicking the visible New topic label puts the cursor in its box.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { ContactProfileTab } from "./ContactProfileTab";
import { ContactTopicsPanel } from "./ContactTopicsPanel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { groupSlots, type ProfileFact } from "@/hooks/useFacts";
import type { ContactTopic } from "@/lib/contact-topics";
import { clickLabel } from "@/test/label-click";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" }, session: { user: { id: "owner" } } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/hooks/useContactProfile", () => ({
  useContactProfile: () => ({ categories: [], isLoading: false, upsertCategory: { mutate: vi.fn() }, deleteCategory: { mutate: vi.fn() } }),
}));
const profile = vi.hoisted(() => ({ facts: [] as ProfileFact[], topics: [] as ContactTopic[] }));
vi.mock("@/hooks/useFacts", async (original) => ({
  ...(await original<typeof import("@/hooks/useFacts")>()),
  useFacts: () => ({ facts: profile.facts, isLoading: false, actions: {}, addFact: { mutateAsync: vi.fn() } }),
}));
vi.mock("@/hooks/useContactTopics", () => ({
  useContactTopics: () => ({ data: profile.topics, isPending: false, isError: false, online: true, refetch: vi.fn() }),
  useContactTopicCommand: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("@/components/people/RelationshipsSection", () => ({ RelationshipsSection: () => null }));
vi.mock("@/components/people/LifeEventsStrip", () => ({ LifeEventsStrip: () => null }));

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><TooltipProvider>{node}</TooltipProvider></MemoryRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  profile.facts = [];
  profile.topics = [];
});

function row(patch: Partial<ProfileFact>): ProfileFact {
  return {
    claim_id: "one", user_id: "owner", subject_type: "contact", subject_id: "ada", contact_id: "ada",
    attribute: "full-name", label: "Full name", value: "Fictional Ada Example",
    valid_from: null, valid_to: null, is_current: true, confidence: "certain",
    cardinality: "one", origin: "imported", rank: null, evidence_quote: null, source_type: "file",
    source_id: null, review_by: null, created_at: "2026-01-01", updated_at: "2026-01-01",
    slot_id: "full-name", category_slug: "identity", category_name: "Identity & Basics",
    visibility_scope: "all", is_pinned: true, show_to_agent: true, has_conflict: true,
    ...patch,
  };
}

it("shows basics and links once, without an empty notes card", () => {
  profile.facts = [
    row({}),
    row({ claim_id: "two", source_type: "note", source_id: "linked" }),
    row({ claim_id: "three", attribute: "website", slot_id: "website", label: "Website",
      value: "https://example.test/Case", category_slug: "digital", category_name: "Digital Life", is_pinned: false }),
  ];
  profile.topics = [{
    id: "topic", user_id: "owner", contact_id: "ada", title: "Plan the museum visit",
    mode: "one_off", priority: "normal", status: "active", version: 1,
    last_discussed_at: null, completed_at: null, archived_at: null,
    created_at: "2026-01-01", updated_at: "2026-01-01",
  }];
  wrap(<><ContactTopicsPanel contactId="ada" contactName="Fictional Ada" /><ContactProfileTab contactId="ada" contactName="Fictional Ada" /></>);
  expect(screen.getAllByText("Fictional Ada Example")).toHaveLength(1);
  expect(screen.queryByText("Two answers")).not.toBeInTheDocument();
  expect(screen.queryByText("No notes yet.")).not.toBeInTheDocument();
  expect(screen.getByText("Links")).toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: "https://example.test/Case" })).toHaveLength(1);
  expect(screen.queryByText("Digital Life")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Open linked note" })).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Discussed: Plan the museum visit" })).toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: /filter fields/i }), { target: { value: "Digital Life" } });
  expect(screen.getByText("Digital Life")).toBeInTheDocument();
  expect(screen.getAllByRole("link", { name: "https://example.test/Case" })).toHaveLength(1);
});

it("retains distinct current answers and separately dated history", () => {
  const [slot] = groupSlots([
    row({}), row({ claim_id: "two", value: " fictional ada example " }),
    row({ claim_id: "three", value: "Fictional Ada Other" }),
    row({ claim_id: "four", is_current: false, valid_to: "2025-01-01" }),
    row({ claim_id: "five", is_current: false, valid_to: "2024-01-01" }),
  ]);
  expect(slot.current.map((fact) => fact.claim_id)).toEqual(["one", "three"]);
  expect(slot.current[0].supportingFacts?.map((fact) => fact.claim_id)).toEqual(["two"]);
  expect(slot.hasConflict).toBe(true);
  expect(slot.history.map((fact) => fact.claim_id)).toEqual(["four", "five"]);
});

describe("a person's page, being edited", () => {
  it("names the Notes box by its visible label and the box next to Facts by what it is for", () => {
    wrap(<ContactProfileTab contactId="ada" contactName="Fictional Ada" notes="Likes tea." isEditingNotes onChangeNotes={vi.fn()} />);

    const notes = screen.getByLabelText("Notes", { exact: true });
    expect(notes.tagName).toBe("TEXTAREA");
    expect(notes).toHaveValue("Likes tea.");
    // Its name comes from the label, not only the placeholder.
    expect((notes as HTMLTextAreaElement).labels?.[0]).toHaveTextContent(/^Notes$/);
    clickLabel((notes as HTMLTextAreaElement).labels![0]);
    expect(document.activeElement).toBe(notes);

    expect(screen.getByRole("heading", { name: "Facts" })).toBeInTheDocument();
    const fact = screen.getByLabelText("Add a fact", { exact: true });
    expect(fact.tagName).toBe("INPUT");
    expect(fact).toHaveAttribute("placeholder", "Add a fact…");
  });

  it("puts the cursor in the New topic box when its visible label is clicked", () => {
    wrap(<ContactTopicsPanel contactId="ada" contactName="Fictional Ada" />);

    const box = screen.getByLabelText("New topic", { exact: true });
    expect(box.tagName).toBe("INPUT");
    expect(box).toHaveAttribute("placeholder", "Add a topic...");
    const label = (box as HTMLInputElement).labels![0];
    expect(label).toHaveTextContent(/^New topic$/);
    expect(label).not.toHaveClass("sr-only");

    clickLabel(label);
    expect(document.activeElement).toBe(box);
  });
});
