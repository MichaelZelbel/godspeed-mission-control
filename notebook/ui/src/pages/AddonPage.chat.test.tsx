// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Link, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { AddonChatDock } from "@/components/addons/AddonChatDock";
import AddonPage from "./AddonPage";
import { AddonDraftsProvider } from "@/components/addons/AddonDrafts";
import { NOTE_AUTOSAVE_MS } from "@/lib/autosave";
import { WAIT } from "@/test/wait-limits";
import type { AddonReply } from "@/lib/addon-chat";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" }, session: {} }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
vi.mock("@/components/chat/ChatMarkdown", () => ({ default: ({ children }: { children: string }) => <p>{children}</p> }));

beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ connected: true, usable: true, models: [] }))));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("sends the focused page turn through the dock and hands the proposal to the page", async () => {
  const proposal = { id: "next", token: "preview", baseline: "original", fields: [{ id: "about", label: "About", value: "Draft text", explicit: true }] };
  invoke.mockResolvedValue({ data: { reply: "Review the About draft.", proposal }, error: null });
  const receive = vi.fn();
  const prepare = vi.fn(async () => ({ request: { field: "about", proposal_id: "previous", proposal_token: "previous-version" }, receive }));
  const chat = { addon: "wingman", page: "profile", prepare, focus: () => "About", target: () => ({ field: "about", visibility: "about" }) };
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
    addon: "wingman", page: "profile", field: "about", proposal_id: "previous", proposal_token: "previous-version",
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

function showPage({ privateSaveFails = false, refreshFails = false, choice = false, answerInput = false, anchor = false,
  acceptFailure, unlabeled = false, discussions = false }: { privateSaveFails?: boolean; refreshFails?: boolean; choice?: boolean;
    answerInput?: boolean; anchor?: boolean | string; unlabeled?: boolean; acceptFailure?: "expired" | "conflict";
    discussions?: boolean } = {}) {
  let command = "plan-trip";
  const writes: Record<string, unknown>[] = [];
  let value = "Original";
  let accepted = false;
  const actions: Record<string, unknown>[] = [];
  let pendingManual: string | undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null;
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.endsWith("/pages/other")) return json({ id: "other", title: "Other page", parts: [] });
    if (url.endsWith("/action")) {
      actions.push(body);
      return json(body.input.answer === "Monday" ? { state: "done", message: "Follow-up received." } : { state: "ask", message: "Which day?" });
    }
    if (url.endsWith("/pages/profile") && accepted && refreshFails) return new Response(null, { status: 503 });
    if (url.endsWith("/pages/profile")) return json({
      id: "profile", title: "Profile", chat: { label: "Talk to Godspeed about a date", prompt: "I want help with a person or date." }, parts: [
        { id: "about", kind: "text", label: unlabeled ? "" : "About", binding: "same", aiEligible: true, value },
        { id: "summary", kind: "text", label: "Summary", binding: "same", aiEligible: true, value },
        { id: "likes", kind: "list", title: unlabeled ? "" : "Likes", binding: "likes", aiEligible: true, items: ["tea"] },
        choice
          ? { id: "plan", kind: "choice", title: "Plan", action: command, value: "", choices: [{ id: "riga", title: "Riga" }] }
          : { id: "plan", kind: "action", action: command, label: "Plan", inputs: [{ id: answerInput ? "answer" : "city", label: "City" }] },
        ...(discussions ? [{ id: "dates", kind: "people", title: "Dates", people: [
          { id: "ada", name: "Ada", discussions: [
            { id: "prepare", title: "<b>Prepare</b>", prompt: "Ada declaration" },
            { id: "follow-up", title: "Follow up", prompt: "Ada follow-up declaration" },
          ] },
          { id: "bea", name: "Bea", discussions: [{ id: "prepare", title: "Prepare", prompt: "Bea declaration" }] },
          { id: "cam", name: "Cam" },
        ] }] : []),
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
            ? [{ ...listPreview.fields[0], value: body.values.likes.map((item: string) => item.trim()).filter(Boolean) }]
            : preview.fields.map(field => ({ ...field, value: body.values.about.trim() })),
        } });
      }
      if (acceptFailure) {
        const state = acceptFailure;
        acceptFailure = undefined;
        return json({ state, error: "The source changed. Your edits are kept." }, 409);
      }
      value = "My revised draft";
      accepted = true;
      return json({ state: "saved", warnings: refreshFails ? ["Saved. The add-on could not be told about it yet."] : [] });
    }
    return json({ connected: true, usable: true, models: [] });
  }));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><AddonDraftsProvider>
    <MemoryRouter initialEntries={["/dashboard/addons/wingman/profile" + (typeof anchor === "string" ? anchor : anchor ? "#addon-part-about" : "")]}>
      {anchor && <Link to="#addon-part-likes">Jump to Likes</Link>}
      <Link to="/">Leave page</Link>
      <Link to="/dashboard/addons/wingman/other">Other add-on page</Link>
      <Link to="/dashboard/addons/wingman/profile">Return to page</Link>
      <Routes><Route path="/dashboard/addons/:id/:page" element={<AddonPage />} />
        <Route path="/" element={<p>Notebook home</p>} /></Routes>
    </MemoryRouter>
  </AddonDraftsProvider></QueryClientProvider>);
  return { writes, actions, manual: () => pendingManual, changeCommand: () => { command = "new-plan"; } };
}

// Discuss with Godspeed puts its question in the message box; the person sends it.
const proposal = (label: string) => `Can you help me with ${label}?`;
async function discuss(label: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Discuss with Godspeed about ${label}` }, WAIT));
  await sendProposal(proposal(label));
}
// The conversation may open fresh (a person's discussion), so the box is looked up each time.
async function sendProposal(question: string) {
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(question), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}
const DISCUSS = "Help me think through this discussion.";

it("puts a field's proposed question in the focused chat box and sends nothing until the person sends it", async () => {
  invoke.mockResolvedValue({ data: { reply: "Tell me what About is for." }, error: null });
  showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Discuss with Godspeed about About" }, WAIT));
  const box = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  await waitFor(() => expect(box).toHaveValue("Can you help me with About?"), WAIT);
  await waitFor(() => expect(box).toHaveFocus(), WAIT);
  expect(screen.getByRole("status")).toHaveTextContent("Talking with Godspeed about About.");
  await act(() => new Promise(resolve => setTimeout(resolve, 100)));
  expect(invoke).not.toHaveBeenCalled();
  expect(within(document.getElementById("addon-part-about")!).queryByText("Waiting for Godspeed…")).toBeNull();

  fireEvent.change(box, { target: { value: "What should About say first?" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Tell me what About is for.", undefined, WAIT);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("addon-chat", { body: {
    addon: "wingman", page: "profile", field: "about", field_chat: true, proposal_id: undefined,
    message: "What should About say first?", request_id: expect.any(String),
  } });
  expect(box).toHaveValue("");
});

it("replaces an untouched proposal and keeps words the person typed", async () => {
  invoke.mockResolvedValue({ data: { reply: "Likes answered." }, error: null });
  showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Discuss with Godspeed about About" }, WAIT));
  const box = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  await waitFor(() => expect(box).toHaveValue(proposal("About")), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about Likes" }));
  await waitFor(() => expect(box).toHaveValue(proposal("Likes")), WAIT);
  fireEvent.change(box, { target: { value: "My own question about Likes" } });
  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about Summary" }));
  expect(await screen.findByText("Talking with Godspeed about Summary.", undefined, WAIT)).toBeVisible();
  expect(box).toHaveValue("My own question about Likes");
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Likes answered.", undefined, WAIT);
  // Edited words keep the topic they were written for.
  expect(invoke).toHaveBeenCalledExactlyOnceWith("addon-chat", { body: expect.objectContaining({
    field: "likes", message: "My own question about Likes",
  }) });
});

it("opens the page conversation about one declared topic with its prompt proposed, sent only by the person", async () => {
  invoke.mockResolvedValue({ data: { reply: "Tell me who the date is with." }, error: null });
  showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Talk to Godspeed about a date" }, WAIT));
  const box = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  await waitFor(() => expect(box).toHaveValue("I want help with a person or date."), WAIT);
  await waitFor(() => expect(box).toHaveFocus(), WAIT);
  expect(screen.getByRole("status")).toHaveTextContent("Talking with Godspeed about a date.");
  await act(() => new Promise(resolve => setTimeout(resolve, 100)));
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText("Tell me who the date is with.", undefined, WAIT)).toBeVisible();
  expect(screen.getByText("I want help with a person or date.")).toBeVisible();
  expect(invoke).toHaveBeenCalledWith("addon-chat", { body: {
    addon: "wingman", page: "profile", field: undefined, proposal_id: undefined,
    message: "I want help with a person or date.", request_id: expect.any(String),
  } });
});

it("holds a different field's proposal in the box while the previous reply is still in flight", async () => {
  let finishFirst!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }));
  invoke.mockResolvedValueOnce({ data: { reply: "Let us draft Summary." }, error: null });
  showPage();
  await discuss("About");
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("addon-chat", { body: expect.objectContaining({
    field: "about", message: proposal("About"),
  }) }), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about Summary" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue(proposal("Summary")), WAIT);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(within(document.getElementById("addon-part-about")!).getByText("Waiting for Godspeed…")).toBeVisible();
  finishFirst({ data: { reply: "Tell me what About should say.", proposal: preview }, error: null });
  await screen.findByText("Tell me what About should say.", undefined, WAIT);
  expect(invoke).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2), WAIT);
  expect(invoke).toHaveBeenLastCalledWith("addon-chat", { body: expect.objectContaining({
    field: "summary", message: proposal("Summary"),
  }) });
  expect(await screen.findByText("Let us draft Summary.", undefined, WAIT)).toBeVisible();
  expect(within(document.getElementById("addon-part-about")!).getByRole("button", { name: "Use this text" })).toBeVisible();
  expect(within(document.getElementById("addon-part-summary")!).queryByRole("button", { name: "Use this text" })).toBeNull();
});

it("edits, undoes and remounts a linked draft before saving the checked group once", async () => {
  invoke.mockResolvedValue({ data: { reply: "Review your draft.", proposal: preview }, error: null });
  const { writes } = showPage();
  const draft = await screen.findByRole("button", { name: "Discuss with Godspeed about About" }, WAIT);
  const editor = screen.getByRole("textbox", { name: "About" });
  expect(editor.compareDocumentPosition(draft) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Discuss with Godspeed about Contact" })).toBeNull();
  await discuss("About");
  await screen.findByRole("button", { name: "Use this text" }, WAIT);
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft text");
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveAttribute("readonly");
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Keep what I have" }));
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Original");

  await discuss("About");
  await screen.findByRole("button", { name: "Use this text" }, WAIT);
  const about = screen.getByRole("textbox", { name: "About" });
  fireEvent.change(about, { target: { value: "My revised draft" } });
  fireEvent.blur(about);
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  await screen.findByText("Notebook home", undefined, WAIT);
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  expect(await screen.findByRole("textbox", { name: "About" }, WAIT)).toHaveValue("My revised draft");
  await waitFor(() => expect(screen.getByRole("button", { name: "Use this text" })).toBeEnabled(), WAIT);
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveValue("My revised draft");
  expect(writes).toEqual([{ operation: "prepare", page: "profile", id: "draft", values: { about: "My revised draft" } }]);

  fireEvent.click(screen.getByRole("button", { name: "Use this text" }));
  await screen.findByText("Suggestion saved.", undefined, WAIT);
  expect(writes.at(-1)).toEqual({ operation: "accept", page: "profile", token: "checked" });
  expect(writes).toHaveLength(2);
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("My revised draft");
  expect(screen.queryByRole("region", { name: "Review Godspeed’s draft" })).toBeNull();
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
  fireEvent.click(screen.getByRole("button", { name: "Keep what I have" }));
  expect(about).toHaveValue("Newer local words");
});


it.each(["undo", "save", "late typing"])("handles a docked revision with %s", async outcome => {
  invoke.mockResolvedValueOnce({ data: { reply: "Review your draft.", proposal: preview }, error: null });
  let answer!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
  const { writes } = showPage();
  const about = await screen.findByRole("textbox", { name: "About" }, WAIT);
  await discuss("About");
  await waitFor(() => expect(about).toHaveValue("Draft text"), WAIT);
  fireEvent.focus(about);
  const message = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: "Shorter" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("addon-chat", { body: {
    addon: "wingman", page: "profile", field: "about", field_chat: true, proposal_id: "draft", proposal_token: preview.token,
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
    expect(screen.getByText("Another suggestion is ready. Use or keep the current one to review it.")).toBeInTheDocument();
    return;
  }
  expect(about).toHaveValue("Short draft");
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveValue("Short draft");
  expect(screen.queryByRole("button", { name: "Review later draft" })).toBeNull();
  if (outcome === "undo") {
    fireEvent.click(screen.getByRole("button", { name: "Keep what I have" }));
    expect(about).toHaveValue("Original");
    expect(writes).toEqual([]);
  } else {
    fireEvent.click(screen.getByRole("button", { name: "Use this text" }));
    await screen.findByText("Suggestion saved.", undefined, WAIT);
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
  await discuss("Likes");
  await screen.findByRole("button", { name: "Use this list" }, WAIT);
  const item = screen.getByRole("textbox", { name: "Likes 1" });
  expect(item).toHaveValue("apples");
  fireEvent.change(item, { target: { value: "pears" } });
  fireEvent.blur(item);
  fireEvent.click(screen.getByRole("button", { name: "Remove jam" }));
  expect(screen.getByRole("textbox", { name: "Likes 1" })).toHaveValue("pears");
  expect(screen.queryByRole("textbox", { name: "Likes 2" })).toBeNull();
  expect(screen.getByText("Godspeed suggests this for Likes. Your page has not changed.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Keep what I have" }));
  expect(screen.getByRole("textbox", { name: "Likes 1" })).toHaveValue("tea");
  expect(writes).toEqual([]);
});

it("displays the trimmed text after the idle check", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "About draft.", proposal: preview }, error: null });
  const { writes } = showPage();
  await discuss("About");
  await screen.findByRole("button", { name: "Use this text" }, WAIT);
  const about = screen.getByRole("textbox", { name: "About" });
  fireEvent.change(about, { target: { value: "Unfinished " } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Use this text" })).toBeEnabled(), WAIT);
  expect(about).toHaveValue("Unfinished");
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveValue("Unfinished");
  expect(writes).toEqual([{ operation: "prepare", page: "profile", id: preview.id, values: { about: "Unfinished " } }]);
});

it("removes blank list rows after the idle check", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "Likes draft.", proposal: listPreview }, error: null });
  const { writes } = showPage();
  await discuss("Likes");
  await screen.findByRole("button", { name: "Use this list" }, WAIT);
  fireEvent.change(screen.getByRole("textbox", { name: "Likes 2" }), { target: { value: "" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Use this list" })).toBeEnabled(), WAIT);
  expect(screen.queryByRole("textbox", { name: "Likes 2" })).toBeNull();
  expect(writes).toEqual([{ operation: "prepare", page: "profile", id: listPreview.id, values: { likes: ["apples", ""] } }]);
});

it("checks the Likes edit on the same page after dismissing a checked About draft", async () => {
  vi.useFakeTimers();
  const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
  invoke.mockResolvedValueOnce({ data: { reply: "About draft.", proposal: preview }, error: null })
    .mockResolvedValueOnce({ data: { reply: "Likes draft.", proposal: listPreview }, error: null });
  const { writes } = showPage();
  await tick();

  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about About" }));
  await tick();
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await tick();
  fireEvent.change(screen.getByRole("textbox", { name: "About" }), { target: { value: "Unfinished " } });
  await tick(NOTE_AUTOSAVE_MS);
  expect(screen.getByRole("button", { name: "Use this text" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Keep what I have" }));

  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about Likes" }));
  await tick();
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await tick();
  expect(invoke).toHaveBeenLastCalledWith("addon-chat", { body: expect.objectContaining({ field: "likes" }) });
  fireEvent.change(screen.getByRole("textbox", { name: "Likes 2" }), { target: { value: "pears" } });
  await tick(NOTE_AUTOSAVE_MS);

  expect(screen.getByRole("button", { name: "Use this list" })).toBeEnabled();
  expect(screen.getByRole("textbox", { name: "Likes 2" })).toHaveValue("pears");
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Original");
  expect(writes).toEqual([
    { operation: "prepare", page: "profile", id: preview.id, values: { about: "Unfinished " } },
    { operation: "prepare", page: "profile", id: listPreview.id, values: { likes: ["apples", "pears"] } },
  ]);
});

it("keeps the edited draft and queues independent drafts until explicitly reviewed", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "About draft.", proposal: preview }, error: null })
    .mockResolvedValueOnce({ data: { reply: "First Likes draft.", proposal: listPreview }, error: null })
    .mockResolvedValueOnce({ data: { reply: "Second Likes draft.", proposal: {
      ...listPreview, id: "second-list", fields: [{ ...listPreview.fields[0], value: ["pears"] }],
    } }, error: null });
  showPage();
  await discuss("About");
  await screen.findByRole("button", { name: "Use this text" }, WAIT);
  const about = screen.getByRole("textbox", { name: "About" });
  fireEvent.change(about, { target: { value: "Keep my edits" } });
  await discuss("Likes");
  await screen.findByText("First Likes draft.", undefined, WAIT);
  await waitFor(() => expect(screen.getByRole("button", { name: "Discuss with Godspeed about Likes" })).toBeEnabled(), WAIT);
  await discuss("Likes");
  await screen.findByText("Second Likes draft.", undefined, WAIT);
  expect(about).toHaveValue("Keep my edits");
  expect(screen.queryByRole("button", { name: "Review later draft" })).toBeNull();

  for (const value of ["apples", "pears"]) {
    fireEvent.click(screen.getByRole("button", { name: "Keep what I have" }));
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
  await discuss("About");
  fireEvent.click(await screen.findByRole("button", { name: "Use this text" }, WAIT));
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
    .mockResolvedValueOnce({ data: { reply: "This draft is no longer available in chat. Your edits are still on the page. Choose Prepare again to check them or Keep what I have to discard this suggestion.", draftUnavailable: true }, error: null });
  const { writes } = showPage();
  await discuss("About");
  await screen.findByRole("button", { name: "Use this text" }, WAIT);
  const about = screen.getByRole("textbox", { name: "About" });
  fireEvent.change(about, { target: { value: "My words " } });
  const message = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: "Shorter" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText(/Choose Prepare again .* Keep what I have/, undefined, WAIT)).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Prepare again" }, WAIT));
  await waitFor(() => expect(screen.getByRole("button", { name: "Use this text" })).toBeEnabled(), WAIT);
  expect(about).toHaveValue("My words");
  expect(writes.at(-1)).toMatchObject({ operation: "prepare", values: { about: "My words" }, previous: { baseline: "original" } });
});

it("keeps Use enabled after an old chat reply arrives for a rechecked suggestion", async () => {
  let finishReply!: (result: { data: AddonReply; error: null }) => void;
  invoke.mockResolvedValueOnce({ data: { reply: "About draft.", proposal: preview }, error: null })
    .mockImplementationOnce(() => new Promise(resolve => { finishReply = resolve; }));
  const { writes } = showPage();
  await discuss("About");
  await screen.findByRole("button", { name: "Use this text" }, WAIT);
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "What does this say?" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2), WAIT);
  expect(invoke.mock.calls[1][1].body).toMatchObject({ proposal_id: preview.id, proposal_token: preview.token });

  fireEvent.change(screen.getByRole("textbox", { name: "About" }), { target: { value: "My revised draft" } });
  await waitFor(() => {
    expect(writes).toContainEqual({ operation: "prepare", page: "profile", id: preview.id, values: { about: "My revised draft" } });
    expect(screen.getByRole("button", { name: "Use this text" })).toBeEnabled();
  }, WAIT);
  const reply = "This draft is no longer available in chat.";
  await act(async () => finishReply({ data: { reply, draftUnavailable: true }, error: null }));
  expect(await screen.findByText(reply, undefined, WAIT)).toBeVisible();
  const save = screen.getByRole("button", { name: "Use this text" });
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await screen.findByText("Suggestion saved.", undefined, WAIT);
  expect(writes.at(-1)).toEqual({ operation: "accept", page: "profile", token: "checked" });
});

it("restores a page's chat, draft and action question after visiting another add-on page", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "Review your draft.", proposal: preview }, error: null });
  const { actions, writes } = showPage();
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Message" }, WAIT), { target: { value: "Draft About" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Review your draft.", undefined, WAIT);
  fireEvent.change(screen.getByRole("textbox", { name: "City" }), { target: { value: "Riga" } });
  fireEvent.click(screen.getByRole("button", { name: "Plan" }));
  await screen.findByText("Which day?", undefined, WAIT);

  fireEvent.click(screen.getByRole("link", { name: "Other add-on page" }));
  await screen.findByRole("heading", { name: "Other page" }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  await screen.findByRole("textbox", { name: "Message" }, WAIT);
  expect(screen.queryByText("Review your draft.")).toBeNull();
  expect(screen.queryByText("Which day?")).toBeNull();

  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  expect(await screen.findByRole("textbox", { name: "About" }, WAIT)).toHaveValue("Draft text");
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  expect(await screen.findByText("Review your draft.", undefined, WAIT)).toBeVisible();
  expect(screen.getByText("Which day?")).toBeVisible();
  expect(actions).toEqual([{ page: "profile", part: "plan", action: "plan-trip", input: { city: "Riga" } }]);
  const city = screen.getByRole("textbox", { name: "City" });
  expect(city).toHaveValue("Riga");
  fireEvent.change(city, { target: { value: "Berlin" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), { target: { value: "Monday" } });
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  await screen.findByText("Follow-up received.", undefined, WAIT);
  expect(actions).toEqual([
    { page: "profile", part: "plan", action: "plan-trip", input: { city: "Riga" } },
    { page: "profile", part: "plan", action: "plan-trip", input: { city: "Berlin", answer: "Monday" } },
  ]);
  expect(writes).toEqual([]);
});

it.each(["field", "dock"])("queues a late ordinary %s preview after leaving its page", async source => {
  let finish!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  showPage();
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  if (source === "field") await discuss("About");
  else {
    fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Message" }, WAIT), { target: { value: "Draft About" } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  }
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1), WAIT);
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  await act(async () => finish({ data: { reply: "A late preview", proposal: preview } }));
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  expect(await screen.findByRole("textbox", { name: "About" }, WAIT)).toHaveValue("Original");
  fireEvent.click(await screen.findByRole("button", { name: "Review later draft" }, WAIT));
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft text");
});

function startAction(choice: boolean) {
  fireEvent.click(screen.getByRole(choice ? "radio" : "button", { name: choice ? "Riga" : "Plan" }));
}

it.each([false, true])("invalidates a retained question when its command changes (choice: %s)", async choice => {
  const { changeCommand, actions } = showPage({ choice });
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  startAction(choice);
  await screen.findByText("Which day?", undefined, WAIT);
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  changeCommand();
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  expect(screen.queryByText("Which day?")).toBeNull();
  expect(screen.queryByRole("button", { name: "Answer" })).toBeNull();
  expect(actions).toHaveLength(1);
});

it.each([
  [false, "done"], [false, "ask"], [false, "failed"], [true, "done"], [true, "ask"], [true, "failed"], [false, "working"], [true, "working"],
] as const)("settles a %s choice action after departure with result %s", async (choice, state) => {
  showPage({ choice });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  let jobCalls = 0;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/job/trip-1")) {
      jobCalls++;
      return new Response(JSON.stringify(jobCalls === 1
        ? { state: "working", message: "Halfway there." }
        : { state: "done", message: "Job completed." }));
    }
    if (String(url).endsWith("/action") && JSON.parse(String(options?.body)).input.answer) {
      return new Promise(resolve => { finish = resolve; });
    }
    return normalFetch(url, options);
  });
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  startAction(choice);
  await screen.findByText("Which day?", undefined, WAIT);
  fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), { target: { value: "Monday" } });
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"), WAIT);
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  expect(screen.queryByText("Which day?")).toBeNull();
  expect(screen.queryByRole("button", { name: "Answer" })).toBeNull();
  const message = "Settled after leaving.";
  await act(async () => finish(new Response(JSON.stringify(state === "failed" ? { error: message } : { state, message, ...(state === "working" ? { job: "trip-1" } : {}) }),
    { status: state === "failed" ? 503 : 200 })));
  expect(await screen.findByText(message, undefined, WAIT)).toBeVisible();
  if (state === "ask") expect(screen.getByRole("button", { name: "Answer" })).toBeVisible();
  if (state === "working") {
    expect(screen.getByRole(choice ? "radio" : "button", { name: choice ? "Riga" : "Plan" })).toBeDisabled();
    await screen.findByText("Halfway there.", undefined, WAIT);
    await screen.findByText("Job completed.", undefined, WAIT);
    expect(jobCalls).toBe(2);
  }
});

it("keeps the newer action result when an earlier visit settles late", async () => {
  showPage();
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (!String(url).endsWith("/action")) return normalFetch(url, options);
    const { input } = JSON.parse(String(options?.body));
    if (input.city === "Riga") return new Promise(resolve => { finish = resolve; });
    return new Response(JSON.stringify({ state: "done", message: "Berlin is ready." }));
  });
  const city = await screen.findByRole("textbox", { name: "City" }, WAIT);
  fireEvent.change(city, { target: { value: "Riga" } });
  startAction(false);
  await waitFor(() => expect(finish).toBeTypeOf("function"), WAIT);
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  const restored = await screen.findByRole("textbox", { name: "City" }, WAIT);
  expect(restored).toHaveValue("Riga");
  fireEvent.change(restored, { target: { value: "Berlin" } });
  startAction(false);
  await screen.findByText("Berlin is ready.", undefined, WAIT);
  await act(async () => finish(new Response(JSON.stringify({ state: "ask", message: "Which day in Riga?" }))));
  expect(screen.getByText("Berlin is ready.")).toBeVisible();
  expect(screen.queryByText("Which day in Riga?")).toBeNull();
});


it("restores a declared answer input after the action and its follow-up", async () => {
  const { actions } = showPage({ answerInput: true });
  async function returnToPage() {
    fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
    fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
    expect(await screen.findByRole("textbox", { name: "City" }, WAIT)).toHaveValue("Riga");
  }
  fireEvent.change(await screen.findByRole("textbox", { name: "City" }, WAIT), { target: { value: "Riga" } });
  startAction(false);
  await screen.findByText("Which day?", undefined, WAIT);
  await returnToPage();
  fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), { target: { value: "Monday" } });
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  await screen.findByText("Follow-up received.", undefined, WAIT);
  await returnToPage();
  expect(screen.getByText("Follow-up received.")).toBeVisible();
  expect(actions.map(action => action.input)).toEqual([{ answer: "Riga" }, { answer: "Monday" }]);
});


it("keeps the last progress message without restarting polling from a departed page", async () => {
  showPage();
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/action")) {
      return new Response(JSON.stringify({ state: "working", message: "Planning the trip.", job: "trip-1" }));
    }
    return normalFetch(url, options);
  });
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  startAction(false);
  await screen.findByText("Planning the trip.", undefined, WAIT);
  expect(screen.getByRole("button", { name: "Plan" })).toBeDisabled();
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  expect(await screen.findByText("Planning the trip.", undefined, WAIT)).toBeVisible();
  expect(screen.getByRole("button", { name: "Plan" })).toBeEnabled();
});


it.each([false, true])("retains a completed reply during a rerun and return (choice: %s)", async choice => {
  showPage({ choice });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finish: ((response: Response) => void) | undefined;
  let launches = 0;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (!String(url).endsWith("/action")) return normalFetch(url, options);
    if (++launches === 1) return new Response(JSON.stringify({ state: "done", message: "Previous trip." }));
    return new Promise(resolve => { finish = resolve; });
  });
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  startAction(choice);
  await screen.findByText("Previous trip.", undefined, WAIT);
  startAction(choice);
  await waitFor(() => expect(finish).toBeDefined(), WAIT);
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  expect(await screen.findByText("Previous trip.", undefined, WAIT)).toBeVisible();
  await act(async () => finish!(new Response(JSON.stringify({ state: "done", message: "Latest trip." }))));
  expect(screen.getByText("Latest trip.")).toBeVisible();
  expect(screen.queryByText("Previous trip.")).toBeNull();
  expect(launches).toBe(2);
});

it.each([
  [false, "done"], [true, "ask"], [false, "failed"], [true, "working"],
] as const)("keeps an issued job through temporary discovery failure (choice: %s, reply: %s)", async (choice, state) => {
  showPage({ choice });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let settle: (() => void) | undefined;
  let unavailable = false;
  let jobs = 0;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/action")) {
      return new Response(JSON.stringify({ state: "working", job: "trip-1", message: "Planning." }));
    }
    if (String(url).endsWith("/job/trip-1")) {
      if (++jobs > 1) return new Response(JSON.stringify({ state: "done", message: "Completed after progress." }));
      return new Promise((resolve, reject) => {
        settle = () => state === "failed"
          ? reject(new Error("Job response."))
          : resolve(new Response(JSON.stringify({ state, message: "Job response." })));
      });
    }
    if (unavailable && String(url).endsWith("/pages/profile")) {
      return new Response(JSON.stringify({ error: "Discovery unavailable." }), { status: 503 });
    }
    return normalFetch(url, options);
  });
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  startAction(choice);
  await waitFor(() => expect(settle).toBeDefined(), WAIT);
  unavailable = true;
  fireEvent.focus(window);
  expect(await screen.findByText("Discovery unavailable.", undefined, WAIT)).toBeVisible();
  await act(async () => settle!());
  unavailable = false;
  fireEvent.focus(window);
  expect(await screen.findByText("Job response.", undefined, WAIT)).toBeVisible();
  if (state === "ask") expect(screen.getByRole("button", { name: "Answer" })).toBeVisible();
  if (state === "working") await screen.findByText("Completed after progress.", undefined, WAIT);
  expect(jobs).toBe(state === "working" ? 2 : 1);
});

it.each([false, true])("restores a timed-out action without asking the person to reopen the page (choice: %s)", async choice => {
  showPage({ choice });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  const jobReads = vi.fn();
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/job/trip-1")) jobReads();
    if (String(url).endsWith("/action")) {
      return new Response(JSON.stringify({ state: "working", message: "Planning the trip.", job: "trip-1" }));
    }
    return normalFetch(url, options);
  });
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  startAction(choice);
  await screen.findByText("Planning the trip.", undefined, WAIT);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60_000);
  const timeout = "The add-on did not report a result in time.";
  try {
    await screen.findByText(timeout, undefined, WAIT);
  } finally {
    clock.mockRestore();
  }
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  expect(screen.getByText(timeout)).toBeVisible();
  expect(jobReads).not.toHaveBeenCalled();
});

it("keeps two person discussions and ordinary page chat separate across late replies and page visits", async () => {
  const finishAda = vi.fn<(reply: unknown) => void>();
  invoke.mockImplementation(async (_name, { body }) => {
    if (body.discussion?.person === "ada") return new Promise(resolve => finishAda.mockImplementation(resolve));
    return { data: { reply: body.discussion?.person === "bea" ? "Bea reply" : "Page reply" }, error: null };
  });
  showPage({ discussions: true });
  fireEvent.click(await screen.findByRole("button", { name: "Talk to Godspeed about a date" }, WAIT));
  await sendProposal("I want help with a person or date.");
  await waitFor(() => expect(screen.getByText("Page reply")).toBeVisible(), WAIT);
  for (const [name, id] of [["Ada", "ada"], ["Bea", "bea"], ["Cam", "cam"]]) {
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", `/dashboard/people/${id}`);
  }
  const openAda = async () => fireEvent.click(await screen.findByRole("button", { name: "<b>Prepare</b> for Ada" }, WAIT));
  await openAda();
  await sendProposal(DISCUSS);
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2), WAIT);
  expect(screen.getByRole("status")).toHaveTextContent("Ada · <b>Prepare</b>");
  fireEvent.click(screen.getByRole("button", { name: "Prepare for Bea" }));
  await sendProposal(DISCUSS);
  await waitFor(() => expect(screen.getByText("Bea reply")).toBeVisible(), WAIT);
  expect(screen.queryByText("Page reply")).toBeNull();
  const scopedCalls = invoke.mock.calls.slice(1);
  expect(scopedCalls).toEqual(["ada", "bea"].map(person => ["addon-chat", { body: {
    addon: "wingman", page: "profile", discussion: { person, id: "prepare" },
    message: "Help me think through this discussion.", request_id: expect.any(String),
  } }]));

  await openAda();
  expect(screen.queryByText("Bea reply")).toBeNull();
  // A discussion that has begun proposes nothing again.
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  await act(async () => finishAda({ data: { reply: "Late Ada reply" }, error: null }));
  await waitFor(() => expect(screen.getByText("Late Ada reply")).toBeVisible(), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Prepare for Bea" }));
  await waitFor(() => expect(screen.getByText("Bea reply")).toBeVisible(), WAIT);
  expect(screen.queryByText("Late Ada reply")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  await waitFor(() => expect(screen.getByText("Page reply")).toBeVisible(), WAIT);
  expect(screen.queryByText("Bea reply")).toBeNull();

  fireEvent.click(screen.getByRole("link", { name: "Other add-on page" }));
  await waitFor(() => expect(screen.getByText("Other page")).toBeVisible(), WAIT);
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  await openAda();
  await waitFor(() => expect(screen.getByText("Late Ada reply")).toBeVisible(), WAIT);
  expect(invoke).toHaveBeenCalledTimes(3);
});

it.each(["reply", "failure"])("keeps a pending ordinary page %s in page chat after opening a person discussion", async outcome => {
  let finish!: () => void;
  invoke.mockImplementation(async (_name, { body }) => {
    if (body.discussion) return { data: { reply: "Ada discussion" }, error: null };
    return new Promise((resolve, reject) => {
      finish = () => outcome === "reply"
        ? resolve({ data: { reply: "Page result" }, error: null })
        : reject(new Error("Page request failed."));
    });
  });
  showPage({ discussions: true });
  fireEvent.click(await screen.findByRole("button", { name: "Chat with Godspeed about this page" }, WAIT));
  const message = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(message, { target: { value: "Page request" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce(), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "<b>Prepare</b> for Ada" }));
  await sendProposal(DISCUSS);
  await screen.findByText("Ada discussion", undefined, WAIT);
  await act(async () => finish());
  expect(screen.queryByText(outcome === "reply" ? "Page result" : "Page request failed.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  if (outcome === "reply") await screen.findByText("Page result", undefined, WAIT);
  else {
    await screen.findByRole("button", { name: "Send again" }, WAIT);
    expect(screen.getByText("Page request")).toBeVisible();
  }
});

it("keeps two topics for one person in separate conversations", async () => {
  invoke.mockImplementation(async (_name, { body }) => ({
    data: { reply: body.discussion?.id === "prepare" ? "Prepare reply" : "Follow-up reply" }, error: null,
  }));
  showPage({ discussions: true });
  const prepare = await screen.findByRole("button", { name: "<b>Prepare</b> for Ada" }, WAIT);
  fireEvent.click(prepare);
  await sendProposal(DISCUSS);
  await screen.findByText("Prepare reply", undefined, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Follow up for Ada" }));
  await sendProposal(DISCUSS);
  await screen.findByText("Follow-up reply", undefined, WAIT);
  expect(screen.queryByText("Prepare reply")).toBeNull();
  fireEvent.click(prepare);
  await screen.findByText("Prepare reply", undefined, WAIT);
  expect(screen.queryByText("Follow-up reply")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("shows a rejected discussion Stop and still delivers the pending reply after reopening the topic", async () => {
  let finishAda!: (result: unknown) => void;
  invoke.mockImplementation(async (_name, { body }) => body.discussion?.person === "ada"
    ? new Promise(resolve => { finishAda = resolve; })
    : { data: { reply: "Bea reply" }, error: null });
  showPage({ discussions: true });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, options) => url === "/api/chat/stop"
    ? new Response(JSON.stringify({ error: "The reply is still running." }), { status: 409 })
    : normalFetch(url, options));
  const prepareAda = await screen.findByRole("button", { name: "<b>Prepare</b> for Ada" }, WAIT);
  fireEvent.click(prepareAda);
  await sendProposal(DISCUSS);
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce(), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Prepare for Bea" }));
  await sendProposal(DISCUSS);
  await screen.findByText("Bea reply", undefined, WAIT);
  fireEvent.click(prepareAda);
  fireEvent.click(await screen.findByRole("button", { name: "Stop reply" }, WAIT));
  await screen.findByText("The reply is still running.", undefined, WAIT);
  await act(async () => finishAda({ data: { reply: "Ada eventually replied" }, error: null }));
  await screen.findByText("Ada eventually replied", undefined, WAIT);
  expect(screen.queryByText("The reply is still running.")).toBeNull();
});

it("revises a list in place after focus moves to another editor and uses the revised token", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "Review the list.", proposal: listPreview }, error: null })
    .mockResolvedValueOnce({ data: { reply: "Here is the revised list.", proposal: {
      ...listPreview, id: "revised-list", token: "revised-list-token",
      fields: [{ ...listPreview.fields[0], value: ["pears"] }],
    } }, error: null });
  const { writes } = showPage();
  const discussion = await screen.findByRole("button", { name: "Discuss with Godspeed about Likes" }, WAIT);
  const add = screen.getByRole("button", { name: "Add" });
  expect(add.compareDocumentPosition(discussion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await discuss("Likes");
  const likes = within(document.getElementById("addon-part-likes")!);
  const review = await likes.findByRole("region", { name: "Review Godspeed’s draft" }, WAIT);
  expect(review).toHaveTextContent("Godspeed suggests this for Likes. Your page has not changed.");
  fireEvent.focus(screen.getByRole("textbox", { name: "About" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Use a different fruit" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Here is the revised list.", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({ field: "likes", proposal_id: "list" });
  expect(likes.getByRole("textbox", { name: "Likes 1" })).toHaveValue("pears");
  expect(writes).toEqual([]);
  fireEvent.click(likes.getByRole("button", { name: "Use this list" }));
  await likes.findByText("Suggestion saved.", undefined, WAIT);
  expect(writes).toEqual([{ operation: "accept", page: "profile", token: "revised-list-token" }]);
});

it.each([
  { kind: "text", field: "About", id: "about", proposal: preview, editor: "About", failure: "expired" },
  { kind: "list", field: "Likes", id: "likes", proposal: listPreview, editor: "Likes 1", failure: "expired" },
  { kind: "text", field: "About", id: "about", proposal: preview, editor: "About", failure: "conflict" },
  { kind: "list", field: "Likes", id: "likes", proposal: listPreview, editor: "Likes 1", failure: "conflict" },
] as const)("keeps the $kind editor's values and scopes $failure feedback to its field", async ({ kind, field, id, proposal, editor, failure }) => {
  invoke.mockResolvedValueOnce({ data: { reply: "Review the suggestion.", proposal }, error: null });
  const { writes } = showPage({ acceptFailure: failure });
  await discuss(field);
  const card = within(document.getElementById(`addon-part-${id}`)!);
  const useName = `Use this ${kind}`;
  await card.findByRole("button", { name: useName }, WAIT);
  expect(card.getByRole("region")).toHaveTextContent(`Godspeed suggests this for ${field}. Your page has not changed.`);
  fireEvent.change(card.getByRole("textbox", { name: editor }), { target: { value: " My wording " } });
  await waitFor(() => expect(card.getByRole("button", { name: useName })).toBeEnabled(), WAIT);
  expect(writes.map(write => write.operation)).toEqual(["prepare"]);
  expect(card.getByRole("textbox", { name: editor })).toHaveValue("My wording");
  fireEvent.click(card.getByRole("button", { name: useName }));
  expect(await card.findByRole("alert", {}, WAIT)).toHaveTextContent(
    failure === "expired" ? "This suggestion expired." : "The source changed. Your edits are kept.",
  );
  expect(card.getByRole("textbox", { name: editor })).toHaveValue("My wording");
  if (failure === "expired") {
    expect(card.queryByRole("button", { name: useName })).toBeNull();
    fireEvent.click(card.getByRole("button", { name: "Prepare again" }));
    await waitFor(() => expect(card.getByRole("button", { name: useName })).toBeEnabled(), WAIT);
    expect(writes.at(-1)).toMatchObject({ operation: "prepare", previous: { id: proposal.id } });
  }
  expect(writes.filter(write => write.operation === "accept")).toEqual([{ operation: "accept", page: "profile", token: "checked" }]);
  fireEvent.click(card.getByRole("button", { name: "Keep what I have" }));
  expect(card.getByRole("textbox", { name: editor })).toHaveValue(kind === "text" ? "Original" : "tea");
  expect(card.queryByRole("alert")).toBeNull();
});

it("scrolls to each navigation anchor once, including across a checked save and refresh", async () => {
  const scrolled: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true, value(this: HTMLElement) { scrolled.push(this.id); },
  });
  try {
    invoke.mockResolvedValueOnce({ data: { reply: "Review the suggestion.", proposal: preview }, error: null });
    showPage({ anchor: true });
    await waitFor(() => expect(scrolled).toEqual(["addon-part-about"]), WAIT);
    await discuss("About");
    fireEvent.click(await screen.findByRole("button", { name: "Use this text" }, WAIT));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("My revised draft"), WAIT);
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(scrolled).toEqual(["addon-part-about"]);
    fireEvent.click(screen.getByRole("link", { name: "Jump to Likes" }));
    await waitFor(() => expect(scrolled).toEqual(["addon-part-about", "addon-part-likes"]), WAIT);
  } finally {
    if (previous) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", previous);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it("reviews multiple explicit targets together and accepts the group token only once", async () => {
  const group = { ...preview, token: "group-token", fields: [
    preview.fields[0], { ...listPreview.fields[0], value: ["pears"] },
  ] };
  invoke.mockResolvedValueOnce({ data: { reply: "Review both fields.", proposal: group }, error: null });
  const { writes } = showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Chat with Godspeed about this page" }, WAIT));
  const message = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(message, { target: { value: "Revise About and Likes" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  const review = await screen.findByRole("region", { name: "Review Godspeed’s draft" }, WAIT);
  expect(review.closest("#addon-part-about, #addon-part-likes")).toBeNull();
  expect(review).toHaveTextContent("Draft text");
  expect(review).toHaveTextContent("pears");
  expect(writes).toEqual([]);
  fireEvent.click(within(review).getByRole("button", { name: "Use these changes" }));
  await screen.findByText("Suggestion saved.", undefined, WAIT);
  expect(writes).toEqual([{ operation: "accept", page: "profile", token: "group-token" }]);
});

it("reopens a closed dock to continue the suggestion it displays", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "Review the field.", proposal: preview }, error: null })
    .mockResolvedValueOnce({ data: { reply: "What would you change?" }, error: null });
  showPage();
  await discuss("About");
  await screen.findByRole("button", { name: "Use this text" }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Close the chat" }));
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about About" }));
  const box = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  expect(box).toBeVisible();
  expect(screen.getByRole("button", { name: "Close the chat" })).toHaveAttribute("aria-expanded", "true");
  await waitFor(() => expect(box).toHaveValue(proposal("About")), WAIT);
  await waitFor(() => expect(box).toHaveFocus(), WAIT);
  expect(invoke).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("What would you change?", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({ field: "about", proposal_id: "draft" });
});

it.each([
  ["Text", "about", preview], ["List", "likes", listPreview],
] as const)("names an unlabeled %s consistently", async (label, field, draft) => {
  invoke.mockResolvedValueOnce({ data: { reply: "Review the field.", proposal: draft }, error: null });
  showPage({ unlabeled: true });
  await discuss(label);
  const review = await screen.findByRole("region", { name: "Review Godspeed’s draft" }, WAIT);
  expect(review).toHaveTextContent("Godspeed suggests this for " + label + ".");
  expect(screen.getByText("Talking with Godspeed about " + label + ".")).toBeVisible();
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({ field, message: proposal(label) });
});

it("leaves the editor available at a malformed part anchor", async () => {
  showPage({ anchor: "#addon-part-%" });
  expect(await screen.findByRole("textbox", { name: "About" }, WAIT)).toHaveValue("Original");
});

it("keeps Use unavailable after remount and a failed recovery of an expired draft", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "Review the field.", proposal: preview }, error: null });
  const { writes } = showPage({ acceptFailure: "expired" });
  const fetchNormally = vi.mocked(fetch).getMockImplementation()!;
  let failPrepare = true;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (failPrepare && String(url).endsWith("/field-proposal") && JSON.parse(String(options?.body)).operation === "prepare") {
      return new Response(JSON.stringify({ error: "Checking is offline." }), { status: 503 });
    }
    return fetchNormally(url, options);
  });
  await discuss("About");
  fireEvent.click(await screen.findByRole("button", { name: "Use this text" }, WAIT));
  await screen.findByText("This suggestion expired.", undefined, WAIT);
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  await screen.findByText("Notebook home", undefined, WAIT);
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  fireEvent.click(await screen.findByRole("button", { name: "Prepare again" }, WAIT));
  expect(await screen.findByRole("alert", {}, WAIT)).toHaveTextContent("This suggestion expired.");
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Checking is offline."), WAIT);
  expect(screen.queryByRole("button", { name: "Use this text" })).toBeNull();
  failPrepare = false;
  fireEvent.click(screen.getByRole("button", { name: "Prepare again" }));
  await screen.findByRole("button", { name: "Use this text" }, WAIT);
  expect(writes.map(write => write.operation)).toEqual(["accept", "prepare"]);
});

it.each(["refused", "unusable"])("shows a %s focused failure in its field and retries it with the same target", async kind => {
  let fail!: () => void;
  invoke.mockImplementationOnce(() => new Promise((resolve, reject) => {
    fail = kind === "refused"
      ? () => reject(new Error("About did not answer."))
      : () => resolve({ data: null, error: null });
  }));
  invoke.mockResolvedValueOnce({ data: { reply: "Likes discussion." }, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "About retry." }, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "About follow-up." }, error: null });
  const { writes } = showPage();
  await discuss("About");
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce(), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about Likes" }));
  const box = screen.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box).toHaveValue(proposal("Likes")), WAIT);
  await act(async () => fail());
  const about = within(document.getElementById("addon-part-about")!);
  const likes = within(document.getElementById("addon-part-likes")!);
  await waitFor(() => expect(about.getByRole("alert")).toHaveTextContent(kind === "refused" ? "About did not answer." : "its answer could not be used"), WAIT);
  // The failed question stays on its message; it does not push the proposal out of the box.
  expect(box).toHaveValue(proposal("Likes"));
  expect(invoke).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Likes discussion.", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({ field: "likes", message: proposal("Likes") });
  expect(about.getByRole("alert")).toBeVisible();
  expect(likes.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Send again" }));
  await screen.findByText("About retry.", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({ field: "about", message: proposal("About") });
  expect(screen.getByText("Talking with Godspeed about About.")).toBeVisible();
  fireEvent.change(box, { target: { value: "Try a warmer tone." } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("About follow-up.", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({ field: "about", message: "Try a warmer tone." });
  expect(writes).toEqual([]);
});

it.each([
  ["Discuss with Godspeed about About", "about", "Can you help me with About?"],
  ["Talk to Godspeed about a date", undefined, "I want help with a person or date."],
])("restores the text and target together when the %s question fails after the box is emptied", async (starter, field, prompt) => {
  let rejectStarter!: (error: Error) => void;
  invoke.mockImplementationOnce(() => new Promise((_, reject) => { rejectStarter = reject; }));
  invoke.mockResolvedValueOnce({ data: { reply: "Original discussion resumed." }, error: null });
  showPage();
  fireEvent.click(await screen.findByRole("button", { name: "Chat with Godspeed about this page" }, WAIT));
  const composer = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  const topic = `Talking with Godspeed about ${field ? "About" : "a date"}.`;
  fireEvent.change(composer, { target: { value: "Unsent text" } });
  fireEvent.click(screen.getByRole("button", { name: starter }));
  await screen.findByText(topic, undefined, WAIT);
  expect(composer).toHaveValue("Unsent text");
  fireEvent.change(composer, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: starter }));
  await waitFor(() => expect(composer).toHaveValue(prompt), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce(), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about Likes" }));
  await waitFor(() => expect(composer).toHaveValue(proposal("Likes")), WAIT);
  fireEvent.change(composer, { target: { value: "" } });
  await act(async () => rejectStarter(new Error("The discussion failed.")));
  await waitFor(() => expect(composer).toHaveValue(prompt), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Original discussion resumed.", undefined, WAIT);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke.mock.lastCall?.[1].body.field).toBe(field);
  expect(invoke.mock.lastCall?.[1].body.message).toBe(prompt);
  expect(screen.getByText(topic)).toBeVisible();
});

it.each(["composer", "transcript"])("keeps an editor-derived retry target for the next send through the %s", async method => {
  if (method === "composer") invoke.mockRejectedValueOnce(new Error("Original attempt failed."));
  else invoke.mockResolvedValueOnce({ data: null, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "Retry answered." }, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "Follow-up answered." }, error: null });
  showPage();
  fireEvent.focus(await screen.findByRole("textbox", { name: "About" }, WAIT));
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  const composer = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(composer, { target: { value: "Original question" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findAllByText(method === "composer" ? "Original attempt failed." : "Send again", undefined, WAIT);
  fireEvent.focus(screen.getByRole("textbox", { name: "Summary" }));
  fireEvent.click(screen.getByRole("button", { name: method === "composer" ? "Send message" : "Send again" }));
  await screen.findByText("Retry answered.", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({ field: "about", message: "Original question" });
  // The page chat carries the field last edited, but it is not that field's own conversation.
  expect(invoke.mock.calls.map(([, request]) => request.body.field_chat)).toEqual([undefined, undefined]);
  expect(screen.getByText("Talking with Godspeed about About.")).toBeVisible();
  fireEvent.change(composer, { target: { value: "Follow-up" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Follow-up answered.", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({ field: "about", message: "Follow-up" });
});

it.each(["composer", "transcript"])("revises the visible suggestion after an editor-derived retry through the %s", async method => {
  const replacement = {
    ...preview, id: "replacement", token: "replacement-token",
    fields: preview.fields.map(field => ({ ...field, value: "Warmer draft" })),
  };
  const followUp = {
    ...replacement, id: "follow-up", token: "follow-up-token",
    fields: replacement.fields.map(field => ({ ...field, value: "Warmest draft" })),
  };
  invoke.mockResolvedValueOnce({ data: { reply: "Initial suggestion.", proposal: preview }, error: null });
  if (method === "composer") invoke.mockRejectedValueOnce(new Error("Revision failed."));
  else invoke.mockResolvedValueOnce({ data: null, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "Revision answered.", proposal: replacement }, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "Follow-up answered.", proposal: followUp }, error: null });
  const { writes } = showPage();
  const aboutInput = await screen.findByRole("textbox", { name: "About" }, WAIT);
  const about = within(document.getElementById("addon-part-about")!);
  fireEvent.focus(aboutInput);
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  const composer = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(composer, { target: { value: "Make a suggestion" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await about.findByRole("button", { name: "Use this text" }, WAIT);

  fireEvent.change(composer, { target: { value: "Make it warmer" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findAllByText(method === "composer" ? "Revision failed." : "Send again", undefined, WAIT);
  fireEvent.focus(screen.getByRole("textbox", { name: "Summary" }));
  fireEvent.click(screen.getByRole("button", { name: method === "composer" ? "Send message" : "Send again" }));
  await screen.findByText("Revision answered.", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({
    field: "about", proposal_id: "draft", message: "Make it warmer",
  });
  expect(about.getByRole("textbox", { name: "About" })).toHaveValue("Warmer draft");
  expect(screen.queryByRole("button", { name: "Review later draft" })).toBeNull();

  fireEvent.change(composer, { target: { value: "One more revision" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Follow-up answered.", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({
    field: "about", proposal_id: "replacement", message: "One more revision",
  });
  expect(about.getByRole("textbox", { name: "About" })).toHaveValue("Warmest draft");
  expect(writes.filter(write => write.operation === "accept")).toEqual([]);
});

it.each([
  ["composer", "Discuss with Godspeed about Likes", "likes", "Likes", "Can you help me with Likes?"],
  ["transcript", "Discuss with Godspeed about Likes", "likes", "Likes", "Can you help me with Likes?"],
  ["composer", "Talk to Godspeed about a date", undefined, "a date", "I want help with a person or date."],
  ["transcript", "Talk to Godspeed about a date", undefined, "a date", "I want help with a person or date."],
])("preserves the newer topic for a %s retry while opening %s", async (method, start, field, topic, question) => {
  if (method === "composer") invoke.mockRejectedValueOnce(new Error("Original attempt failed."));
  else invoke.mockResolvedValueOnce({ data: null, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "Retry answered." }, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "New question answered." }, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "Follow-up answered." }, error: null });
  showPage();
  const about = await screen.findByRole("textbox", { name: "About" }, WAIT);
  await discuss("About");
  await screen.findAllByText(method === "composer" ? "Original attempt failed." : "Send again", undefined, WAIT);
  const fetchPage = fetch;
  let finish!: () => void;
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) => url.endsWith("/field")
    ? new Promise<Response>(resolve => { finish = () => resolve(new Response(JSON.stringify({ value: "Manual edit" }))); })
    : fetchPage(url, options));
  fireEvent.change(about, { target: { value: "Manual edit" } });
  fireEvent.click(screen.getByRole("button", { name: method === "composer" ? "Send message" : "Send again" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"), WAIT);
  fireEvent.click(screen.getByRole("button", { name: start }));
  const box = screen.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box).toHaveValue(question), WAIT);
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  await screen.findByText("Retry answered.", undefined, WAIT);
  expect(screen.getByText(`Talking with Godspeed about ${topic}.`)).toBeVisible();
  expect(box).toHaveValue(question);
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("New question answered.", undefined, WAIT);
  expect(invoke.mock.calls.slice(1).map(([, request]) => request.body.field)).toEqual(["about", field]);
  expect(screen.getByText(`Talking with Godspeed about ${topic}.`)).toBeVisible();
  fireEvent.change(box, { target: { value: "Follow-up" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Follow-up answered.", undefined, WAIT);
  expect(invoke.mock.lastCall?.[1].body).toMatchObject({ field, message: "Follow-up" });
});
