// @vitest-environment jsdom
// #1220: on a phone the menu is a sheet that keeps focus inside itself. A menu entry's tooltip is mounted on
// focus and removed on blur, inside the entry's own list item, and the sheet takes that removal for a lost
// focus and puts focus on itself: Tab then went from "Dashboard" to the sheet and back, and no other entry,
// an add-on's included, could be reached by keyboard.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { WAIT } from "@/test/wait-limits";
import { SidebarProvider } from "@/components/ui/sidebar";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: "premium", signOut: async () => false }) }));
vi.mock("@/hooks/useProfileSummary", () => ({ useProfileSummary: () => ({ completeness: 50 }) }));
vi.mock("@/hooks/useReviewQueue", () => ({ useReviewQueueCount: () => 0 }));
vi.mock("@/components/settings/CreditsDisplay", () => ({ CreditsDisplay: () => null }));
vi.mock("@/components/subscription/PremiumBadge", () => ({ PremiumBadge: () => null }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("The phone menu by keyboard", () => {
  it("moving focus from one menu entry to the next removes nothing from the menu, so the sheet does not take the focus", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }));
    vi.stubGlobal("innerWidth", 375);
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ addons: [{ id: "wingman", pages: { title: "Dating", icon: "heart", pages: [{ id: "profile", title: "Profile" }] } }] }) }));
    const { DashboardSidebar } = await import("./DashboardSidebar");
    const { useSidebar } = await import("@/components/ui/sidebar");
    function Open() { const { setOpenMobile } = useSidebar(); return <button onClick={() => setOpenMobile(true)}>open</button>; }
    render(<MemoryRouter initialEntries={["/dashboard"]}><SidebarProvider><Open /><DashboardSidebar /></SidebarProvider></MemoryRouter>);
    act(() => screen.getByText("open").click());
    const dialog = await screen.findByRole("dialog", undefined, WAIT);
    const goals = await screen.findByRole("link", { name: "Goals" }, WAIT), notes = screen.getByRole("link", { name: "Notes" });
    expect(await screen.findByRole("link", { name: "Dating" }, WAIT)).toBeInTheDocument();
    const removed: string[] = [];
    const watch = new MutationObserver(records => { for (const r of records) for (const n of r.removedNodes) removed.push((n as Element).outerHTML?.slice(0, 60) || String(n.nodeName)); });
    watch.observe(dialog, { childList: true, subtree: true });
    act(() => goals.focus());
    await new Promise(r => setTimeout(r, 50));
    act(() => notes.focus());
    await new Promise(r => setTimeout(r, 50));
    watch.disconnect();
    expect(removed).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(notes), WAIT);
  });
});
