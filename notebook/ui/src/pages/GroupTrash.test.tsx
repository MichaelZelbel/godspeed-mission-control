// @vitest-environment jsdom
// 28 December 2026: "Move group to trash" had no way back. The message now has Undo, and Groups has
// a Trash list with a button to bring a group back.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { createFakeSupabase, filterValue, type RecordedQuery } from "@/test/fake-supabase";
import Groups from "./Groups";
import GroupDetail from "./GroupDetail";
import { WAIT } from "@/test/wait-limits";

const { fake, toasts } = vi.hoisted(() => ({ fake: { current: null as any }, toasts: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({ get supabase() { return fake.current.client; } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" }, session: { access_token: "t", user: { id: "owner" } } }) }));
vi.mock("@/hooks/usePeopleSync", () => ({ usePeopleSync: () => ({ connection: null, triggerPeopleSync: vi.fn(), deleteEntityFile: vi.fn() }) }));
vi.mock("@/components/SEOHead", () => ({ SEOHead: () => null }));
vi.mock("@/components/groups/InitialMigrationCard", () => ({ InitialMigrationCard: () => null }));
vi.mock("sonner", async (importOriginal) => {
  const original: any = await importOriginal();
  return { ...original, toast: Object.assign((...args: any[]) => original.toast(...args), original.toast, toasts) };
});
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView ??= () => {};
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as any;

const GROUP = {
  id: "g1", user_id: "owner", slug: "fictional-club", name: "Fictional Club", description: null, purpose: null, type: "community", sensitivity: "normal",
  icon: null, color: null, template: null, stages: [], success_criteria: [], attributes_schema: [], parent_group_id: null,
  created_at: "2026-01-05T10:00:00.000Z", updated_at: "2026-01-05T10:00:00.000Z", is_trashed: false, archived_at: null,
};

function database(trashed: any[] = []) {
  return createFakeSupabase((q: RecordedQuery) => {
    if (q.table === "contact_groups" && q.op === "update") return { data: { ...GROUP, ...(q.payload as object) } };
    if (q.table === "contact_groups" && q.op === "select") {
      if (filterValue(q, "eq", "is_trashed") === true) return { data: trashed };
      if (filterValue(q, "eq", "id") === GROUP.id || filterValue(q, "eq", "slug") === GROUP.slug) return { data: GROUP };
      return { data: [GROUP] };
    }
    return undefined;
  });
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("a group moved to trash", { timeout: 30_000 }, () => {
  it("can be brought back from the message with Undo", async () => {
    fake.current = database();
    render(<QueryClientProvider client={client()}><MemoryRouter initialEntries={["/dashboard/groups/fictional-club"]}><Routes><Route path="/dashboard/groups/:slug" element={<GroupDetail />} /><Route path="/dashboard/groups" element={<p>Groups list</p>} /></Routes></MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Move group to trash" }, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Move to trash" }, WAIT));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Group moved to trash", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })), WAIT);
    expect(fake.current.queries.find((q: RecordedQuery) => q.op === "update")?.payload).toEqual({ is_trashed: true });
    const options = toasts.success.mock.calls.find((c) => c[0] === "Group moved to trash")![1];
    // The group's page is gone when Undo is pressed; the answer has to come all the same.
    expect(await screen.findByText("Groups list", undefined, WAIT)).toBeVisible();
    options.action.onClick();
    await waitFor(() => expect(fake.current.queries.filter((q: RecordedQuery) => q.op === "update").at(-1)?.payload).toEqual({ is_trashed: false, archived_at: null }), WAIT);
    await waitFor(() => expect(toasts.success.mock.calls.map((c) => c[0])).toContain("Group brought back"), WAIT);
  });

  it("is listed under Trash on Groups, with a button that brings it back", async () => {
    fake.current = database([{ ...GROUP, id: "g2", slug: "old-club", name: "Old Club", is_trashed: true }]);
    render(<QueryClientProvider client={client()}><MemoryRouter><Groups /></MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("radio", { name: "Trash" }, WAIT));
    expect(await screen.findByText("Old Club", undefined, WAIT)).toBeVisible();
    expect(screen.queryByText("Fictional Club")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Bring back Old Club" }));
    await waitFor(() => expect(fake.current.queries.find((q: RecordedQuery) => q.op === "update")?.payload).toEqual({ is_trashed: false, archived_at: null }), WAIT);
    expect(fake.current.queries.find((q: RecordedQuery) => q.op === "update")?.filters).toContainEqual(["eq", "id", "g2"]);
  });
});
