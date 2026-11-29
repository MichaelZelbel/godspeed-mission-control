// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Link, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { AddonChatDock } from "@/components/addons/AddonChatDock";
import AddonPage from "./AddonPage";
import { AddonDraftsProvider } from "@/components/addons/AddonDrafts";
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

const preview = {
  id: "draft", token: "initial", fields: [
    { id: "about", label: "About", value: "Draft text", explicit: true },
    { id: "summary", label: "Summary", value: "Draft text", explicit: false },
  ],
};

function showPage() {
  const writes: Record<string, unknown>[] = [];
  let value = "Original";
  let pendingManual: string | undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null;
    const json = (data: unknown) => new Response(JSON.stringify(data));
    if (url.endsWith("/pages/profile")) return json({
      id: "profile", title: "Profile", parts: [
        { id: "about", kind: "text", label: "About", binding: "same", aiEligible: true, value },
        { id: "summary", kind: "text", label: "Summary", binding: "same", aiEligible: true, value },
        { id: "likes", kind: "list", title: "Likes", binding: "likes", aiEligible: true, items: ["tea"] },
        { id: "private", kind: "text", label: "Contact", binding: "private", aiEligible: false, value: "Private words" },
      ],
    });
    if (url.endsWith("/field")) {
      writes.push(body);
      pendingManual = body.value;
      return json({ value: body.value });
    }
    if (url.endsWith("/field-proposal")) {
      writes.push(body);
      if (body.operation === "prepare") {
        return json({ state: "ready", proposal: {
          ...preview, token: "checked", fields: preview.fields.map(field => ({ ...field, value: body.values.about })),
        } });
      }
      value = "My revised draft";
      return json({ state: "saved", warnings: [] });
    }
    return json({ connected: true, usable: true, models: [] });
  }));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><AddonDraftsProvider>
    <MemoryRouter initialEntries={["/dashboard/addons/wingman/profile"]}>
      <Link to="/">Leave page</Link>
      <Link to="/dashboard/addons/wingman/profile">Return to page</Link>
      <Routes><Route path="/dashboard/addons/:id/:page" element={<AddonPage />} />
        <Route path="/" element={<p>Notebook home</p>} /></Routes>
    </MemoryRouter>
  </AddonDraftsProvider></QueryClientProvider>);
  return { writes, manual: () => pendingManual };
}

it("edits, undoes and remounts a linked draft before saving the checked group once", async () => {
  invoke.mockResolvedValue({ data: { reply: "Review your draft.", proposal: preview }, error: null });
  const { writes } = showPage();
  const draft = await screen.findByRole("button", { name: "Draft About" }, WAIT);
  expect(screen.queryByRole("button", { name: "Draft Contact" })).toBeNull();
  fireEvent.click(draft);
  await screen.findByRole("button", { name: "Save draft" }, WAIT);
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft text");
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveAttribute("readonly");
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Original");

  fireEvent.click(screen.getByRole("button", { name: "Draft About" }));
  await screen.findByRole("button", { name: "Save draft" }, WAIT);
  const about = screen.getByRole("textbox", { name: "About" });
  fireEvent.change(about, { target: { value: "My revised draft" } });
  fireEvent.blur(about);
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  await screen.findByText("Notebook home", undefined, WAIT);
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  expect(await screen.findByRole("textbox", { name: "About" }, WAIT)).toHaveValue("My revised draft");
  await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled(), WAIT);
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveValue("My revised draft");
  expect(writes).toEqual([{ operation: "prepare", page: "profile", id: "draft", values: { about: "My revised draft" } }]);

  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await screen.findByText("Draft saved.", undefined, WAIT);
  expect(writes.at(-1)).toEqual({ operation: "accept", page: "profile", token: "checked" });
  expect(writes).toHaveLength(2);
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("My revised draft");
  expect(screen.queryByText("Godspeed’s draft")).toBeNull();
});

it("sends the focused field from the production dock and holds a late draft for review", async () => {
  let answer!: (value: unknown) => void;
  invoke.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
  const { manual } = showPage();
  const about = await screen.findByRole("textbox", { name: "About" }, WAIT);
  fireEvent.change(about, { target: { value: "Manual baseline" } });
  fireEvent.focus(about);
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  const message = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(message, { target: { value: "Make this shorter" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("addon-chat", { body: {
    addon: "wingman", page: "profile", field: "about", message: "Make this shorter",
    proposal_id: undefined, request_id: expect.any(String),
  } }), WAIT);
  expect(manual()).toBe("Manual baseline");
  fireEvent.change(about, { target: { value: "Newer local words" } });
  answer({ data: { reply: "Review your draft.", proposal: preview }, error: null });
  const review = await screen.findByRole("button", { name: "Review later draft" }, WAIT);
  expect(about).toHaveValue("Newer local words");
  fireEvent.click(review);
  expect(about).toHaveValue("Draft text");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(about).toHaveValue("Newer local words");
});


it("edits list draft rows in place and restores the original list on Undo", async () => {
  invoke.mockResolvedValue({ data: { reply: "Review your draft.", proposal: {
    id: "list", token: "list-preview", fields: [{ id: "likes", label: "Likes", value: ["apples", "jam"], explicit: true }],
  } }, error: null });
  const { writes } = showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Draft Likes" }, WAIT));
  await screen.findByRole("button", { name: "Save draft" }, WAIT);
  const item = screen.getByRole("textbox", { name: "Likes 1" });
  expect(item).toHaveValue("apples");
  fireEvent.change(item, { target: { value: "pears" } });
  fireEvent.blur(item);
  fireEvent.click(screen.getByRole("button", { name: "Remove jam" }));
  expect(screen.getByRole("textbox", { name: "Likes 1" })).toHaveValue("pears");
  expect(screen.queryByRole("textbox", { name: "Likes 2" })).toBeNull();
  expect(screen.getByText("Godspeed’s draft")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByRole("textbox", { name: "Likes 1" })).toHaveValue("tea");
  expect(writes).toEqual([]);
});
