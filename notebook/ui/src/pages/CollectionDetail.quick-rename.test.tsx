// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import CollectionDetail from "./CollectionDetail";
import { WAIT } from "@/test/wait-limits";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

const { db, gate } = vi.hoisted(() => ({
  db: { item: null as any, writes: [] as string[] },
  gate: { release: null as null | (() => void), hold: null as null | Promise<void> },
}));
const collection = {
  id: "c1", user_id: "owner", name: "Things", slug: "things", icon: "📚", description: "", visibility: "private",
  field_schema: [{ key: "name", label: "Name", type: "text", primary: true }, { key: "note", label: "Note", type: "text" }],
  agent_instructions: null, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
};
const base = { id: "i1", user_id: "owner", collection_id: "c1", folder_id: null, is_trashed: false, is_favorite: false, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" };

function queryFor(table: string) {
  let update: Record<string, any> | null = null;
  const rows = () => table === "collections" ? [collection] : table === "collection_items" ? [db.item] : [];
  const query: Record<string, any> = {
    select: () => proxy, eq: () => proxy,
    update: (value: Record<string, any>) => { update = value; return proxy; },
    maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
    single: async () => {
      if (update) {
        const written = update.data;
        db.writes.push(String(written?.name));
        if (gate.hold) { const wait = gate.hold; gate.hold = null; await wait; }
        db.item = { ...db.item, ...update, title: written?.name ?? db.item.title };
      }
      return { data: db.item, error: null };
    },
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows(), error: null, count: rows().length }).then(resolve),
  };
  const proxy: Record<string, any> = new Proxy(query, { get: (target, key) => (key in target ? target[key as string] : () => proxy) });
  return proxy;
}
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (table: string) => queryFor(table), rpc: async () => ({ data: [], error: null }) } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/components/SEOHead", () => ({ SEOHead: () => null }));
vi.mock("@/components/collections/CollectionChatPanel", () => ({ CollectionChatPanel: () => null }));
vi.mock("@/components/collections/CollectionItemsTree", () => ({ CollectionItemsTree: () => null }));
vi.mock("@/components/common/ConfirmDialog", () => ({ useConfirmDialog: () => [vi.fn(), null] }));

describe("renaming an item twice in quick succession", () => {
  afterEach(() => cleanup());

  it("keeps the second name in the form and saves it, instead of putting the first name back", async () => {
    db.item = { ...base, title: "Old", data: { name: "Old", note: "keep" } };
    db.writes = [];
    gate.hold = new Promise<void>((resolve) => { gate.release = resolve; });
    render(
      <MemoryRouter initialEntries={["/collections/things/i1"]}>
        <Routes><Route path="/collections/:slug/:itemId" element={<CollectionDetail />} /></Routes>
      </MemoryRouter>,
    );
    const name = await screen.findByLabelText(/Name/, undefined, WAIT);
    fireEvent.change(name, { target: { value: "First" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(db.writes).toEqual(["First"]), WAIT);
    fireEvent.change(name, { target: { value: "Second" } });
    fireEvent.click(screen.getByRole("button", { name: /Sav/ }));
    gate.release!();
    await waitFor(() => expect(db.item.data.name).toBe("First"), WAIT);
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.getByLabelText(/Name/)).toHaveValue("Second");
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(db.item.data.name).toBe("Second"), WAIT);
    expect(db.item.data.note).toBe("keep");
  });
});
