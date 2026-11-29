// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { WAIT } from "@/test/wait-limits";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";

// #1182: an add-on that answers `pages` gets its own entry; without one the menu is as it was.
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: "premium", signOut: async () => false }) }));
vi.mock("@/hooks/useProfileSummary", () => ({ useProfileSummary: () => ({ completeness: 50 }) }));
vi.mock("@/hooks/useReviewQueue", () => ({ useReviewQueueCount: () => 0 }));
vi.mock("@/components/settings/CreditsDisplay", () => ({ CreditsDisplay: () => null }));
vi.mock("@/components/subscription/PremiumBadge", () => ({ PremiumBadge: () => null }));

function CurrentRoute() {
  const navigate = useNavigate();
  return <><output>{useLocation().pathname}</output><button onClick={() => navigate(-1)}>Browser Back</button></>;
}

async function renderSidebar(addons: unknown[], mobile = false) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: mobile, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }));
  if (mobile) vi.stubGlobal("innerWidth", 375);
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ addons }) }));
  const { DashboardSidebar } = await import("./DashboardSidebar");
  render(<MemoryRouter initialEntries={["/dashboard"]}><SidebarProvider><SidebarTrigger /><DashboardSidebar /><CurrentRoute /></SidebarProvider></MemoryRouter>);
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("An add-on's menu entry", () => {
  it("shows the entry and its pages while the add-on has pages", async () => {
    const addons = [{ id: "wingman", name: "the Wingman", pages: { title: "Dating", icon: "heart", pages: [{ id: "profile", title: "Profile" }, { id: "dates", title: "Dates" }] } }];
    await renderSidebar(addons);
    const entry = await screen.findByRole("link", { name: "Dating" }, WAIT);
    expect(entry).toHaveAttribute("href", "/dashboard/addons/wingman/profile");
    expect(entry).toHaveAttribute("title", "Dating");
    expect(screen.getByText("System").compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: "Dates" })).toHaveAttribute("href", "/dashboard/addons/wingman/dates");
    addons.length = 0;
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Dating" })).toBeNull(), WAIT);
    expect(screen.queryByRole("link", { name: "Dates" })).toBeNull();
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

it("closes the phone sidebar on parent, child and same-page navigation", async () => {
  await renderSidebar([{ id: "wingman", pages: { title: "Dating", pages: [
    { id: "profile", title: "Profile" }, { id: "dates", title: "Dates" },
  ] } }], true);
  for (const [name, path] of [["Dating", "profile"], ["Dates", "dates"], ["Dates", "dates"]]) {
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    fireEvent.click(await screen.findByRole("link", { name }, WAIT));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("/dashboard/addons/wingman/" + path)).toBeVisible();
  }
});

it("clears the phone sidebar on Notes navigation and browser Back", async () => {
  await renderSidebar([], true);
  const back = screen.getByRole("button", { name: "Browser Back" });
  fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
  fireEvent.click(await screen.findByRole("link", { name: "Notes" }, WAIT));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("/dashboard/notes")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
  expect(screen.getByRole("dialog")).toBeVisible();
  fireEvent.click(back);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("/dashboard")).toBeVisible();
});
