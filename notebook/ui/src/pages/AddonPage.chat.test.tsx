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
  const proposal = { id: "next", token: "preview", baseline: "original", fields: [{ id: "about", label: "About", value: "Draft text", explicit: true }] };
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
  id: "draft", token: "initial", baseline: "original", fields: [
    { id: "about", label: "About", value: "Draft text", explicit: true },
    { id: "summary", label: "Summary", value: "Draft text", explicit: false },
  ],
};

function showPage({ privateSaveFails = false, refreshFails = false } = {}) {
  const writes: Record<string, unknown>[] = [];
  let value = "Original";
  let accepted = false;
  let pendingManual: string | undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null;
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.endsWith("/pages/profile") && accepted && refreshFails) return new Response(null, { status: 503 });
    if (url.endsWith("/pages/profile")) return json({
      id: "profile", title: "Profile", chat: { label: "Talk to Godspeed about a date", prompt: "I want help with a person or date." }, parts: [
        { id: "about", kind: "text", label: "About", binding: "same", aiEligible: true, value },
        { id: "summary", kind: "text", label: "Summary", binding: "same", aiEligible: true, value },
        { id: "likes", kind: "list", title: "Likes", binding: "likes", aiEligible: true, items: ["tea"] },
        { id: "private", kind: "text", label: "Contact", binding: "private", aiEligible: false, value: "Private words" },
      ],
    });
    if (url.endsWith("/field")) {
      writes.push(body);
      if (privateSaveFails && body.part === "private") return json({ state: "conflict", current: "Newer private words" }, 409);
      pendingManual = body.value;
      return json({ value: body.value });
    }
    if (url.endsWith("/field-proposal")) {
      writes.push(body);
      if (body.operation === "prepare") {
        return json({ state: "ready", proposal: {
          ...(body.id === "list" ? listPreview : preview), token: "checked",
          fields: body.id === "list"
            ? [{ ...listPreview.fields[0], value: body.values.likes.filter(Boolean) }]
            : preview.fields.map(field => ({ ...field, value: body.values.about.trim() })),
        } });
      }
      value = "My revised draft";
      accepted = true;
      return json({ state: "saved", warnings: refreshFails ? ["Saved. The add-on could not be told about it yet."] : [] });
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

it("opens the page conversation about one declared topic and sends its starting message", async () => {
  invoke.mockResolvedValue({ data: { reply: "Tell me who the date is with." }, error: null });
  showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Talk to Godspeed about a date" }, WAIT));
  expect(await screen.findByText("I want help with a person or date.", undefined, WAIT)).toBeVisible();
  expect(await screen.findByText("Tell me who the date is with.", undefined, WAIT)).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Talking with Godspeed about a date.");
  expect(invoke).toHaveBeenCalledWith("addon-chat", { body: {
    addon: "wingman", page: "profile", field: undefined, proposal_id: undefined,
    message: "I want help with a person or date.", request_id: expect.any(String),
  } });
});

it("queues a different field starter clicked while the previous reply is still in flight", async () => {
  let finishFirst!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }));
  invoke.mockResolvedValueOnce({ data: { reply: "Let us draft Summary." }, error: null });
  showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Ask Godspeed about About" }, WAIT));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("addon-chat", { body: expect.objectContaining({
    field: "about", message: "Draft About with me. Ask me what you need, then show one result I can save here.",
  }) }), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Ask Godspeed about Summary" }));
  expect(invoke).toHaveBeenCalledTimes(1);
  finishFirst({ data: { reply: "Tell me what About should say." }, error: null });
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2), WAIT);
  expect(invoke).toHaveBeenLastCalledWith("addon-chat", { body: expect.objectContaining({
    field: "summary", message: "Draft Summary with me. Ask me what you need, then show one result I can save here.",
  }) });
  expect(await screen.findByText("Let us draft Summary.", undefined, WAIT)).toBeVisible();
});

it("edits, undoes and remounts a linked draft before saving the checked group once", async () => {
  invoke.mockResolvedValue({ data: { reply: "Review your draft.", proposal: preview }, error: null });
  const { writes } = showPage();
  const draft = await screen.findByRole("button", { name: "Ask Godspeed about About" }, WAIT);
  expect(screen.queryByRole("button", { name: "Ask Godspeed about Contact" })).toBeNull();
  fireEvent.click(draft);
  await screen.findByRole("button", { name: "Save draft" }, WAIT);
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft text");
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveAttribute("readonly");
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Original");

  fireEvent.click(screen.getByRole("button", { name: "Ask Godspeed about About" }));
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


it.each(["undo", "save", "late typing"])("handles a docked revision with %s", async outcome => {
  invoke.mockResolvedValueOnce({ data: { reply: "Review your draft.", proposal: preview }, error: null });
  let answer!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const { writes } = showPage();
  const about = await screen.findByRole("textbox", { name: "About" }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Ask Godspeed about About" }));
  await waitFor(() => expect(about).toHaveValue("Draft text"), WAIT);
  fireEvent.focus(about);
  const message = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: "Shorter" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("addon-chat", { body: {
    addon: "wingman", page: "profile", field: "about", proposal_id: "draft",
    message: "Shorter", request_id: expect.any(String),
  } }), WAIT);
  if (outcome === "late typing") fireEvent.change(about, { target: { value: "My newer words" } });
  answer({ data: { reply: "Here is the shorter draft.", proposal: {
    ...preview, id: "revision", token: "revised",
    fields: preview.fields.map(field => ({ ...field, value: "Short draft" })),
  } }, error: null });
  await screen.findByText("Here is the shorter draft.", undefined, WAIT);
  expect(writes).toEqual([]);
  if (outcome === "late typing") {
    expect(about).toHaveValue("My newer words");
    expect(screen.getByText("Another draft is ready. Save or undo the current draft to review it.")).toBeInTheDocument();
    return;
  }
  expect(about).toHaveValue("Short draft");
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveValue("Short draft");
  expect(screen.queryByRole("button", { name: "Review later draft" })).toBeNull();
  if (outcome === "undo") {
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(about).toHaveValue("Original");
    expect(writes).toEqual([]);
  } else {
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText("Draft saved.", undefined, WAIT);
    expect(writes).toEqual([{ operation: "accept", page: "profile", token: "revised" }]);
  }
});

const listPreview = {
  id: "list", token: "list-preview", baseline: "original",
  fields: [{ id: "likes", label: "Likes", value: ["apples", "jam"], explicit: true }],
};

it("edits list draft rows in place and restores the original list on Undo", async () => {
  invoke.mockResolvedValue({ data: { reply: "Review your draft.", proposal: listPreview }, error: null });
  const { writes } = showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Ask Godspeed about Likes" }, WAIT));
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

it("keeps unfinished text and blank rows after the idle check", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "About draft.", proposal: preview }, error: null })
    .mockResolvedValueOnce({ data: { reply: "Likes draft.", proposal: listPreview }, error: null });
  const { writes } = showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Ask Godspeed about About" }, WAIT));
  await screen.findByRole("button", { name: "Save draft" }, WAIT);
  const about = screen.getByRole("textbox", { name: "About" });
  fireEvent.change(about, { target: { value: "Unfinished " } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled(), WAIT);
  expect(about).toHaveValue("Unfinished ");
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveValue("Unfinished");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));

  fireEvent.click(screen.getByRole("button", { name: "Ask Godspeed about Likes" }));
  await screen.findByRole("button", { name: "Save draft" }, WAIT);
  fireEvent.change(screen.getByRole("textbox", { name: "Likes 2" }), { target: { value: "" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled(), WAIT);
  expect(screen.getByRole("textbox", { name: "Likes 2" })).toHaveValue("");
  expect(writes.map(write => write.values)).toEqual([{ about: "Unfinished " }, { likes: ["apples", ""] }]);
});

it("keeps the edited draft and queues independent drafts until explicitly reviewed", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "About draft.", proposal: preview }, error: null })
    .mockResolvedValueOnce({ data: { reply: "First Likes draft.", proposal: listPreview }, error: null })
    .mockResolvedValueOnce({ data: { reply: "Second Likes draft.", proposal: {
      ...listPreview, id: "second-list", fields: [{ ...listPreview.fields[0], value: ["pears"] }],
    } }, error: null });
  showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Ask Godspeed about About" }, WAIT));
  await screen.findByRole("button", { name: "Save draft" }, WAIT);
  const about = screen.getByRole("textbox", { name: "About" });
  fireEvent.change(about, { target: { value: "Keep my edits" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask Godspeed about Likes" }));
  await screen.findByText("First Likes draft.", undefined, WAIT);
  await waitFor(() => expect(screen.getByRole("button", { name: "Ask Godspeed about Likes" })).toBeEnabled(), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Ask Godspeed about Likes" }));
  await screen.findByText("Second Likes draft.", undefined, WAIT);
  expect(about).toHaveValue("Keep my edits");
  expect(screen.queryByRole("button", { name: "Review later draft" })).toBeNull();

  for (const value of ["apples", "pears"]) {
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(await screen.findByRole("button", { name: "Review later draft" }, WAIT));
    expect(screen.getByRole("textbox", { name: "Likes 1" })).toHaveValue(value);
  }
});

it("keeps private conflicts local and reports a confirmed save when refresh fails", async () => {
  invoke.mockResolvedValue({ data: { reply: "About draft.", proposal: preview }, error: null });
  showPage({ privateSaveFails: true, refreshFails: true });
  const contact = await screen.findByRole("textbox", { name: "Contact" }, WAIT);
  fireEvent.change(contact, { target: { value: "My private edit" } });
  fireEvent.blur(contact);
  await screen.findByText("Newer private words", undefined, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Ask Godspeed about About" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save draft" }, WAIT));
  await screen.findByText("Saved. Reload this page to see the new values.", undefined, WAIT);
  expect(screen.getByText("Saved. The add-on could not be told about it yet.")).toBeVisible();
  expect(contact).toHaveValue("My private edit");
});

it.each(["", "A different message"])("retries the selected turn with composer text %j", async replacement => {
  invoke.mockResolvedValueOnce({ data: { reply: null }, error: null })
    .mockResolvedValueOnce({ data: { reply: "Retried." }, error: null });
  showPage();
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  const message = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(message, { target: { value: "The failed request" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  const retry = await screen.findByRole("button", { name: "Send again" }, WAIT);
  fireEvent.change(message, { target: { value: replacement } });
  fireEvent.click(retry);
  await screen.findByText("Retried.", undefined, WAIT);
  expect(invoke.mock.calls.map(([, input]) => input.body.message)).toEqual(["The failed request", "The failed request"]);
  expect(screen.getByText("The failed request")).toBeVisible();
  expect(message).toHaveValue(replacement);
});

it("releases the composer when Stop cancels a pending add-on reply", async () => {
  showPage();
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let settle!: (result: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (url === "/api/chat/stop") {
      expect(JSON.parse(String(options.body)).id).toBe(invoke.mock.calls[0][1].body.request_id);
      settle({ data: null, error: new Error("Stopped") });
      return new Response(null, { status: 200 });
    }
    return normalFetch(url, options);
  });
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  const message = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(message, { target: { value: "Draft About" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce(), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Stop reply" }));
  await screen.findByRole("button", { name: "Send message" }, WAIT);
  expect(message).toBeEnabled();
});

it("offers to prepare an unavailable chat draft again without dropping its local edits", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "About draft.", proposal: preview }, error: null })
    .mockResolvedValueOnce({ data: { reply: "Prepare the draft again.", draftUnavailable: true }, error: null });
  const { writes } = showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Ask Godspeed about About" }, WAIT));
  await screen.findByRole("button", { name: "Save draft" }, WAIT);
  const about = screen.getByRole("textbox", { name: "About" });
  fireEvent.change(about, { target: { value: "My words " } });
  const message = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: "Shorter" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  fireEvent.click(await screen.findByRole("button", { name: "Prepare again" }, WAIT));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled(), WAIT);
  expect(about).toHaveValue("My words ");
  expect(writes.at(-1)).toMatchObject({ operation: "prepare", values: { about: "My words " }, previous: { baseline: "original" } });
});
