// @vitest-environment jsdom
// 28 December 2026: Back on a person's document threw away what was written, and the three fields
// had no names for a screen reader.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { PersonDocuments } from "./PersonDocuments";
import { WAIT } from "@/test/wait-limits";

const state = vi.hoisted(() => ({ updates: [] as any[], failUpdate: false }));
const doc = { id: "d1", user_id: "owner", person_id: "p1", title: "Holiday", content: "Likes the sea.", doc_type: "journal", memory_type: "short_term", embedding_updated_at: null, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z" };

vi.mock("@/integrations/supabase/client", () => {
  const from = () => {
    let table: any = { data: [doc], error: null };
    const chain: any = new Proxy({}, {
      get: (_t, property) => {
        if (property === "then") return (resolve: any, reject: any) => Promise.resolve(table).then(resolve, reject);
        if (property === "update") return (value: any) => { state.updates.push(value); table = { data: null, error: state.failUpdate ? { message: "Disk full" } : null }; return chain; };
        return () => chain;
      },
    });
    return chain;
  };
  return { supabase: { from, auth: { getUser: async () => ({ data: { user: { id: "owner" } } }) }, functions: { invoke: vi.fn(async () => ({ error: null })) } } };
});

afterEach(() => { cleanup(); state.updates = []; state.failUpdate = false; });

const openDoc = async () => {
  render(<PersonDocuments personId="p1" personName="Ben" />);
  fireEvent.click(await screen.findByRole("button", { name: /Holiday/ }, WAIT));
  return screen.findByLabelText("Content", undefined, WAIT);
};

describe("a person's documents", { timeout: 30_000 }, () => {
  it("names its three fields", async () => {
    await openDoc();
    expect(screen.getByLabelText("Title")).toHaveValue("Holiday");
    expect(screen.getByLabelText("Content")).toHaveValue("Likes the sea.");
    expect(screen.getByRole("combobox", { name: "Type" })).toBeVisible();
  });

  it("saves what was written when Back is pressed", async () => {
    const content = await openDoc();
    fireEvent.change(content, { target: { value: "Likes the sea. Afraid of boats." } });
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    await waitFor(() => expect(state.updates).toEqual([{ title: "Holiday", content: "Likes the sea. Afraid of boats.", doc_type: "journal" }]), WAIT);
    await waitFor(() => expect(screen.queryByLabelText("Content")).toBeNull(), WAIT);
  });

  it("does not save, and does not ask, when nothing was written", async () => {
    await openDoc();
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    await waitFor(() => expect(screen.queryByLabelText("Content")).toBeNull(), WAIT);
    expect(state.updates).toEqual([]);
  });

  it("stays on the page with the words in it when saving on Back fails", async () => {
    state.failUpdate = true;
    const content = await openDoc();
    fireEvent.change(content, { target: { value: "Words that must not vanish." } });
    fireEvent.click(screen.getByRole("button", { name: /Back/ }));
    await waitFor(() => expect(state.updates.length).toBe(1), WAIT);
    await waitFor(() => expect(screen.getByRole("button", { name: /Save/ })).toBeEnabled(), WAIT);
    expect(screen.getByLabelText("Content")).toHaveValue("Words that must not vanish.");
  });
});
