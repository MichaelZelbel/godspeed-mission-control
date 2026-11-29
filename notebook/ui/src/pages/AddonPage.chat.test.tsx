// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { AddonChatDock } from "@/components/addons/AddonChatDock";
import { WAIT } from "@/test/wait-limits";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" }, session: {} }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
vi.mock("@/components/chat/ChatMarkdown", () => ({ default: ({ children }: { children: string }) => <p>{children}</p> }));

beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ connected: true, usable: true, models: [] }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("sends the focused page turn through the dock and hands the proposal to the page", async () => {
  const proposal = { id: "next", token: "preview", fields: [{ id: "about", label: "About", value: "Draft text", explicit: true }] };
  invoke.mockResolvedValue({ data: { reply: "Review the About draft.", proposal }, error: null });
  const receive = vi.fn();
  const prepare = vi.fn(async () => ({ field: "about", proposal_id: "previous", receive }));
  const chat = { addon: "wingman", page: "profile", prepare };
  const client = new QueryClient();
  const view = (visibility: string) => <QueryClientProvider client={client}><MemoryRouter>
    <AddonChatDock chat={chat} title="Profile" visibility={visibility}><p>Profile fields</p></AddonChatDock>
  </MemoryRouter></QueryClientProvider>;
  const { rerender } = render(view("about"));

  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  const message = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(message, { target: { value: "Make this shorter" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(screen.getByText("Review the About draft.")).toBeVisible(), WAIT);
  expect(prepare).toHaveBeenCalledOnce();
  expect(receive).toHaveBeenCalledWith(proposal);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("addon-chat", { body: {
    addon: "wingman", page: "profile", field: "about", proposal_id: "previous",
    message: "Make this shorter", request_id: expect.any(String),
  } });
  expect(vi.mocked(fetch).mock.calls.every(([url]) => url !== "/api/chat-state")).toBe(true);

  rerender(view(""));
  fireEvent.click(await screen.findByRole("button", { name: "Chat with Godspeed about this page" }, WAIT));
  expect(await screen.findByRole("textbox", { name: "Message" }, WAIT)).toBeInTheDocument();
  expect(screen.queryByText("Review the About draft.")).toBeNull();
});
