// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import Identity from "./Identity";
import { expectFieldsNamed, isNativeSelect, isSwitch, isTextbox } from "@/test/field-labels";
import { InstructionsMoved } from "@/components/profile/InstructionsMoved";
import { BRAIN_PAGE } from "@/lib/brain-page";
import { places, plainInline, reflow, sizeLine, sizeState, versionLine, versionWords, type RuleTile } from "@/lib/identity";
import { WAIT } from "@/test/wait-limits";

// The page is large, so each role query over it is slow: "moves a removed rule" takes about 1.7 s
// alone and 4.8 to 6.7 s with the CPUs busy, where a single findBy also ran past its 1 s default
// (#775). Its waits pass WAIT, and the page's tests get 20 s.

vi.mock("@/components/SEOHead", () => ({ SEOHead: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
// The chat docked on the page belongs to a signed-in owner.
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" }, session: { user: { id: "owner" } } }) }));
Object.defineProperty(window, "matchMedia", { writable: true, value: (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }) });
Element.prototype.scrollIntoView = () => {};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;

// Godspeed's brain against a fictional server: what it shows, and what it sends.
const who = "You are Orbit, my assistant.\nPlain and kind.\n\nYou answer in short sentences.";
const rule = (n: number, slug: string, title: string, line: string, group: "must" | "never" | "how", always = true, place?: { key: string; label: string }) =>
  ({ target: "rule:" + slug, slug, n, title, line, group, always, where: always ? "always" : place?.key ?? "when-it-matters", ...(place ? { place } : {}) });
const overview = (over: Record<string, unknown> = {}) => ({
  manual: { exists: true, chars: 18900, limit: 20000, warn: 19000, rules_list: "ok" },
  who: { state: "ok", text: who, hash: "h-who" },
  extra: { state: "missing", text: "", hash: "h-extra" },
  soul: { kind: "ours", chars: 1500, limit: 20000, warn: 19000 },
  rules: [
    rule(1, "when-in-doubt-ask", "When in doubt, ask", "Ask me when you are unsure.", "must"),
    rule(2, "never-spend", "Never spend my money", "Buy anything for me.", "never"),
    rule(3, "founder-only", "Founder only", "Only the founder posts in company channels.", "how", false, { key: "company", label: "For the companies" }),
    rule(4, "brief-numbers", "Brief numbers", "Number every brief line.", "must", false, { key: "skill:daily-brief", label: "For the skill daily brief" }),
  ],
  profile: [{ n: 1, target: "profile:about-me", name: "about-me", title: "About me", preview: "I grow tomatoes." }],
  skills: [{ n: 1, target: "skill:keep-a-note", name: "keep-a-note", title: "Keep a note", description: "File a note.", origin: "shipped" }],
  ...over,
});
// Extra instructions as the owner's bot text is written: Markdown with headings, a numbered list
// whose items wrap, inline code, bold, a code block and a table, long enough to fold.
const extraMd = "# When Sam reaches you through Telegram\n\nYou are the Mission Control of \"Who it is\" above,\nreached through Telegram.\n\n## First action of every session\n\n1. Run `godspeed sync --pull` (pulls Mission Control;\n   say so if it fails).\n2. If `AGENTS.md` is not in your context, read it.\n\n**HARD GATE.** Before you explain any sentence:\n\n    godspeed brief find \"<his words>\"\n\n| He asks about | Run first |\n|---|---|\n| what happened | `godspeed week <days>` |\n\n" + "More plain words for the assistant. ".repeat(40);
const versions = [
  { id: "c2", at: "2026-10-15T08:00:00Z", current: true, removed: false, by: "you, on this page", message: "changed who it is", text: who },
  { id: "c1", at: "2026-10-14T08:00:00Z", current: false, removed: false, by: "kept by your notebook", message: "kept the version from before the next change", text: "You are Godspeed." },
];
// A file about the owner as the server gives it, and a rule as an owner's own files hold it: its
// name from the file, a long summary nobody sees.
const ruleItem = { target: "rule:never-spend", kind: "rule", file: "rules/never-spend.md", label: "the rule", state: "ok", hash: "h-rule", fields: { slug: "never-spend", title: "Never spend my money", line: "Buy anything for me.", group: "never", always: true, where: "always", story: "Story." } };
const pageItem = { target: "profile:about-me", kind: "profile", file: "profile/about-me.md", label: "profile/about-me.md", state: "ok", hash: "h-page", fields: { text: "# About me\n\nI grow tomatoes.", kept_details: true } };
let calls: { route: string; body?: any }[] = [];
let state: ReturnType<typeof overview>;
let removedList: Record<string, unknown>[] = [];
let chatAnswer: Record<string, unknown> = { reply: "Done.", identity_changed: true };
// The file "who it is" as the server reads it now; a test changes it to model a change in the background.
let whoNow = { text: who, hash: "h-who" };
function serve() {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const route = String(url), body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ route, body });
    const json = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data, clone: () => ({}) });
    if (route === "/api/identity") return json(state);
    if (route === "/api/identity/removed") return json({ data: removedList });
    if (route === "/api/identity/remove") {
      const gone = (state.rules as any[]).find((r) => r.target === body.target)!;
      state = { ...state, rules: (state.rules as any[]).filter((r) => r !== gone) };
      removedList = [{ target: gone.target, slug: gone.slug, title: gone.title, line: gone.line, group: gone.group, removed_at: "2026-10-15T09:00:00Z", by: "you, on this page", version: "v-before" }];
      return json({ saved: true, now: { removed: true } });
    }
    if (route === "/api/identity/restore" && body.target.startsWith("rule:")) {
      const back = removedList.find((r) => r.target === body.target)!;
      state = { ...state, rules: [...(state.rules as any[]), rule(5, back.slug as string, back.title as string, back.line as string, "never")] };
      removedList = [];
      return json({ saved: true });
    }
    if (route.startsWith("/api/identity/item")) {
      const target = decodeURIComponent(route.split("target=")[1]);
      if (target.startsWith("rule:")) return json(ruleItem);
      if (target.startsWith("profile:")) return json(pageItem);
      if (target === "extra") return json({ target: "extra", kind: "extra", file: "assistant/extra-instructions.md", label: "the extra instructions", state: state.extra.text ? "ok" : "missing", text: state.extra.text, hash: "h-extra", soul: state.soul });
      return json({ target: "who", kind: "who", file: "AGENTS.md", label: "who it is", state: "ok", text: whoNow.text, hash: whoNow.hash, manual: state.manual, soul: state.soul });
    }
    if (route.startsWith("/api/identity/history")) return json({ data: route.includes("target=extra") ? [{ ...versions[0], text: extraMd, message: "changed the extra instructions" }, { ...versions[1], text: "## Before\n\n1. One step\n2. Another step" }] : versions });
    if (route === "/api/identity/instructions") return json({ data: [{ id: "i1", instruction: "Always address me as Sam.", applies_to: "all", is_active: true, removed: false, hash: "h-i1", updated_at: null }] });
    if (route === "/api/identity/notebook") return json({ notes: 4210, people: 312, facts: 1534, events: 88, things: 41, collections: 6 });
    if (route.startsWith("/api/identity/")) return json({ saved: true, now: { text: "x", hash: "h2" } });
    if (route === "/api/functions/conversation-chat") return json({ data: chatAnswer, error: null });
    return json({ error: "unknown" }, 404);
  }));
}
let lastClient: QueryClient;
function open() {
  const client = lastClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><Identity /></MemoryRouter></QueryClientProvider>);
}

describe("Godspeed's brain", { timeout: 20_000 }, () => {
  beforeEach(() => { state = overview(); whoNow = { text: who, hash: "h-who" }; removedList = []; chatAnswer = { reply: "Done.", identity_changed: true }; serve(); window.localStorage.clear(); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("shows its parts in plain words under its own name, with no word for the machinery", async () => {
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Godspeed's brain" }, WAIT)).toBeVisible();
    for (const name of ["Who it is", "Extra instructions", "Rules", "What it knows about you", "Skills"]) expect(await screen.findByRole("heading", { level: 2, name }, WAIT)).toBeVisible();
    // "Who it is" in a readable column, one paragraph each.
    const whoSection = document.getElementById("who")!;
    expect(within(whoSection).getByText("You are Orbit, my assistant. Plain and kind.").tagName).toBe("P");
    expect(within(whoSection).getByText("You answer in short sentences.").tagName).toBe("P");
    expect(screen.getByText("Kept up to date by updates")).toBeVisible();
    expect(await screen.findByText("Always address me as Sam.", undefined, WAIT)).toBeVisible();
    // The size of AGENTS.md is not shown under a text it does not describe.
    expect(document.body.textContent).not.toMatch(/of 20,000 characters/);
    for (const word of [/manual/i, /recipe/i, /markdown/i, /commit/i, /repository/i, /persona/i, /Identity/, /—/]) expect(document.body.textContent).not.toMatch(word);
  });

  it("shows no Removed rules heading while no rule is removed", async () => {
    open();
    await screen.findByRole("heading", { level: 2, name: "Rules" }, WAIT);
    await screen.findByText("Always address me as Sam.", undefined, WAIT);
    expect(screen.queryByText(/Removed rules/)).toBeNull();
  });

  it("moves a removed rule to Removed rules, opens its earlier versions there, and brings it back", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Never spend my money/ }, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: /Remove this rule/ }, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }, WAIT));
    const closed = await screen.findByRole("button", { name: "Removed rules (1)" }, WAIT);
    expect(closed).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /^Never spend my money/ })).toBeNull();
    fireEvent.click(closed);
    fireEvent.click(await screen.findByRole("button", { name: "Open Never spend my money" }, WAIT));
    expect(await screen.findByRole("heading", { name: "Earlier versions" }, WAIT)).toBeVisible();
    expect(await screen.findByText("2 versions, newest first.", undefined, WAIT)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Bring it back" }));
    await waitFor(() => expect(calls.find((c) => c.route === "/api/identity/restore")?.body).toMatchObject({ target: "rule:never-spend", version: "v-before" }), WAIT);
    await waitFor(() => expect(screen.queryByText(/Removed rules/)).toBeNull(), WAIT);
    expect(await screen.findByRole("button", { name: /Never spend my money/ }, WAIT)).toBeVisible();
  });

  it("numbers the rules as the server does, the kind as a tag, and keeps the one-job rules closed until asked", async () => {
    open();
    const first = await screen.findByRole("button", { name: /When in doubt, ask/ }, WAIT);
    expect(within(first).getByText("1")).toBeVisible();expect(within(first).getByText("Must")).toBeVisible();
    const second = screen.getByRole("button", { name: /Never spend my money/ });
    expect(within(second).getByText("2")).toBeVisible();expect(within(second).getByText("Never")).toBeVisible();
    expect(screen.getByText(/reads rules 1 to 2 before every job/)).toBeVisible();
    const closed = screen.getByRole("button", { name: "Read only when their subject comes up (2)" });
    expect(closed).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Founder only")).toBeNull();
    fireEvent.click(closed);
    expect(await screen.findByRole("heading", { name: "For the companies (1)" }, WAIT)).toBeVisible();
    expect(screen.getByRole("heading", { name: "For the skill daily brief (1)" })).toBeVisible();
    expect(within(screen.getByRole("button", { name: /Founder only/ })).getByText("3")).toBeVisible();
    // What it knows about you, and the skills, are numbered too.
    expect(within(screen.getByRole("button", { name: /About me/ })).getByText("1")).toBeVisible();
    expect(within(screen.getByRole("button", { name: /Keep a note/ })).getByText("1")).toBeVisible();
  });

  it("names each file about you by its own title, numbered, and never calls one a page", async () => {
    open();
    // The section says what they are, instead of "Pages about you...".
    expect(await screen.findByText(/What it knows about you, your work and your voice\./, undefined, WAIT)).toBeVisible();
    const file = await screen.findByRole("button", { name: /About me/ }, WAIT);
    expect(within(file).getByText("1")).toBeVisible();
    expect(within(file).getByText("About me")).toBeVisible();
    // The screen itself is still a page.
    expect(screen.getByRole("navigation", { name: "Parts of this page" })).toBeVisible();
    // Open it: its own title, its number, and the file it is kept in.
    fireEvent.click(file);
    expect(await screen.findByRole("heading", { name: "About me" }, WAIT)).toBeVisible();
    expect(screen.getByText(/^1\. Kept in/)).toBeVisible();
    expect(screen.getByText("profile/about-me.md")).toBeVisible();
    // Nowhere a page, in the tiles or in the editor (26 October 2026: "a page is in a book or a
    // magazine").
    expect(document.body.textContent).not.toMatch(/profile page/i);
    expect(document.body.textContent).not.toMatch(/pages about/i);
  });

  it("says what is missing when it knows nothing about you yet", async () => {
    state = overview({ profile: [] });
    open();
    expect(await screen.findByText("Nothing about you yet.", undefined, WAIT)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/no pages yet/i);
  });

  it("saves a rule with only \"Read before every job\" switched, and holds only a changed name to a few words", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: /Never spend my money/ }, WAIT));
    const name = await screen.findByLabelText("Its name", undefined, WAIT);
    expect(name).toHaveValue("Never spend my money");
    expect(screen.getByText("A few words, so you can find it.")).toBeVisible();
    fireEvent.click(screen.getByRole("switch", { name: /Read before every job/ }));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(calls.find((c) => c.route === "/api/identity/save")?.body).toMatchObject({ target: "rule:never-spend", expected_hash: "h-rule", fields: { title: "Never spend my money", always: false } }), WAIT);
    // A changed name longer than a few words cannot be saved, and says why.
    fireEvent.click(await screen.findByRole("button", { name: /Never spend my money/ }, WAIT));
    fireEvent.change(await screen.findByLabelText("Its name", undefined, WAIT), { target: { value: "Never spend any of my money on anything at all, not even a coffee or a stamp" } });
    expect(screen.getByText(/at most 60 characters/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it('saves "who it is" with the version it was opened from, and speaks of the size only near the limit', async () => {
    open();
    await screen.findByRole("heading", { level: 2, name: "Who it is" }, WAIT);
    fireEvent.click(within(document.getElementById("who")!).getByRole("button", { name: "Edit" }));
    const box = await screen.findByLabelText("Its name and character, in your words", undefined, WAIT);
    expect(box).toHaveValue("You are Orbit, my assistant. Plain and kind.\n\nYou answer in short sentences.");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(box, { target: { value: "You are Speedy. " + "Very long. ".repeat(20) } });
    expect(screen.getByRole("alert")).toHaveTextContent(/Close to the limit: your assistant's main instructions \(AGENTS\.md\) would be 19,\d{3} of 20,000 characters\. Your assistant reads that file in full before every job/);
    fireEvent.change(box, { target: { value: "You are Speedy. " + "Very long. ".repeat(120) } });
    expect(screen.getByRole("alert")).toHaveTextContent(/Too long to save/);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.change(box, { target: { value: "You are Speedy." } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.find((c) => c.route === "/api/identity/save")?.body).toEqual({ target: "who", text: "You are Speedy.", expected_hash: "h-who" }), WAIT);
  });

  // 28 December 2026: the page reads the stored text again in the background, and that threw away
  // what was being typed, without a word.
  // The page reads the file again (a sync, the assistant changing it, the window shown again): the same read.
  const showAgain = () => { void lastClient.invalidateQueries({ queryKey: ["identity-item", "who"] }); };
  const itemReads = () => calls.filter((c) => c.route.startsWith("/api/identity/item?target=who")).length;
  it("keeps what is being typed when the file is read again, and never overwrites a change made meanwhile", async () => {
    open();
    await screen.findByRole("heading", { level: 2, name: "Who it is" }, WAIT);
    fireEvent.click(within(document.getElementById("who")!).getByRole("button", { name: "Edit" }));
    const box = await screen.findByLabelText("Its name and character, in your words", undefined, WAIT);
    fireEvent.change(box, { target: { value: "You are Speedy. My own words." } });
    const reads = itemReads();
    whoNow = { text: "Changed on the computer.", hash: "h-new" };
    showAgain();
    await waitFor(() => expect(itemReads()).toBeGreaterThan(reads), WAIT);
    expect(await screen.findByText(/This changed on your computer while you were editing/, undefined, WAIT)).toBeVisible();
    expect(screen.getByLabelText("Its name and character, in your words")).toHaveValue("You are Speedy. My own words.");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.find((c) => c.route === "/api/identity/save")?.body).toEqual({ target: "who", text: "You are Speedy. My own words.", expected_hash: "h-who" }), WAIT);
  });

  it("fills an untouched editor again when the file changed", async () => {
    open();
    await screen.findByRole("heading", { level: 2, name: "Who it is" }, WAIT);
    fireEvent.click(within(document.getElementById("who")!).getByRole("button", { name: "Edit" }));
    await screen.findByLabelText("Its name and character, in your words", undefined, WAIT);
    const reads = itemReads();
    whoNow = { text: "Changed on the computer.", hash: "h-new" };
    showAgain();
    await waitFor(() => expect(itemReads()).toBeGreaterThan(reads), WAIT);
    await waitFor(() => expect(screen.getByLabelText("Its name and character, in your words")).toHaveValue("Changed on the computer."), WAIT);
  });

  it("asks before a stray click or the Escape key closes an editor that holds unsaved words", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    open();
    await screen.findByRole("heading", { level: 2, name: "Who it is" }, WAIT);
    fireEvent.click(within(document.getElementById("who")!).getByRole("button", { name: "Edit" }));
    let box = await screen.findByLabelText("Its name and character, in your words", undefined, WAIT);
    // Nothing typed: Escape closes it at once, without a question.
    fireEvent.keyDown(box, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("Its name and character, in your words")).toBeNull(), WAIT);
    expect(ask).not.toHaveBeenCalled();
    fireEvent.click(within(document.getElementById("who")!).getByRole("button", { name: "Edit" }));
    box = await screen.findByLabelText("Its name and character, in your words", undefined, WAIT);
    fireEvent.change(box, { target: { value: "My long unsaved words." } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Its name and character, in your words")).toHaveValue("My long unsaved words.");
    ask.mockReturnValue(true);
    fireEvent.keyDown(screen.getByLabelText("Its name and character, in your words"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("Its name and character, in your words")).toBeNull(), WAIT);
    ask.mockRestore();
  });

  it("lists the earlier versions with their dates, undoes the last change and restores any version", async () => {
    open();
    await screen.findByRole("heading", { level: 2, name: "Who it is" }, WAIT);
    fireEvent.click(within(document.getElementById("who")!).getByRole("button", { name: "Edit" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Earlier versions" }, WAIT));
    expect(await screen.findByText("2 versions, newest first.", undefined, WAIT)).toBeVisible();
    expect(screen.getByText(/As it was before the next change, kept by your notebook/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Undo last change" }));
    await waitFor(() => expect(calls.find((c) => c.route === "/api/identity/undo")?.body).toEqual({ target: "who", expected_hash: "h-who" }), WAIT);
    const older = screen.getAllByRole("listitem").find((li) => within(li).queryByRole("button", { name: "Restore this version" }))!;
    fireEvent.click(within(older).getByRole("button", { name: "Show" }));
    expect(within(older).getByText("You are Godspeed.")).toBeVisible();
    fireEvent.click(within(older).getByRole("button", { name: "Restore this version" }));
    await waitFor(() => expect(calls.find((c) => c.route === "/api/identity/restore")?.body).toEqual({ target: "who", version: "c1", expected_hash: "h-who" }), WAIT);
  });

  it("shows the extra instructions as the Markdown they are, the first part until \"Show all\", and edits them exactly as written", async () => {
    state = overview({ extra: { state: "ok", text: extraMd, hash: "h-extra" } });
    open();
    await screen.findByRole("heading", { level: 2, name: "Extra instructions" }, WAIT);
    const extra = document.getElementById("extra")!;
    expect(within(extra).getByRole("heading", { level: 3, name: "When Sam reaches you through Telegram" })).toBeVisible();
    expect(within(extra).getByRole("heading", { level: 4, name: "First action of every session" })).toBeVisible();
    const steps = within(extra).getAllByRole("listitem");
    expect(steps.map((li) => li.textContent?.replace(/\s+/g, " ").trim())).toEqual(["Run godspeed sync --pull (pulls Mission Control; say so if it fails).", "If AGENTS.md is not in your context, read it."]);
    expect(within(extra).getByText("godspeed sync --pull").tagName).toBe("CODE");
    expect(within(extra).getByText("HARD GATE.").tagName).toBe("STRONG");
    expect(extra.querySelector("pre")).toHaveTextContent('godspeed brief find "<his words>"');
    // A table scrolls sideways in its own box rather than widening the page.
    const table = within(extra).getByRole("region", { name: "Table" });
    expect(table).toHaveClass("overflow-x-auto");
    expect(within(table).getByRole("columnheader", { name: "Run first" })).toBeVisible();
    expect(extra.textContent).not.toMatch(/# When|\*\*HARD|\| He asks/);
    // Long: its first part, faded, until "Show all".
    const more = within(extra).getByRole("button", { name: "Show all" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(extra.querySelector("[data-collapsed]")).not.toBeNull();
    fireEvent.click(more);
    expect(within(extra).getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
    expect(extra.querySelector("[data-collapsed]")).toBeNull();
    // The editor holds the text exactly as written: its lists, code and table come back as they went in.
    fireEvent.click(within(extra).getByRole("button", { name: "Edit" }));
    const box = await screen.findByRole("textbox", { name: "Extra instructions" }, WAIT);
    expect(box).toHaveValue(extraMd);
    // An earlier version reads as Markdown too.
    fireEvent.click(screen.getByRole("tab", { name: "Earlier versions" }));
    const older = (await screen.findAllByRole("listitem", undefined, WAIT)).find((li) => within(li).queryByRole("button", { name: "Restore this version" }))!;
    fireEvent.click(within(older).getByRole("button", { name: "Show" }));
    expect(within(older).getByRole("heading", { name: "Before" })).toBeVisible();
    expect(within(older).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["One step", "Another step"]);
    fireEvent.click(screen.getByRole("tab", { name: "Edit" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }, WAIT));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Extra instructions" })).toBeNull(), WAIT);
    expect(calls.some((c) => c.route === "/api/identity/save")).toBe(false);
  });

  it("adds extra instructions, which the assistant reads right after \"who it is\"", async () => {
    open();
    await screen.findByRole("heading", { level: 2, name: "Extra instructions" }, WAIT);
    const extra = document.getElementById("extra")!;
    expect(await within(extra).findByText(/reads these right after "Who it is": in Telegram, in this notebook's chat and in its routines/, undefined, WAIT)).toBeVisible();
    expect(within(extra).getByText(/None yet/)).toBeVisible();
    fireEvent.click(within(extra).getByRole("button", { name: "Add" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Extra instructions" }, WAIT), { target: { value: "Answer in German when I write German." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.find((c) => c.route === "/api/identity/save")?.body).toEqual({ target: "extra", text: "Answer in German when I write German.", expected_hash: "h-extra" }), WAIT);
  });

  it("shows a text the assistant's program reads that this page does not hold, whole, and brings it here when asked", async () => {
    state = overview({ soul: { kind: "own", text: "You are Jeeves.\nAlways bow.", chars: 0, limit: 20000, warn: 19000 } });
    open();
    expect(await screen.findByText("Hermes, the program your assistant runs on, also reads a text this page does not hold yet.", undefined, WAIT)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/someone else wrote|left as it is|may say something else/);
    fireEvent.click(screen.getByRole("button", { name: "Show it" }));
    const shown = await screen.findByRole("dialog", { name: "The text Hermes also reads" }, WAIT);
    expect(within(shown).getByText(/You are Jeeves\.\s+Always bow\./)).toBeVisible();
    fireEvent.click(within(shown).getByRole("button", { name: "Bring it here" }));
    await waitFor(() => expect(calls.some((c) => c.route === "/api/identity/bring-soul-here")).toBe(true), WAIT);
  });

  it('offers to mark "who it is" in main instructions without the marks, instead of failing', async () => {
    state = overview({ who: { state: "no-markers", proposal: "You are Orbit." } });
    open();
    expect(await screen.findByText(/do not mark which paragraph says who your assistant is/, undefined, WAIT)).toBeVisible();
    expect(screen.getByText("You are Orbit.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Mark it" }));
    await waitFor(() => expect(calls.some((c) => c.route === "/api/identity/mark-who")).toBe(true), WAIT);
  });

  it("leaves a list of rules kept by the owner's own program to that program, with no button that would rewrite it", async () => {
    state = overview({ manual: { exists: true, chars: 18900, limit: 20000, warn: 19000, kept_under: 19000, rules_list: "kept-elsewhere", rules_program: "scripts/compile-rules.py" } });
    open();
    const notice = await screen.findByText(/is not the list this page would write from your rules/, undefined, WAIT);
    expect(notice).toBeVisible();
    expect(within(notice).getByText("scripts/compile-rules.py")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Bring the list up to date" })).toBeNull();
  });

  it("names everything else the assistant can look up in the notebook, with real counts and links", async () => {
    open();
    const notes = await screen.findByRole("link", { name: /4,210\s*Notes/ }, WAIT);
    expect(notes).toHaveAttribute("href", "/dashboard/notes");
    expect(screen.getByRole("link", { name: /312\s*People/ })).toHaveAttribute("href", "/dashboard/people");
    expect(screen.getByRole("link", { name: /1,534\s*Facts/ })).toBeVisible();
    expect(screen.getByText(/searches these when a question needs them\. It does not read them all every time\./)).toBeVisible();
  });

  it("docks its own chat beside the page: the page's name goes with each message, and a change the assistant made shows", async () => {
    open();
    await screen.findByRole("heading", { level: 1, name: "Godspeed's brain" }, WAIT);
    expect(screen.queryByRole("button", { name: "Chat with Godspeed" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Chat with Godspeed about this page" }));
    expect(await screen.findByText("Godspeed / Godspeed's brain", undefined, WAIT)).toBeVisible();
    const before = calls.filter((c) => c.route === "/api/identity").length;
    const message = screen.getByLabelText("Message");
    fireEvent.change(message, { target: { value: "Please change rule 2 so that it also covers bookings." } });
    fireEvent.keyDown(message, { key: "Enter" });
    await waitFor(() => expect(calls.find((c) => c.route === "/api/functions/conversation-chat")?.body).toMatchObject({ message: "Please change rule 2 so that it also covers bookings.", page: "identity", page_label: "Godspeed's brain", conversation_id: "notebook:page:identity" }), WAIT);
    // The reply is shown plain, then as Markdown once that loads: look again until it settles.
    await waitFor(() => expect(screen.getByText("Done.")).toBeVisible(), WAIT);
    await waitFor(() => expect(calls.filter((c) => c.route === "/api/identity").length).toBeGreaterThan(before), WAIT);
    // The switch at the top left closes it again.
    fireEvent.click(screen.getByRole("button", { name: "Close the chat" }));
    await waitFor(() => expect(screen.queryByText("Godspeed / Godspeed's brain")).toBeNull(), WAIT);
  });

  it("names every field of a rule by its label, when changed and when added (#742)", async () => {
    open();
    const ruleFields = [
      { name: "Its name", is: isTextbox },
      { name: "The rule in one sentence", is: (el: HTMLElement) => el.tagName === "TEXTAREA" },
      { name: "Kind of rule", is: isNativeSelect },
      { name: "Read before every job", is: isSwitch },
      { name: "The whole story: why you gave it, and its exceptions", is: (el: HTMLElement) => el.tagName === "TEXTAREA" },
    ];
    fireEvent.click(await screen.findByRole("button", { name: /Never spend my money/ }, WAIT));
    await screen.findByLabelText("Its name", undefined, WAIT);
    expectFieldsNamed(screen.getByRole("dialog"), ruleFields);
    expect(screen.getByRole("switch", { name: "Read before every job" })).toHaveAccessibleDescription("Off: read only when its subject comes up.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Add a rule" }));
    await screen.findByLabelText("Its name", undefined, WAIT);
    expectFieldsNamed(screen.getByRole("dialog"), ruleFields);
  });
});

describe("My Profile's instructions tab", () => {
  it("leads to the instructions on Godspeed's brain", () => {
    render(<MemoryRouter><InstructionsMoved count={2} /></MemoryRouter>);
    expect(screen.getByText(/All 2 of yours are there, unchanged/)).toBeVisible();
    expect(screen.getByText("Instructions moved to Godspeed's brain")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open your instructions" })).toHaveAttribute("href", BRAIN_PAGE.path + "#instructions");
    cleanup();
  });
});

describe("identity helpers", () => {
  const size = { chars: 18000, limit: 20000, warn: 19000 };
  it("speaks of a file's size only when a change makes it near or over its limit", () => {
    expect(sizeState(18000, size)).toBe("fine");
    expect(sizeState(19500, size)).toBe("near");
    expect(sizeState(20000, size)).toBe("over");
    expect(sizeLine(18500, size)).toBeNull();
    expect(sizeLine(19500, size)).toMatch(/^Close to the limit: your assistant's main instructions \(AGENTS\.md\) would be 19,500 of 20,000 characters/);
    expect(sizeLine(19500, { ...size, chars: 19800 })).toBeNull();
    // Kept by the owner's own program: that program's limit is the one that holds.
    expect(sizeLine(19100, { ...size, kept_under: 19000 })).toMatch(/your own rules program keeps that file under 19,000/);
    expect(sizeLine(20500, { chars: 19000, limit: 20000, warn: 19000 }, "soul")).toMatch(/^Too long to save: "Who it is" and your extra instructions would be 20,500 characters together/);
  });
  it("reflows only plain prose a file wraps, never a list, a heading, a table or code", () => {
    expect(reflow("One\ntwo\n\nThree")).toBe("One two\n\nThree");
    const structured = "# Steps\n\n1. Run this\n   and that.\n2. Then this.\n\n    code line\n\n| a | b |\n|---|---|\n| 1 | 2 |";
    expect(reflow(structured)).toBe(structured);
  });
  it("shows a Markdown preview on a tile as plain words", () => {
    expect(plainInline("**Telefon:** use `godspeed phone` and [the map](https://x.test), _created 2026-07-14_.")).toBe("Telefon: use godspeed phone and the map, created 2026-07-14.");
    expect(plainInline("_Created 2026-08-25 (D-152). Read by `mc-subs`, which checks it…")).toBe("Created 2026-08-25 (D-152). Read by mc-subs, which checks it…");
  });
  it("groups the rules read only when their subject comes up by where they are read, in the server's order", () => {
    const r = (n: number, place?: { key: string; label: string }) => ({ n, target: "rule:r" + n, slug: "r" + n, title: "R" + n, line: "", group: "how", always: !place, where: place?.key ?? "always", place }) as RuleTile;
    const company = { key: "company", label: "For the companies" }, subject = { key: "when-it-matters", label: "When its subject comes up" };
    expect(places([r(1), r(2, company), r(3, company), r(4, subject)]).map((g) => [g.label, g.rules.map((x) => x.n)])).toEqual([["For the companies", [2, 3]], ["When its subject comes up", [4]]]);
  });
  it("words a version without its machinery", () => {
    expect(versionLine({ id: "x", at: "", current: false, removed: false, by: "", message: "changed who it is (asked in chat)" })).toBe("Changed who it is");
    expect(versionWords({ id: "c1", at: "", current: false, removed: false, by: "you, on this page", message: "changed who it is" })).toBe("Changed who it is, you, on this page");
    // A version not kept yet says so once, not twice (a fresh installation showed it on every part).
    expect(versionWords({ id: "now", at: "", current: true, removed: false, by: "not kept as a version yet", message: null, unrecorded: true })).toBe("Changed outside this page, not kept as a version yet");
  });
});
