// @vitest-environment jsdom
// #1194, #1207, #1283: at 320 px the chat header's four 44 px buttons left the heading 42 px, so "Godspeed"
// showed as "God..." in the Dashboard, collection and person panels, and a note's heading lost its last pixels.
// Below the sm breakpoint the buttons may drop under the heading instead of squeezing it.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { GlobalAIChatFAB } from "./GlobalAIChatFAB";
import { WAIT } from "@/test/wait-limits";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" }, session: { user: { id: "owner" } } }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: vi.fn() } } }));
vi.mock("./ChatMarkdown", () => ({ default: ({ children }: any) => <p>{children}</p> }));
vi.mock("./ChatComposer", () => ({ default: () => <textarea aria-label="Message" /> }));
Object.defineProperty(window, "matchMedia", { writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("lets the header's buttons wrap under the heading on a phone, so the heading is never squeezed to an ellipsis", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } })));
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={["/dashboard/chat?note=n1"]}><GlobalAIChatFAB page noteTitle="Groceries" /></MemoryRouter></QueryClientProvider>);
  await screen.findByText("Godspeed / Groceries", undefined, WAIT);
  const header = screen.getByTestId("chat-header-title").parentElement!;
  expect(header.className).toContain("max-sm:flex-wrap");
  expect(header.className).toContain("items-center"); // the desktop header is as it was
});
