// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import AddonPage from "./AddonPage";
import { AddonDraftsProvider } from "@/components/addons/AddonDrafts";
import { walkFields, walkStart } from "@/components/addons/AddonWalk";
import { WAIT } from "@/test/wait-limits";

// Godspeed leads the person through an add-on page, field by field (#1184).
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" }, session: {} }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
vi.mock("@/components/chat/ChatMarkdown", () => ({ default: ({ children }: { children: string }) => <p>{children}</p> }));

type Steps = { title: string; state: string }[];
const fieldsPage = (steps: Steps, values: { about?: string; likes?: string[]; summary?: string; contact?: string } = {}) => [
  { kind: "steps", id: "progress", steps },
  { id: "about", kind: "text", label: "About", guide: "A few lines about you.", binding: "about", aiEligible: true, value: values.about ?? "I like walks." },
  { id: "likes", kind: "list", title: "Likes", label: "Likes", guide: "What you enjoy.", binding: "likes", aiEligible: true, base: "", items: values.likes ?? ["tea"] },
  { id: "summary", kind: "text", label: "Summary", guide: "One sentence.", binding: "summary", aiEligible: true, value: values.summary ?? "" },
  { id: "contact", kind: "text", label: "Contact", binding: "contact", aiEligible: false, value: values.contact ?? "" },
];

function showPage(parts: unknown[], path = "/dashboard/addons/wingman/profile") {
  const writes: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.endsWith("/pages/profile")) return json({ id: "profile", title: "Profile", parts });
    if (options?.method === "POST" && url.startsWith("/api/addons/")) {
      writes.push({ url, body: JSON.parse(String(options.body)) });
      return json({ state: "saved", warnings: [], value: "" });
    }
    return json({ connected: true, usable: true, models: [] });
  }));
  render(<QueryClientProvider client={new QueryClient()}><AddonDraftsProvider>
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/dashboard/addons/:id/:page" element={<AddonPage />} /></Routes>
    </MemoryRouter>
  </AddonDraftsProvider></QueryClientProvider>);
  return writes;
}

const drafted = () => invoke.mock.calls.map(([, { body }]) => body).filter((body) => body.draft).map((body) => body.field);
const walkPanel = () => screen.findByRole("region", { name: "Lead me through" }, WAIT);

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (_name: string, { body }: { body: { field?: string; draft?: boolean } }) =>
    ({ data: { reply: body.draft ? `What should ${body.field} say?` : "Ordinary answer" }, error: null }));
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("works out where to start from the page: the first field whose step is not done, or that is empty", () => {
  const parts = fieldsPage([{ title: "About", state: "done" }, { title: "Likes", state: "current" }]);
  expect(walkStart(walkFields(parts))).toBe(1);
  expect(walkStart(walkFields(fieldsPage([{ title: "Likes", state: "done" }])))).toBe(2);
  expect(walkStart(walkFields(fieldsPage([], { likes: [] })))).toBe(1);
  expect(walkStart(walkFields(fieldsPage([], { summary: "Done.", contact: "me@example.org" })))).toBe(-1);
});

it("?guide=1 starts the walk at the first not-done field, moves on with Next, leaves a skipped field and ends cleanly", async () => {
  const writes = showPage(fieldsPage([{ title: "About", state: "done" }, { title: "Likes", state: "current" }]), "/dashboard/addons/wingman/profile?guide=1");
  const panel = await walkPanel();
  expect(within(panel).getByText("Field 2 of 4: Likes")).toBeVisible();
  await waitFor(() => expect(drafted()).toEqual(["likes"]), WAIT);
  expect(await screen.findByText("What should likes say?", { selector: "p" }, WAIT)).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeInTheDocument();

  fireEvent.click(within(panel).getByRole("button", { name: "Next" }));
  expect(within(panel).getByText("Field 3 of 4: Summary")).toBeVisible();
  await waitFor(() => expect(drafted()).toEqual(["likes", "summary"]), WAIT);

  fireEvent.click(within(panel).getByRole("button", { name: "Skip" }));
  expect(within(panel).getByText("Field 4 of 4: Contact")).toBeVisible();
  expect(await screen.findByText(/Godspeed does not see this field/, undefined, WAIT)).toBeInTheDocument();

  fireEvent.click(within(panel).getByRole("button", { name: "Next" }));
  expect(within(panel).getByText("That was the last field.")).toBeVisible();
  fireEvent.click(within(panel).getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("region", { name: "Lead me through" })).toBeNull();
  expect(screen.getByRole("button", { name: "Lead me through" })).toBeVisible();
  // Nothing was written: no field, no draft accepted, and the private field was never drafted.
  expect(drafted()).toEqual(["likes", "summary"]);
  expect(writes).toEqual([]);
  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveValue("");
});

it("a skipped field keeps Godspeed's unsaved draft for review and nothing is written", async () => {
  const proposal = { id: "draft", token: "t", baseline: "b", fields: [{ id: "summary", label: "Summary", value: "Drafted summary.", explicit: true }] };
  invoke.mockImplementation(async (_name: string, { body }: { body: { field?: string } }) =>
    ({ data: { reply: "Here is a draft.", ...(body.field === "summary" ? { proposal } : {}) }, error: null }));
  const writes = showPage(fieldsPage([{ title: "About", state: "done" }, { title: "Likes", state: "done" }]));
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  const panel = await walkPanel();
  expect(within(panel).getByText("Field 3 of 4: Summary")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Summary" })).toHaveValue("Drafted summary."), WAIT);
  fireEvent.click(within(panel).getByRole("button", { name: "Skip" }));
  expect(within(panel).getByText("Field 4 of 4: Contact")).toBeVisible();
  expect(screen.getByRole("region", { name: "Review Godspeed’s draft" })).toBeVisible();
  expect(writes.filter((write) => !String(write.url).endsWith("/field-proposal") || (write.body as { operation?: string }).operation === "accept")).toEqual([]);
});

it("stops cleanly from the panel or with a word in the chat, and moves on when told so in the chat", async () => {
  const writes = showPage(fieldsPage([], { likes: [] }));
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  const panel = await walkPanel();
  expect(within(panel).getByText("Field 2 of 4: Likes")).toBeVisible();
  const message = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  fireEvent.change(message, { target: { value: "weiter" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(within(panel).getByText("Field 3 of 4: Summary")).toBeVisible(), WAIT);
  expect(invoke.mock.calls.some(([, { body }]) => body.message !== undefined)).toBe(false);

  fireEvent.click(within(panel).getByRole("button", { name: "Stop" }));
  expect(screen.queryByRole("region", { name: "Lead me through" })).toBeNull();
  expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("I like walks.");

  fireEvent.click(screen.getByRole("button", { name: "Lead me through" }));
  await walkPanel();
  fireEvent.change(await screen.findByRole("textbox", { name: "Message" }, WAIT), { target: { value: "stop" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Lead me through" })).toBeNull(), WAIT);
  expect(writes).toEqual([]);
});

it("a finished page offers to improve the field the person picks", async () => {
  showPage(fieldsPage([], { summary: "Done.", contact: "me@example.org" }));
  fireEvent.click(await screen.findByRole("button", { name: "Lead me through" }, WAIT));
  const panel = await walkPanel();
  expect(within(panel).getByText("Every field has something in it. Pick one to improve:")).toBeVisible();
  expect(drafted()).toEqual([]);
  fireEvent.click(within(panel).getByRole("button", { name: "Improve About" }));
  expect(within(panel).getByText("Field 1 of 1: About")).toBeVisible();
  await waitFor(() => expect(drafted()).toEqual(["about"]), WAIT);
});

it("a page without a text or list field shows no Lead me through", async () => {
  showPage([{ kind: "steps", id: "progress", steps: [{ title: "Start", state: "todo" }] }, { kind: "action", id: "go", label: "Go", action: "go", inputs: [] }], "/dashboard/addons/wingman/profile?guide=1");
  expect(await screen.findByRole("heading", { name: "Profile" }, WAIT)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Lead me through" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Lead me through" })).toBeNull();
});
