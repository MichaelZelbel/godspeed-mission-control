// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { WAIT } from "@/test/wait-limits";
import { SidebarProvider } from "@/components/ui/sidebar";

// #1182: an add-on that answers `pages` gets its own entry; without one the menu is as it was.
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: "premium", signOut: async () => false }) }));
vi.mock("@/hooks/useProfileSummary", () => ({ useProfileSummary: () => ({ completeness: 50 }) }));
vi.mock("@/hooks/useReviewQueue", () => ({ useReviewQueueCount: () => 0 }));
vi.mock("@/components/settings/CreditsDisplay", () => ({ CreditsDisplay: () => null }));
vi.mock("@/components/subscription/PremiumBadge", () => ({ PremiumBadge: () => null }));

async function renderSidebar(addons: unknown[]) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }));
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ addons }) }));
  const { DashboardSidebar } = await import("./DashboardSidebar");
  render(<MemoryRouter initialEntries={["/dashboard"]}><SidebarProvider><DashboardSidebar /></SidebarProvider></MemoryRouter>);
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("An add-on's menu entry", () => {
  it("shows the entry and its pages while the add-on has pages", async () => {
    const addons = [{ id: "wingman", name: "the Wingman", pages: { title: "Dating", icon: "heart", pages: [{ id: "profile", title: "Profile" }, { id: "dates", title: "Dates" }] } }];
    await renderSidebar(addons);
    const entry = await screen.findByRole("link", { name: "Dating" }, WAIT);
    expect(entry).toHaveAttribute("href", "/dashboard/addons/wingman/profile");
    expect(entry).toHaveAttribute("title", "Dating");
    expect(screen.getByText("System").compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(screen.getByRole("link", { name: /My Profile/ }).compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(screen.getByRole("link", { name: "2. Dates" })).toHaveAttribute("href", "/dashboard/addons/wingman/dates");
    addons.length = 0;
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Dating" })).toBeNull(), WAIT);
    expect(screen.queryByRole("link", { name: "2. Dates" })).toBeNull();
  });
  it("refreshes when another tab changes the installed add-ons", async () => {
    const title = "A long add-on title ".repeat(10) + "with an ending";
    const addons = [{ id: "wingman", pages: { title, pages: [{ id: "profile", title: "Profile" }] } }];
    await renderSidebar(addons);
    expect(await screen.findByRole("link", { name: title }, WAIT)).toHaveAttribute("title", title);
    addons.length = 0;
    fireEvent(window, new StorageEvent("storage", { key: "godspeed:addons-changed", newValue: "changed" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: title })).toBeNull(), WAIT);
  });
  it("adds nothing for an add-on without pages", async () => {
    await renderSidebar([{ id: "video", name: "the video add-on" }, { id: "wingman", name: "the Wingman", pagesError: "No pages." }]);
    await waitFor(() => expect(screen.getByRole("link", { name: "Notes" })).toBeInTheDocument(), WAIT);
    expect(screen.queryByRole("link", { name: /video|Wingman|Dating/i })).toBeNull();
  });
});
