// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import tailwindConfig from "../../../tailwind.config";
import { watchSidebarFit } from "@/lib/sidebar-fit";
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
  return render(<MemoryRouter initialEntries={["/dashboard"]}><SidebarProvider><SidebarTrigger /><DashboardSidebar /><CurrentRoute /></SidebarProvider></MemoryRouter>);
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
  it("shows Dating after Weekly Review and above System without scrolling at 1440 × 900", async () => {
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("innerHeight", 900);
    const { container } = await renderSidebar([{ id: "wingman", pages: { title: "Dating", icon: "heart", pages: [
      { id: "profile", title: "Profile" }, { id: "dates", title: "Dates" },
    ] } }]);
    const entry = await screen.findByRole("link", { name: "Dating" }, WAIT);
    const weekly = screen.getByRole("link", { name: "Weekly Review" });
    expect(weekly.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(entry.compareDocumentPosition(screen.getByText("System")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(entry.closest('[data-sidebar="group"]')?.previousElementSibling).toHaveAttribute("data-sidebar", "separator");

    const html = container.innerHTML;
    const stylesheet = resolve(__dirname, "../../index.css");
    const source = readFileSync(stylesheet, "utf8");
    const css = await postcss([tailwindcss({
      ...tailwindConfig, content: [{ raw: html, extension: "html" }],
    })]).process(source, { from: stylesheet });
    const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
    try {
      const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await tab.setContent(`<!doctype html><html class="dark"><style>${css.css}</style><body>${html}</body></html>`);
      await tab.addScriptTag({ content: `window.watchSidebarFit = ${watchSidebarFit.toString()};` });
      const geometry = await tab.getByRole("link", { name: "Dating", exact: true }).evaluate(async (link) => {
        const list = link.closest<HTMLElement>('[data-sidebar="content"]')!;
        const cue = document.querySelector<HTMLElement>("[data-sidebar-more]")!;
        (window as any).watchSidebarFit(list, cue);
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const entryRect = link.getBoundingClientRect();
        const listRect = list.getBoundingClientRect();
        const hit = document.elementFromPoint(entryRect.x + entryRect.width / 2, entryRect.y + entryRect.height / 2);
        return {
          scroll: list.scrollTop,
          fits: entryRect.top >= listRect.top && entryRect.bottom <= listRect.bottom && entryRect.bottom <= innerHeight,
          unobstructed: hit !== null && link.contains(hit),
        };
      });
      expect(geometry).toEqual({ scroll: 0, fits: true, unobstructed: true });
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("refreshes when another tab changes the installed add-ons", async () => {
    const title = "A long add-on title ".repeat(10) + "with an ending";
    const addons = [{ id: "wingman", pages: { title, pages: [{ id: "profile", title: "Profile" }] } }];
    await renderSidebar(addons);
    expect(await screen.findByRole("link", { name: title }, WAIT)).toHaveAttribute("title", title);
    addons.length = 0;
    fireEvent(window, new StorageEvent("storage", { key: "godspeed:addons-changed", newValue: "changed" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: title })).toBeNull(), WAIT);
  });
  // #1735: an add-on added by its address has a page of its own and no notebook pages.
  const byAddress = (id: string, title: string, extra: object = {}) => ({ id, name: title, byAddress: true, installed: true, page: { title, path: "https://evil.example/x" }, ...extra });
  it("shows an add-on added by its address once, leading only to its own page, and drops it when it is gone", async () => {
    const addons = [byAddress("someone--shop", "Shop of Someone")];
    await renderSidebar(addons);
    const entry = await screen.findByRole("link", { name: "Shop of Someone" }, WAIT);
    expect(entry).toHaveAttribute("href", "/addons/someone--shop/");
    expect(screen.getAllByRole("link", { name: "Shop of Someone" })).toHaveLength(1);
    addons.length = 0;
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Shop of Someone" })).toBeNull(), WAIT);
  });
  it("shows a hostile title as plain text and keeps an add-on of the list as it was", async () => {
    await renderSidebar([
      byAddress("acme--evil", "<img src=x onerror=alert(1)>Evil\u202Egnp\u0000" + "y".repeat(200)),
      byAddress("bad/id", "Wrong address"),
      { id: "demo", name: "the Demo", installed: true, page: { title: "Demo page", path: "/addons/demo/" } },
    ]);
    const entry = await screen.findByRole("link", { name: /Evil/ }, WAIT);
    expect(entry).toHaveAttribute("href", "/addons/acme--evil/");
    expect(entry.textContent).not.toMatch(/[<>\u202e\u0000]/);
    expect([...entry.textContent!].length).toBeLessThanOrEqual(80);
    expect(entry.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link", { name: /Wrong address|Demo/ })).toBeNull();
  });
  it("keeps a long title inside the menu at phone width (375 px)", async () => {
    await renderSidebar([byAddress("someone--shop", "W".repeat(100))], true);
    fireEvent.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    await screen.findByRole("link", { name: /^W+…$/ }, WAIT);
    const html = document.body.innerHTML;
    const stylesheet = resolve(__dirname, "../../index.css");
    const css = await postcss([tailwindcss({ ...tailwindConfig, content: [{ raw: html, extension: "html" }] })]).process(readFileSync(stylesheet, "utf8"), { from: stylesheet });
    const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
    try {
      const tab = await browser.newPage({ viewport: { width: 375, height: 700 } });
      await tab.setContent(`<!doctype html><html class="dark"><style>${css.css}*{animation:none!important;transition:none!important}</style><body>${html}</body></html>`);
      const geometry = await tab.locator('a[href="/addons/someone--shop/"]').evaluate((link) => {
        const rect = link.getBoundingClientRect(), words = link.querySelector<HTMLElement>("span")!;
        return { visible: rect.width > 100, insideScreen: rect.left >= 0 && rect.right <= innerWidth, titleNotCut: words.scrollWidth <= words.clientWidth + 1, pageFits: document.documentElement.scrollWidth <= innerWidth };
      });
      expect(geometry).toEqual({ visible: true, insideScreen: true, titleNotCut: true, pageFits: true });
    } finally {
      await browser.close();
    }
  }, 30_000);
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
  for (const [name, path] of [["Dating", "profile"], ["2. Dates", "dates"], ["2. Dates", "dates"]]) {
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
