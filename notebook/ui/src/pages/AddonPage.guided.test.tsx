// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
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

function show({ about = "", url = "/dashboard/addons/guided/profile", steps = false, linked = false, listLikes = false } = {}) {
  const writes: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (route: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(String(options.body)) : null;
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (route.endsWith("/pages/profile")) return json({
      id: "profile", title: "Profile", parts: [
        ...(steps ? [{ kind: "steps", steps: [{ title: "About", state: "done" }, { title: "Likes", state: "current" }] }] : []),
        { id: "about", kind: "text", label: "About", guide: "Say who you are. Keep it warm. Never invent anything.", binding: "a", aiEligible: true, value: about },
        ...(linked ? [{ id: "alias", kind: "text", label: "Linked summary", binding: "alias", aiEligible: true, value: about }] : []),
        { id: "likes", kind: "list", title: "Likes", guide: "List what you enjoy.", binding: "l", aiEligible: true, items: ["tea"] },
        { id: "private", kind: "text", label: "Contact", binding: "p", aiEligible: false, value: "" },
      ],
    });
    if (route.endsWith("/field") || route.endsWith("/field-proposal")) {
      writes.push(body);
      if (body.operation === "prepare") return json({ state: "ready", proposal: { ...proposalFor(body.id.replace("draft-", ""), "x", listLikes), id: body.id, token: "checked" } });
      return json({ state: "saved", warnings: [] });
    }
    return json({ connected: true, usable: true, models: [] });
  }));
  render(<QueryClientProvider client={new QueryClient()}><AddonDraftsProvider>
    <MemoryRouter initialEntries={[url]}>
      <Routes><Route path="/dashboard/addons/:id/:page" element={<AddonPage />} /></Routes>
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

it.each([false, true])("Skip and Stop leave fields untouched (list draft: %s)", async listLikes => {
  invoke.mockImplementation(async (_name: string, { body }: { body: { field: string } }) =>
    ({ data: { reply: "Here is a draft.", proposal: proposalFor(body.field, body.field, listLikes) } }));
  const writes = show({ listLikes });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: "Save draft and next" }, WAIT);
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Draft for about");
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("");
  await waitFor(() => expect(asked().map(b => b.field)).toEqual(["about", "likes"]), WAIT);
  if (listLikes) await screen.findByRole("button", { name: "Save draft and next" }, WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  if (listLikes) expect(screen.queryByRole("region", { name: "Review Godspeed’s draft" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
  expect(screen.getByRole("button", { name: "Lead me through" })).toBeVisible();
  expect(writes.filter(w => w.operation === "accept" || w.part)).toEqual([]);
});

it("Save draft and next saves only that draft, then moves to the next field", async () => {
  const writes = show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  const next = await screen.findByRole("button", { name: "Save draft and next" }, WAIT);
  await waitFor(() => expect(next).toBeEnabled(), WAIT);
  fireEvent.click(next);
  expect(await screen.findByText(/Step 2 of 2: Likes/, undefined, WAIT)).toBeVisible();
  expect(writes.filter(w => w.operation === "accept")).toHaveLength(1);
});

it("?guide=1 starts the walk by itself", async () => {
  show({ url: "/dashboard/addons/guided/profile?guide=1" });
  expect(await screen.findByRole("region", { name: "Guided walk" }, WAIT)).toHaveTextContent("Step 1 of 2: About");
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
  await screen.findByRole("button", { name: "Save draft and next" }, WAIT);
  await chat("stop");
  expect(screen.queryByRole("region", { name: "Review Godspeed’s draft" })).toBeNull();
  expect(asked()).toHaveLength(3);
  expect(writes.filter(w => w.operation === "accept" || w.part)).toEqual([]);
});

it("ignores a walkthrough response from an earlier visit to the same field", async () => {
  let complete!: (value: unknown) => void;
  invoke.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await waitFor(() => expect(asked()).toHaveLength(1), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  await screen.findByRole("button", { name: "Save draft and next" }, WAIT);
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
  await screen.findByRole("button", { name: "Save draft and next" }, WAIT);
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
  expect(review).toHaveTextContent("Saving changes these fields together.");
  expect(review).toHaveTextContent("Linked summary");
  expect(screen.getByRole("textbox", { name: "Linked summary" })).toHaveValue("Draft for About");
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(review).not.toBeInTheDocument(), WAIT);
  expect(writes).toEqual([{ page: "profile", operation: "accept", token: "preview" }]);
});

it("shares Back, Next and Skip with chat and never approves a draft through movement", async () => {
  const writes = show({ listLikes: true });
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  await screen.findByRole("button", { name: "Save draft and next" }, WAIT);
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

  fireEvent.click(await screen.findByRole("button", { name: "Save draft and next" }, WAIT));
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
  fireEvent.click(await screen.findByRole("button", { name: "Save draft and next" }, WAIT));
  for (const command of ["Next", "Skip", "Back", "Stop"]) {
    expect(screen.getByRole("button", { name: command, exact: true })).toBeDisabled();
    await chat(command.toLowerCase());
  }
  expect(screen.getByRole("region", { name: "Guided walk" })).toHaveTextContent("Step 2 of 2: Likes");
  expect(screen.getAllByText("Wait until the draft is saved.")).toHaveLength(4);
  expect(asked()).toHaveLength(1);
  await act(async () => finish(new Response(JSON.stringify({ state: "saved", warnings: [] }))));
  expect(screen.queryByRole("region", { name: "Guided walk" })).toBeNull();
});
