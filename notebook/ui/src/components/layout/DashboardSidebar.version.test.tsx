// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { WAIT } from "@/test/wait-limits";

// The footer's "Version" showed the time the window was built ("Version 2026-12-04 16:56"), not the
// release the Notebook runs. It must show the release number its /health reports.

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ role: "premium", signOut: async () => false }) }));
vi.mock("@/hooks/useProfileSummary", () => ({ useProfileSummary: () => ({ completeness: 50 }) }));
vi.mock("@/hooks/useReviewQueue", () => ({ useReviewQueueCount: () => 0 }));
vi.mock("@/components/settings/CreditsDisplay", () => ({ CreditsDisplay: () => null }));
vi.mock("@/components/subscription/PremiumBadge", () => ({ PremiumBadge: () => null }));

async function renderSidebar() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }));
  const { DashboardSidebar } = await import("./DashboardSidebar");
  render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <SidebarProvider><DashboardSidebar /></SidebarProvider>
    </MemoryRouter>,
  );
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("The sidebar's Version line", () => {
  it("shows the release number the running Notebook reports, not a build time", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, version: "2.0.0-beta.38" }) })));
    await renderSidebar();
    const line = await screen.findByText(/Version 2\.0\.0-beta\.38/, {}, WAIT);
    expect(line.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("shows no version at all while the release is unknown, rather than a timestamp", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    await renderSidebar();
    await new Promise(r => setTimeout(r, 20));
    expect(screen.queryByText(/Version/)).toBeNull();
  });
});
