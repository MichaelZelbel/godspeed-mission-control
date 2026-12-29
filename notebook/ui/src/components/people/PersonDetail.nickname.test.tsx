// @vitest-environment jsdom
// 28 December 2026: a nickname typed in the field, not yet added with the plus button, was dropped
// when the person pressed Save, and the page still said "Saved".
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { PersonDetail } from "./PersonDetail";
import { WAIT } from "@/test/wait-limits";

const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => {
  const chain: any = new Proxy({}, { get: (_t, prop) => prop === "then" ? (res: any) => Promise.resolve({ data: [], error: null }).then(res) : () => chain });
  return { supabase: { rpc: vi.fn(async () => ({ data: [], error: null })), from: () => chain, functions: { invoke: vi.fn(async () => ({ data: {}, error: null })) } } };
});
const { auth } = vi.hoisted(() => ({ auth: { user: { id: "owner" }, session: { access_token: "t", user: { id: "owner" } } } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => true, usePanesTogether: () => false }));
vi.mock("@/components/SEOHead", () => ({ SEOHead: () => null }));
vi.mock("@/hooks/usePeople", () => {
  const mutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false });
  return { useUpdatePerson: () => ({ mutate: update, mutateAsync: vi.fn(), isPending: false }), useDeletePerson: mutation, useToggleFavoritePerson: mutation, useTouchPersonViewed: mutation };
});
vi.mock("@/components/people/ContactProfileTab", () => ({ ContactProfileTab: () => null }));
vi.mock("@/components/people/MergePersonDialog", () => ({ MergePersonDialog: () => null }));
vi.mock("@/components/people/ConversationTab", () => ({ ConversationTab: () => null }));
vi.mock("@/components/people/ProfileHealthChip", () => ({ ProfileHealthChip: () => null }));
vi.mock("@/components/people/ContactTopicsPanel", () => ({ ContactTopicsPanel: () => null }));
vi.mock("@/components/people/PersonTimeline", () => ({ PersonTimeline: () => null }));
vi.mock("@/components/people/PersonDocuments", () => ({ PersonDocuments: () => null }));
vi.mock("@/components/people/PersonGroupsTab", () => ({ PersonGroupsTab: () => null }));
vi.mock("@/components/common/AiVisibilityButton", () => ({ AiVisibilityButton: () => null }));

afterEach(() => { cleanup(); update.mockClear(); });

function open() {
  const person: any = { id: "p1", name: "Maria Muster", aliases: ["Mia"] };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><PersonDetail person={person} people={[person]} onClose={() => {}} /></MemoryRouter></QueryClientProvider>);
}

describe("editing a person's nicknames", { timeout: 30_000 }, () => {
  it("saves a nickname that stands in the field when Save is pressed", async () => {
    open();
    fireEvent.click((await screen.findAllByRole("button", { name: /^Edit$/ }, WAIT))[0]);
    fireEvent.change(screen.getByLabelText("Add alias"), { target: { value: "Mimi" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0]).toMatchObject({ id: "p1", aliases: ["Mia", "Mimi"] });
  });

  it("does not add the same nickname twice", async () => {
    open();
    fireEvent.click((await screen.findAllByRole("button", { name: /^Edit$/ }, WAIT))[0]);
    fireEvent.change(screen.getByLabelText("Add alias"), { target: { value: "Mia" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(update.mock.calls[0][0].aliases).toEqual(["Mia"]);
  });
});
