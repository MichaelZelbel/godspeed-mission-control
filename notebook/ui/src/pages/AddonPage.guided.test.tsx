// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import AddonPage from "./AddonPage";
import { AddonDraftsProvider } from "@/components/addons/AddonDrafts";
import { WAIT } from "@/test/wait-limits";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" }, session: {} }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
vi.mock("@/components/chat/ChatMarkdown", () => ({ default: ({ children }: { children: string }) => <p>{children}</p> }));

const proposalFor = (id: string, label: string, listLikes = false) => ({
  id: "draft-" + id, token: "preview", baseline: "original",
  fields: [{ id, label, value: listLikes && id === "likes" ? ["Draft for " + label] : "Draft for " + label, explicit: true }],
});

function show({ about = "", url = "/dashboard/addons/guided/profile", steps = false, linked = false, listLikes = false, walk = undefined as boolean | undefined, prepare = undefined as (() => Promise<Response>) | undefined } = {}) {
  const writes: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (route: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null;
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (route.endsWith("/pages/profile")) return json({
      id: "profile", title: "Profile", walk, parts: [
        ...(steps ? [{ kind: "steps", id: "progress", steps: [{ title: "About", state: "done" }, { title: "Likes", state: "current" }] }] : []),
        { id: "about", kind: "text", label: "About", guide: "Say who you are. Keep it warm. Never invent anything.", binding: "a", aiEligible: true, value: about },
        ...(linked ? [{ id: "alias", kind: "text", label: "Linked summary", binding: "alias", aiEligible: true, value: about }] : []),
        { id: "likes", kind: "list", title: "Likes", guide: "List what you enjoy.", binding: "l", aiEligible: true, items: ["tea"] },
        { id: "private", kind: "text", label: "Contact", binding: "p", aiEligible: false, value: "" },
      ],
    });
    if (route.endsWith("/field") || route.endsWith("/field-proposal")) {
      writes.push(body);
      if (body.operation === "prepare") {
        if (prepare) return prepare();
        const field = body.id.replace("draft-", "");
        return json({ state: "ready", proposal: { id: body.id, token: "checked", baseline: "original",
          fields: [{ id: field, label: field, value: body.values[field], explicit: true }],
        } });
      }
      return json({ state: "saved", warnings: [] });
    }
    return json({ connected: true, usable: true, models: [] });
  }));
  render(<QueryClientProvider client={new QueryClient()}><AddonDraftsProvider>
    <MemoryRouter initialEntries={[url]}>
      <Link to="/">Leave page</Link>
      <Link to="/dashboard/addons/guided/profile">Return to page</Link>
      <Routes><Route path="/dashboard/addons/:id/:page" element={<AddonPage />} />
        <Route path="/" element={<p>Notebook home</p>} /></Routes>
    </MemoryRouter>
  </AddonDraftsProvider></QueryClientProvider>);
  return writes;
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (_name: string, { body }: { body: { field: string } }) =>
    ({ data: { reply: "Here is a draft.", proposal: proposalFor(body.field, body.field) }, error: null }));
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const asked = () => invoke.mock.calls.map(([, { body }]) => body);

it("starts at the first empty field, shows its guide, drafts there, and writes nothing", async () => {
  const writes = show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  const panel = await screen.findByRole("region", { name: "Guided walk" }, WAIT);
  expect(panel).toHaveTextContent("Step 1 of 2: About");
  expect(panel).toHaveTextContent("Say who you are. Keep it warm.");
  expect(panel).not.toHaveTextContent("Never invent");
  await waitFor(() => expect(asked()).toEqual([expect.objectContaining({ field: "about", draft: true })]), WAIT);
  expect(writes.filter(w => w.operation === "accept")).toEqual([]);
});

it("starts at the first field that is not done when earlier fields are filled", async () => {
  show({ about: "Already written.", steps: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  expect(await screen.findByRole("region", { name: "Guided walk" }, WAIT)).toHaveTextContent("Step 2 of 2: Likes");
  await waitFor(() => expect(asked()).toEqual([expect.objectContaining({ field: "likes", draft: true })]), WAIT);
});

it("Skip leaves a field untouched, moves on, and Stop ends the walk without writing", async () => {
  const writes = show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for about");
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("");
  await waitFor(() => expect(asked().map(b => b.field)).toEqual(["about", "likes"]), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
  expect(screen.getByRole("button", { name: "Lead me through" })).toBeVisible();
  expect(writes.filter(w => w.operation === "accept" || w.part)).toEqual([]);
});

it("keeps a guided list draft reviewable after Stop until explicitly saved", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "Here is a draft.", proposal: proposalFor("likes", "Likes", true) } });
  const writes = show({ about: "Already written.", steps: true, listLikes: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
  expect(screen.getByRole("region", { name: "Review Godspeed’s draft" })).toBeVisible();
  expect(screen.getByDisplayValue("Draft for Likes")).toBeVisible();
  expect(writes.filter(w => w.operation === "accept" || w.part)).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "Use this list" }));
  await waitFor(() => expect(writes.filter(w => w.operation === "accept" || w.part)).toEqual([
    { page: "profile", operation: "accept", token: "preview" },
  ]), WAIT);
});

it("keeps a ready guided draft when leaving and returning without saving", async () => {
  const writes = show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  expect(await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT)).toBeEnabled();
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for about");

  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  expect(screen.getByText("Notebook home")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));

  expect(await screen.findByRole("textbox", { name: "About" }, WAIT)).toHaveValue("Draft for about");
  expect(screen.getByRole("region", { name: "Review Godspeed’s draft" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Use this text" })).toBeEnabled();
  expect(writes.filter(w => w.operation === "accept" || w.part)).toEqual([]);
});

it("Use and next saves only that draft, then moves to the next field", async () => {
  const writes = show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  const next = await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  await waitFor(() => expect(next).toBeEnabled(), WAIT);
  fireEvent.click(next);
  expect(await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT)).toBeVisible();
  expect(writes.filter(w => w.operation === "accept")).toHaveLength(1);
});

it.each([true, undefined])("?guide=1 starts the walk by itself with walk=%s", async walk => {
  show({ walk, url: "/dashboard/addons/guided/profile?guide=1" });
  expect(await screen.findByRole("region", { name: "Guided walk" }, WAIT)).toHaveTextContent("Step 1 of 2: About");
});

it("an opted-out page ignores the guide query and offers no walk control", async () => {
  const writes = show({ walk: false, url: "/dashboard/addons/guided/profile?guide=1" });
  await screen.findByRole("textbox", { name: "About" }, WAIT);
  expect(screen.queryByRole("button", { name: "Lead me through" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
  expect(asked()).toEqual([]);
  expect(writes).toEqual([]);
});

it("a live opt-out stops guiding, retains the draft and ignores the departed reply", async () => {
  let complete!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const writes = show({ walk: true });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await waitFor(() => expect(asked()).toHaveLength(1), WAIT);
  await act(async () => complete({ data: { reply: "Here is a draft.", proposal: proposalFor("about", "About") } }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for About"), WAIT);
  invoke.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  await chat("Can we revise this?");
  await waitFor(() => expect(asked()).toHaveLength(2), WAIT);

  vi.mocked(fetch).mockImplementation(async (url, options) => {
    const response = await normalFetch(url, options);
    if (!String(url).endsWith("/pages/profile")) return response;
    return new Response(JSON.stringify({ ...await response.json(), walk: false }));
  });
  fireEvent.focus(window);
  await waitFor(() => expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull(), WAIT);
  expect(screen.queryByRole("button", { name: "Lead me through" })).toBeNull();
  await act(async () => complete({ data: { reply: "Late reply", proposal: proposalFor("about", "Late") } }));
  expect(screen.queryByText("Late reply")).toBeNull();
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for About");
  expect(writes).toEqual([]);
});

async function chat(text: string) {
  const message = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(message, { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}

it("takes a bare answer into a field preview and navigates through chat without saving", async () => {
  invoke.mockImplementationOnce(async () => ({ data: { reply: "Where do you live?", walkQuestion: "question-id" } }));
  const writes = show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByText("Where do you live?", undefined, WAIT);
  await chat("Riga");
  await waitFor(() => expect(asked()[1]).toMatchObject({ message: "Riga", guided: true, field: "about", walk_question: "question-id" }), WAIT);
  await waitFor(() => expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for about"), WAIT);
  await chat("next");
  expect(await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT)).toBeVisible();
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  await chat("stop");
  expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
  expect(screen.getByRole("region", { name: "Review Godspeed’s draft" })).toBeVisible();
  expect(asked()).toHaveLength(3);
  expect(writes.filter(w => w.operation === "accept" || w.part)).toEqual([]);
});

it("keeps a live walkthrough question after retrying an earlier field discussion", async () => {
  invoke.mockRejectedValueOnce(new Error("About did not answer."));
  invoke.mockResolvedValueOnce({ data: { reply: "What do you enjoy?", walkQuestion: "likes-question" }, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "About retry answered." }, error: null });
  invoke.mockResolvedValueOnce({ data: { reply: "Likes answer received." }, error: null });
  show({ about: "Already written.", steps: true });

  fireEvent.focus(await screen.findByRole("textbox", { name: "About" }, WAIT));
  fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
  await chat("Earlier About question");
  await screen.findAllByText("About did not answer.", undefined, WAIT);

  fireEvent.click(screen.getByRole("button", { name: "Lead me through" }));
  await screen.findByText("What do you enjoy?", undefined, WAIT);
  expect(screen.getByRole("region", { name: "Guided walk" })).toHaveTextContent("Step 2 of 2: Likes");

  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("About retry answered.", undefined, WAIT);
  expect(asked()[2]).toMatchObject({ field: "about", message: "Earlier About question", guided: undefined });
  expect(screen.queryByText("Talking with Godspeed about About.")).toBeNull();

  await chat("Coffee and walks");
  await screen.findByText("Likes answer received.", undefined, WAIT);
  expect(asked()[3]).toMatchObject({
    field: "likes", message: "Coffee and walks", guided: true, walk_question: "likes-question",
  });
});

it("ignores a walkthrough response from an earlier visit to the same field", async () => {
  let complete!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await waitFor(() => expect(asked()).toHaveLength(1), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for about"), WAIT);
  await act(async () => complete({ data: { reply: "Late", proposal: proposalFor("about", "About") } }));
  expect(screen.queryByText("Late")).toBeNull();
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for about");
  expect(screen.queryByText(/Another draft is ready/)).toBeNull();
});

it("keeps the person's changes to a walkthrough draft after Stop", async () => {
  const writes = show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  const about = screen.getByRole("textbox", { name: "About" });
  fireEvent.change(about, { target: { value: "My wording." } });
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(about).toHaveValue("My wording.");
  expect(writes.filter(w => w.operation === "accept" || w.part)).toEqual([]);
});


it("shows the linked effect and saves the whole guided draft with one confirmation", async () => {
  const draft = proposalFor("about", "About");
  invoke.mockResolvedValueOnce({ data: { reply: "Here is a draft.", proposal: {
    ...draft, fields: [...draft.fields, { id: "alias", label: "Linked summary", value: "Draft for About", explicit: false }],
  } } });
  const writes = show({ linked: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  const review = await screen.findByRole("region", { name: "Review Godspeed’s draft" }, WAIT);
  expect(review).toHaveTextContent("Use saves these changes together.");
  expect(review).toHaveTextContent("Linked summary");
  expect(screen.getByRole("textbox", { name: "Linked summary" })).toHaveValue("Draft for About");
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Use this text" }));
  await waitFor(() => expect(review).not.toBeInTheDocument(), WAIT);
  expect(writes).toEqual([{ page: "profile", operation: "accept", token: "preview" }]);
});

it("shares Back, Next and Skip with chat and never approves a draft through movement", async () => {
  const writes = show({ listLikes: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  await chat("back");
  await screen.findByText("This is the first field.", undefined, WAIT);

  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT);
  await chat("back");
  await screen.findByText(/Step 1 of 2: About/, undefined, WAIT);
  await chat("skip");
  await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  await screen.findByText(/Step 1 of 2: About/, undefined, WAIT);
  await waitFor(() => expect(asked().map(turn => turn.field)).toEqual(["about", "likes", "about", "likes", "about"]), WAIT);
  expect(writes).toEqual([]);

  fireEvent.click(await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT));
  await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT);
  expect(writes).toEqual([{ page: "profile", operation: "accept", token: "preview" }]);
});

it("blocks button and typed movement while accepting a draft", async () => {
  show({ about: "Already written.", steps: true, listLikes: true });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/field-proposal") && JSON.parse(String(options?.body)).operation === "accept") {
      return new Promise(resolve => { finish = resolve; });
    }
    return normalFetch(url, options);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  fireEvent.click(await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT));
  for (const command of ["Next", "Skip", "Back", "Stop"]) {
    expect(screen.getByRole("button", { name: command })).toBeDisabled();
    await chat(command.toLowerCase());
  }
  expect(screen.getByRole("region", { name: "Guided walk" })).toHaveTextContent("Step 2 of 2: Likes");
  expect(screen.getAllByText("Wait until the draft is saved.")).toHaveLength(4);
  expect(asked()).toHaveLength(1);
  await act(async () => finish(new Response(JSON.stringify({ state: "saved", warnings: [] }))));
  expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
});

it.each([
  ["next", false, /Step 2 of 2: Likes/],
  ["skip", false, /Step 2 of 2: Likes/],
  ["back", true, /Step 1 of 2: About/],
  ["stop", false, null],
] as const)("moves with typed %s while a dock answer is pending", async (command, second, destination) => {
  let complete!: (value: unknown) => void;
  const field = second ? "likes" : "about";
  invoke.mockResolvedValueOnce({ data: { reply: "What should this say?", walkQuestion: "step-question" } });
  invoke.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const writes = show({ about: second ? "Written." : "", steps: second, listLikes: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByText("What should this say?", undefined, WAIT);
  await chat("An answer");
  await waitFor(() => expect(asked()[1]).toMatchObject({ field, walk_question: "step-question" }), WAIT);
  const message = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(message, { target: { value: command } });
  if (command === "skip") fireEvent.keyDown(message, { key: "Enter" });
  else fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  if (destination) await screen.findByText(destination, undefined, WAIT);
  else expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop reply" })).toBeNull();
  await act(async () => complete({ data: { reply: "Obsolete reply", proposal: {
    ...proposalFor(field, field, true), fields: [{ id: field, label: field, value: field === "likes" ? ["Obsolete"] : "Obsolete", explicit: true }],
  } } }));
  expect(screen.queryByText("Obsolete reply")).toBeNull();
  expect(screen.queryByDisplayValue("Obsolete")).toBeNull();
  expect(screen.queryByText(/Another draft is ready/)).toBeNull();
  expect(writes).toEqual([]);
});

it.each([false, true])("keeps edited words while the next field gets a preview (typed answer: %s)", async typed => {
  invoke.mockImplementation(async (_name: string, { body }: { body: { field: string } }) =>
    ({ data: { reply: "Here is a draft.", proposal: proposalFor(body.field, body.field, true) } }));
  if (typed) {
    invoke.mockResolvedValueOnce({ data: { reply: "First draft.", proposal: proposalFor("about", "About") } });
    invoke.mockResolvedValueOnce({ data: { reply: "What do you enjoy?", walkQuestion: "likes-question" } });
  }
  show({ listLikes: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  fireEvent.change(screen.getByRole("textbox", { name: "About" }), { target: { value: "Keep my edits." } });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  if (typed) {
    await screen.findByText("What do you enjoy?", undefined, WAIT);
    await chat("Ceramics");
  }
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  expect(screen.getByRole("textbox", { name: "Likes 1" })).toHaveValue("Draft for likes");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(screen.getByRole("textbox", { name: "Likes 1" })).toHaveValue("Draft for likes");
  fireEvent.click(screen.getByRole("button", { name: "Keep what I have" }));
  fireEvent.click(screen.getByRole("button", { name: "Review later draft" }));
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Keep my edits.");
});

it.each([false, true])("retains and closes a guided question on return (typed question: %s)", async typed => {
  if (typed) invoke.mockResolvedValueOnce({ data: { reply: "Tell me more." } });
  invoke.mockResolvedValueOnce({ data: { reply: "Where do you live?", walkQuestion: "question-id" } });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  if (typed) {
    await screen.findByText("Tell me more.", undefined, WAIT);
    await chat("Draft About.");
  }
  await screen.findByText("Where do you live?", undefined, WAIT);
  expect(screen.queryByText(/This guided question is closed/)).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  fireEvent.click(await screen.findByRole("button", { name: "Chat with Godspeed about this page" }, WAIT));
  expect(await screen.findByText("Where do you live?", undefined, WAIT)).toBeVisible();
  expect(screen.getByText(/This guided question is closed/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Lead me through" })).toBeVisible();
  await chat("Riga");
  await waitFor(() => expect(asked().at(-1)).toMatchObject({ message: "Riga", walk_question: undefined, guided: undefined }), WAIT);
});

it("keeps a resolved question without restart advice on return", async () => {
  invoke.mockResolvedValueOnce({ data: { reply: "Where do you live?", walkQuestion: "question-id" } });
  const writes = show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByText("Where do you live?", undefined, WAIT);
  await chat("Riga");
  await screen.findByRole("region", { name: "Review Godspeed’s draft" }, WAIT);
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for about");
  expect(screen.queryByText(/This guided question is closed/)).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "Leave page" }));
  fireEvent.click(screen.getByRole("link", { name: "Return to page" }));
  fireEvent.click(await screen.findByRole("button", { name: "Chat with Godspeed about this page" }, WAIT));
  expect(await screen.findByText("Where do you live?", undefined, WAIT)).toBeVisible();
  expect(screen.getByText("Here is a draft.")).toBeVisible();
  expect(screen.queryByText(/This guided question is closed/)).toBeNull();
  expect(writes.filter(write => write.operation === "accept" || write.part)).toEqual([]);
});

it("keeps a guided continuation through retryable replies and clears it on expiry", async () => {
  for (const data of [
    { reply: "Where do you live?", walkQuestion: "question-id" },
    { reply: "The add-on could not provide guidance. Try again." },
    { reply: "That question expired.", walkQuestionClosed: true },
    { reply: "A fresh turn." },
  ]) invoke.mockResolvedValueOnce({ data });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByText("Where do you live?", undefined, WAIT);
  await chat("Riga");
  await screen.findByText(/could not provide guidance/, undefined, WAIT);
  await chat("Riga");
  await screen.findByText("That question expired.", undefined, WAIT);
  await chat("Riga");
  await screen.findByText("A fresh turn.", undefined, WAIT);
  expect(asked().slice(1).map(turn => turn.walk_question)).toEqual(["question-id", "question-id", undefined]);
});

it("suspends and restores a walk and its draft across a failed page refresh", async () => {
  show();
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let failed = false;
  vi.mocked(fetch).mockImplementation(async (url, options) => failed && String(url).endsWith("/pages/profile")
    ? new Response(JSON.stringify({ error: "Temporarily unavailable" }), { status: 503 }) : normalFetch(url, options));
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  failed = true;
  fireEvent.focus(window);
  await screen.findByText("Temporarily unavailable", undefined, WAIT);
  expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
  failed = false;
  fireEvent.focus(window);
  await screen.findByText(/Step 1 of 2: About/, undefined, WAIT);
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for about");
  expect(asked()).toHaveLength(1);
});

it.each([false, true])("keeps the post-save refresh warning after moving (last step: %s)", async last => {
  const writes = show({ about: last ? "Written." : "", steps: last, listLikes: true });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let failed = false;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/field-proposal") && JSON.parse(String(options?.body)).operation === "accept") failed = true;
    return failed && String(url).endsWith("/pages/profile") ? new Response(null, { status: 503 }) : normalFetch(url, options);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  fireEvent.click(await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT));
  const warning = await screen.findByText("Saved. Reload this page to see the new values.", undefined, WAIT);
  expect(writes.filter(write => write.operation === "accept")).toHaveLength(1);
  failed = false;
  fireEvent.focus(window);
  await waitFor(() => expect(warning).not.toBeInTheDocument(), WAIT);
  if (last) expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
  else await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT);
});


it("keeps a new dock request active when the departed step's request finishes", async () => {
  let retire!: (result: unknown) => void;
  let complete!: (result: unknown) => void;
  invoke.mockResolvedValueOnce({ data: { reply: "Question one?", walkQuestion: "first" } });
  invoke.mockImplementationOnce(() => new Promise(resolve => { retire = resolve; }));
  invoke.mockResolvedValueOnce({ data: { reply: "Question two?", walkQuestion: "second" } });
  invoke.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const writes = show({ listLikes: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByText("Question one?", undefined, WAIT);
  await chat("First answer");
  await waitFor(() => expect(asked()[1]).toMatchObject({ field: "about", walk_question: "first" }), WAIT);
  await chat("next");
  await screen.findByText("Question two?", undefined, WAIT);
  await chat("Second answer");
  await waitFor(() => expect(asked()[3]).toMatchObject({ field: "likes", walk_question: "second" }), WAIT);
  await act(async () => retire({ data: { reply: "Obsolete reply", proposal: proposalFor("about", "obsolete") } }));
  expect(screen.queryByText("Obsolete reply")).toBeNull();
  expect(screen.getByRole("button", { name: "Stop reply" })).toBeVisible();
  await act(async () => complete({ data: { reply: "Successor reply", proposal: proposalFor("likes", "successor", true) } }));
  expect(await screen.findByDisplayValue("Draft for successor", undefined, WAIT)).toBeVisible();
  expect(screen.getByText("Successor reply")).toBeVisible();
  expect(writes).toEqual([]);
});

it.each([false, true])("shows notification failure after saving and moving (last step: %s)", async last => {
  const writes = show({ about: last ? "Written." : "", steps: last, listLikes: true });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/field-proposal") && JSON.parse(String(options?.body)).operation === "accept") {
      await normalFetch(url, options);
      return new Response(JSON.stringify({ state: "saved", warnings: ["The add-on did not refresh."] }));
    }
    return normalFetch(url, options);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  fireEvent.click(await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT));
  if (last) await screen.findByText(/That was the last field/, undefined, WAIT);
  else await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT);
  expect(screen.getByText("The add-on did not refresh.")).toBeVisible();
  expect(writes.filter(write => write.operation === "accept")).toHaveLength(1);
});

it("removes the guided editor when a successful declaration confirms the page disappeared", async () => {
  const writes = show();
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let missing = false;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (url === "/api/addons") return new Response(JSON.stringify({
      addons: [{ id: "guided", installed: true, pages: { pages: [{ id: missing ? "other" : "profile" }] } }],
    }));
    if (missing && String(url).endsWith("/pages/profile")) {
      return new Response(JSON.stringify({ error: "That page is not there.", pageRemoved: true }), { status: 404 });
    }
    return normalFetch(url, options);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  missing = true;
  fireEvent.focus(window);
  expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("That page is not there.");
  expect(screen.queryByRole("textbox", { name: "About" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Review Godspeed’s draft" })).toBeNull();
  expect(writes).toEqual([]);
});

it.each(["save", "focus", "uninstall"])("retires the editor and keeps the committed warning when %s confirms removal", async source => {
  const writes = show();
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let finishStale: (() => void) | undefined;
  let saved = false;
  let detailReads = 0;
  let unavailable = false;
  let failedReads = 0;
  let removed = false;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/field-proposal") && JSON.parse(String(options?.body)).operation === "accept") {
      await normalFetch(url, options);
      saved = true;
      return new Response(JSON.stringify({ state: "saved", warnings: ["The add-on did not refresh."] }));
    }
    if (url === "/api/addons" && removed) return new Response(JSON.stringify({ addons: [] }));
    if (saved && String(url).endsWith("/pages/profile")) {
      detailReads++;
      if (unavailable || removed) {
        failedReads++;
        return new Response(JSON.stringify({ error: "Discovery failed." }), { status: 503 });
      }
      if (detailReads === 1 && source !== "save") {
        const stale = await normalFetch(url, options);
        return new Promise(resolve => { finishStale = () => resolve(stale); });
      }
      return new Response(JSON.stringify({ error: "That page is not there.", pageRemoved: true }), { status: 404 });
    }
    return normalFetch(url, options);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  const save = await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  await waitFor(() => expect(save).toBeEnabled(), WAIT);
  fireEvent.click(save);
  if (source !== "save") {
    await waitFor(() => expect(finishStale).toBeDefined(), WAIT);
    removed = source === "uninstall";
    fireEvent.focus(window);
  }
  const terminal = removed ? "This add-on is no longer available." : "That page is not there.";
  expect(await screen.findByText(terminal, undefined, WAIT)).toBeVisible();
  expect(screen.getByText("The add-on did not refresh.")).toBeVisible();
  unavailable = true;
  if (finishStale) await act(async () => finishStale!());
  fireEvent.focus(window);
  if (!removed) await waitFor(() => expect(failedReads).toBeGreaterThan(0), WAIT);
  expect(screen.getByText(terminal)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "About" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Review Godspeed’s draft" })).toBeNull();
  expect(writes.filter(write => write.operation === "accept")).toHaveLength(1);
});

it.each([503, 404])("retries a temporary %s after Save and drafts the next step", async status => {
  const writes = show({ listLikes: true });
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let saved = false;
  let detailReads = 0;
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (String(url).endsWith("/field-proposal") && JSON.parse(String(options?.body)).operation === "accept") saved = true;
    if (saved && String(url).endsWith("/pages/profile") && ++detailReads === 1) {
      return new Response(JSON.stringify({ error: "Temporarily unavailable" }), { status });
    }
    return normalFetch(url, options);
  });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  fireEvent.click(await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT));
  await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT);
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  expect(asked().map(turn => turn.field)).toEqual(["about", "likes"]);
  expect(writes.filter(write => write.operation === "accept")).toHaveLength(1);
  expect(detailReads).toBeGreaterThanOrEqual(2);
});

it.each([200, 503])("orders a late confirmed removal against a newer %s detail reply", async status => {
  show();
  const normalFetch = vi.mocked(fetch).getMockImplementation()!;
  let reads = 0;
  let finishRemoval!: (response: Response) => void;
  const removal = new Promise<Response>(resolve => { finishRemoval = resolve; });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: /Use this (text|list) and next/ }, WAIT);
  vi.mocked(fetch).mockImplementation(async (url, options) => {
    if (!String(url).endsWith("/pages/profile")) return normalFetch(url, options);
    if (++reads === 1) return removal;
    if (status === 503) return new Response(JSON.stringify({ error: "Discovery failed." }), { status });
    const response = await normalFetch(url, options);
    return new Response(JSON.stringify({ ...await response.json(), title: "New profile" }));
  });
  fireEvent.focus(window);
  await waitFor(() => expect(reads).toBe(1), WAIT);
  fireEvent.focus(window);
  await screen.findByText(status === 503 ? "Discovery failed." : "New profile", undefined, WAIT);
  await act(async () => finishRemoval(new Response(
    JSON.stringify({ error: "That page is not there.", pageRemoved: true }), { status: 404 },
  )));
  if (status === 503) {
    expect(screen.getByRole("alert")).toHaveTextContent("That page is not there.");
    expect(screen.queryByRole("textbox", { name: "About" })).toBeNull();
  } else {
    expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for about");
    expect(screen.queryByRole("alert")).toBeNull();
  }
});


it("sends a different field's discussion without borrowing the running guide step", async () => {
  const writes = show({ listLikes: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: "Use this text and next" }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about Likes" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Can you help me with Likes?"), WAIT);
  expect(asked()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(asked()).toHaveLength(2), WAIT);
  expect(asked()[1]).toMatchObject({ field: "likes", guided: undefined });
  expect(screen.getByRole("region", { name: "Guided walk" })).toHaveTextContent("Step 1 of 2: About");
  expect(writes).toEqual([]);
});

it("steers the walk when Next is typed over a field's proposed question", async () => {
  const writes = show({ listLikes: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: "Use this text and next" }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about Likes" }));
  const box = screen.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box).toHaveValue("Can you help me with Likes?"), WAIT);
  fireEvent.change(box, { target: { value: "Next" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT)).toBeVisible();
  expect(asked().map(body => body.message)).not.toContain("Next");
  expect(writes.filter(w => w.operation === "accept")).toEqual([]);
});

it("keeps a current automatic draft error after an overlapping discussion succeeds", async () => {
  let fail!: (error: Error) => void;
  invoke.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  invoke.mockResolvedValueOnce({ data: { reply: "Let us talk about About." } });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await waitFor(() => expect(asked()).toHaveLength(1), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Discuss with Godspeed about About" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("Can you help me with About?"), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("Let us talk about About.", undefined, WAIT);
  await act(async () => fail(new Error("The automatic draft failed.")));
  expect(screen.getByRole("alert")).toHaveTextContent("The automatic draft failed.");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([
  ["expired", "This suggestion expired."],
  ["conflict", "The source changed."],
  ["offline", "Checking is offline."],
])("keeps a parked draft’s %s check result with its edits", async (state, message) => {
  let settle!: () => void;
  let recover = false;
  const prepare = () => recover ? Promise.resolve(new Response(JSON.stringify({ state: "ready",
    proposal: { ...proposalFor("about", "about", true), fields: [{ id: "about", label: "About", value: "My newer edit", explicit: true }] },
  }))) : new Promise<Response>((resolve, reject) => {
    settle = () => state === "offline" ? reject(new Error(message))
      : resolve(new Response(JSON.stringify({ state, error: message }), { status: 409 }));
  });
  invoke.mockImplementation(async (_name: string, { body }: { body: { field: string } }) =>
    ({ data: { reply: "Here is a draft.", proposal: proposalFor(body.field, body.field, true) }, error: null }));
  const writes = show({ listLikes: true, prepare });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: "Use this text and next" }, WAIT);
  fireEvent.change(screen.getByRole("textbox", { name: "About" }), { target: { value: "My retained edit" } });
  await waitFor(() => expect(settle).toBeTypeOf("function"), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByDisplayValue("Draft for likes", undefined, WAIT);
  expect(screen.getByText(/Another suggestion is waiting to be checked/)).toBeVisible();
  await act(async () => settle());
  expect(screen.getByText(state === "expired" ? /Another suggestion expired/ : /Another suggestion could not be checked/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Use this list" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  fireEvent.click(screen.getByRole("button", { name: "Keep what I have" }));
  fireEvent.click(screen.getByRole("button", { name: "Review later draft" }));
  const about = within(document.getElementById("addon-part-about")!);
  expect(about.getByRole("textbox", { name: "About" })).toHaveValue("My retained edit");
  expect(about.getByRole("alert")).toHaveTextContent(message);
  expect(about.getByRole("button", { name: "Prepare again" })).toBeEnabled();
  expect(about.queryByRole("button", { name: "Use this text" })).toBeNull();
  expect(writes.map(write => write.operation)).toEqual(["prepare"]);
  if (state !== "expired") {
    recover = true;
    fireEvent.change(about.getByRole("textbox", { name: "About" }), { target: { value: "My newer edit" } });
    await waitFor(() => expect(about.getByRole("button", { name: "Use this text" })).toBeEnabled(), WAIT);
    expect(writes.map(write => write.operation)).toEqual(["prepare", "prepare"]);
    expect(writes.at(-1)).toMatchObject({ values: { about: "My newer edit" } });
  }
});
