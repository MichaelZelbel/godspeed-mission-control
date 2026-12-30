// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { WAIT } from "@/test/wait-limits";

// #1735: an add-on added by its address is one entry in the command palette, and it opens only /addons/<id>/.
const opened = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/addon-pages", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/addon-pages")>()), openAddonLink: (id: string) => { opened.push(id); } }));
vi.mock("@/hooks/useNotes", () => ({ useNotes: () => ({ data: [] }), useCreateNote: () => ({ mutateAsync: async () => ({}) }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: [] }) }));
vi.mock("next-themes", () => ({ useTheme: () => ({ theme: "light", setTheme: () => {} }) }));

async function openPalette(addons: unknown[]) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ addons }) }));
  const { CommandPalette } = await import("./CommandPalette");
  render(<MemoryRouter><CommandPalette /></MemoryRouter>);
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); opened.length = 0; });

describe("An add-on added by its address in the command palette", () => {
  it("shows one entry with its page's title and opens only its own page", async () => {
    await openPalette([{ id: "someone--shop", name: "Shop", byAddress: true, installed: true, page: { title: "Shop of Someone", path: "https://evil.example/x" } }]);
    const entry = await screen.findByText("Shop of Someone", undefined, WAIT);
    expect(screen.getAllByText("Shop of Someone")).toHaveLength(1);
    fireEvent.click(entry);
    await waitFor(() => expect(opened).toEqual(["someone--shop"]), WAIT);
  });
  it("shows a hostile title as plain text and never an add-on of the list twice", async () => {
    await openPalette([
      { id: "acme--evil", byAddress: true, installed: true, page: { title: "<b>Evil</b>\u202Egnp\u0000" + "x".repeat(300) } },
      { id: "demo", name: "the Demo", installed: true, page: { title: "Demo page", path: "/addons/demo/" } },
    ]);
    const entry = await screen.findByText(/Evil/, undefined, WAIT);
    expect(entry.textContent).not.toMatch(/[<>\u202e\u0000]/);
    expect([...entry.textContent!].length).toBeLessThanOrEqual(80);
    expect(screen.queryByText(/Demo page|the Demo/)).toBeNull();
  });
  it("is gone when the add-on is gone", async () => {
    const addons = [{ id: "someone--shop", byAddress: true, installed: true, page: { title: "Shop of Someone" } }];
    await openPalette(addons);
    await screen.findByText("Shop of Someone", undefined, WAIT);
    addons.length = 0;
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText("Shop of Someone")).toBeNull(), WAIT);
  });
});
