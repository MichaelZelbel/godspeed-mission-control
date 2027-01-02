// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import PastChats from "./PastChats";
import { beforeYouPress, chatDays, computerText, whatWent, type Forgotten, type Preview } from "@/lib/past-chats";
import { WAIT } from "@/test/wait-limits";

// The page Past chats (2.0.14, #1780). Every chat is made up. What the server does with a yes is tested in
// notebook/test/past-chats-page.test.mjs.
vi.mock("@/components/SEOHead", () => ({ SEOHead: () => null }));
const DOCTOR = { chat: "claude-code:doctor", first: "2026-12-01T12:02:00Z", last: "2026-12-01T12:30:00Z", day: "2026-12-01", computers: ["laptop"], app: "claude-code", app_name: "Claude Code", messages: 12, starts: "Doctor Snorkelweed says my knee needs rest", found: "words" };
const FENCE = { ...DOCTOR, chat: "codex:fence", app: "codex", app_name: "Codex", day: "2026-12-02", first: "2026-12-02T12:02:00Z", last: "2026-12-04T12:30:00Z", messages: 1, starts: "Which green is right for the fence?" };
const LOOKED = {
  id: "abc.0123456789abcdef01234567", chat: DOCTOR,
  always: [{ kind: "saved messages", title: "12 saved messages", words: "" }, { kind: "copy of the app", title: "The copy Claude Code keeps on laptop", words: "" }, { kind: "line in the day log", title: "Day log 2026-12-01", words: "The knee needs rest." }],
  choice: [
    { id: "note-1", kind: "note", title: "Shopping list", words: "", ticked: false, why: "during", with: 2 },
    { id: "fact-1", kind: "fact", title: "knee: needs rest", words: "my knee needs rest", ticked: true, why: "from" }],
  texts: ["profile/health.md"], secret: false,
  stays: [{ what: "backups", sentence: "Backups keep it until newer ones replace them." }, { what: "company", sentence: "The company behind the AI or the chat app may keep a copy of its own." }],
};
const WENT = { done: true, id: "0123456789abcdef01234567", went: { messages: 12, records: 1, traces: 1 }, kept: [], computers: [{ computer: "desktop", state: "done" }, { computer: "laptop", state: "coming" }], stays: LOOKED.stays, secret: false };
const ASKED = { id: "a", at: "2026-12-20T12:00:00Z", days: ["2026-11-02", "2026-11-02"], tools: ["opencode"], apps: ["OpenCode"], computers: [{ computer: "desktop", state: "waiting", why: "not-supported" }, { computer: "attic", state: "old" }] };

type Answer = { status?: number; body: unknown } | "no answer" | "never";
let answers: Record<string, Answer[]>, sent: { route: string; body?: any }[];
// The last answer of a route goes on being given.
const next = (route: string): Answer => { const list = answers[route] || []; return list.length > 1 ? list.shift()! : list[0] || { body: { data: [], more: false } }; };
beforeEach(() => {
  sent = []; answers = { list: [{ body: { data: [FENCE, DOCTOR], more: false } }], status: [{ body: { data: [] } }], preview: [{ body: LOOKED }], forget: [{ body: WENT }] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const at = new URL(url, "http://x"), name = at.pathname.replace("/api/past-chats", "").slice(1) || "list";
    sent.push({ route: name + at.search, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const answer = next(name);
    if (answer === "no answer") throw new TypeError("Failed to fetch");
    if (answer === "never") return new Promise(() => {});
    return new Response(JSON.stringify(answer.body), { status: answer.status || 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const open = (entry: string | { pathname: string; state: unknown } = "/dashboard/past-chats") => render(
  <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={[entry]}><Routes><Route path="/dashboard/past-chats" element={<PastChats />} /></Routes></MemoryRouter></QueryClientProvider>);
const button = (name: string | RegExp) => screen.findByRole("button", { name }, WAIT);
const press = async (name: string | RegExp) => fireEvent.click(await button(name));
const posts = () => sent.filter((s) => s.body);
const RED = "Forget this chat", look = async () => { await press(/^Forget this chat: .*Claude Code/); await screen.findByRole("heading", { name: "This goes" }, WAIT); };

describe("the list", () => {
  it("shows each chat with its day, app, computer, number of messages and first words, and a button that names it", async () => {
    open();
    expect(await screen.findByText("Doctor Snorkelweed says my knee needs rest", undefined, WAIT)).toBeVisible();
    expect(screen.getByText("Dec 1, 2026 · Claude Code on laptop · 12 messages")).toBeVisible();
    expect(screen.getByText("Dec 2, 2026 to Dec 4, 2026 · Codex on laptop · 1 message")).toBeVisible();
    expect(await button('Forget this chat: Dec 1, 2026, Claude Code, "Doctor Snorkelweed says my knee needs rest"')).toBeVisible();
    expect(screen.queryByText("Chats you asked Godspeed to forget")).not.toBeInTheDocument();
  });
  it("looks for the words that came along from the search, and for those typed here", async () => {
    open({ pathname: "/dashboard/past-chats", state: { words: "knee & back" } });
    expect(await screen.findByRole("heading", { name: 'Chats about "knee & back"' }, WAIT)).toBeVisible();
    expect(sent.some((s) => s.route === "list?limit=20&q=knee%20%26%20back")).toBe(true);
    answers.list = [{ body: { data: [], more: false } }];
    fireEvent.change(screen.getByLabelText("Find a chat"), { target: { value: " volcano " } }); await press("Find");
    expect(await screen.findByText("No saved chat fits these words. Try one single word that was said in it.", undefined, WAIT)).toBeVisible();
    expect(sent.some((s) => s.route === "list?limit=20&q=volcano")).toBe(true);
    await press("Show the newest chats"); expect(await screen.findByRole("heading", { name: "Your newest chats" }, WAIT)).toBeVisible();
  });
  it("says what an empty page means, and offers the rest of a long list", async () => {
    answers.list = [{ body: { data: [], more: false } }]; open();
    expect(await screen.findByText(/^No chat is saved yet\. Godspeed looks for new ones every hour/, undefined, WAIT)).toBeVisible(); cleanup();
    answers.list = [{ body: { data: [DOCTOR], more: true } }, { body: { data: [DOCTOR, FENCE], more: false } }]; open();
    await press("Show more chats"); expect(await screen.findByText(FENCE.starts, undefined, WAIT)).toBeVisible();
    expect(sent.at(-1)!.route).toBe("list?limit=40&q="); expect(screen.queryByRole("button", { name: "Show more chats" })).not.toBeInTheDocument();
  });
  it("says that the chats could not be read, and tries again", async () => {
    answers.list = [{ status: 500, body: { error: "x" } }, { body: { data: [DOCTOR], more: false } }]; open();
    expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Your saved chats could not be read.");
    expect(screen.queryByText(/No chat is saved yet/)).not.toBeInTheDocument();
    await press("Try again"); expect(await screen.findByText(DOCTOR.starts, undefined, WAIT)).toBeVisible();
  });
  it("tells for every computer how far an earlier chat is, and what the person can do", async () => {
    answers.status = [{ body: { data: [ASKED, { ...ASKED, id: "b", tools: ["codex"], apps: ["Codex"], computers: [{ computer: "desktop", state: "done" }] }] } }]; open();
    const part = (await screen.findByRole("heading", { name: "Chats you asked Godspeed to forget" }, WAIT)).closest("section")!;
    expect(part).toHaveTextContent("A chat of Nov 2, 2026 with OpenCode");
    expect(part).toHaveTextContent("desktop: not yet. If you shared this chat on the internet, stop sharing it in OpenCode there.");
    expect(part).toHaveTextContent("attic: not possible yet. Godspeed is too old there and can go on saving this chat.");
    expect(part).toHaveTextContent("Every computer is done.");
  });
});

describe("forgetting a chat", () => {
  it("shows what goes, what is for the person to decide and what stays, before anything is asked for", async () => {
    open(); await look();
    expect(posts().map((p) => p.route)).toEqual(["preview"]); expect(posts()[0].body).toEqual({ chat: "claude-code:doctor" });
    expect(screen.getByRole("heading", { name: "Forget this chat?" })).toHaveFocus();
    expect(screen.getByText("You cannot undo this.")).toBeVisible();
    expect(screen.getByText("12 saved messages in Godspeed")).toBeVisible(); expect(screen.getByText("A line in your day log of Dec 1, 2026")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "knee: needs rest" })).toBeChecked(); expect(screen.getByRole("checkbox", { name: "Shopping list" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Shopping list" })).toHaveAccessibleDescription("Note, saved while you talked. 2 things that belong to it go too.");
    expect(screen.getByText("profile/health.md")).toBeVisible();
    expect(screen.getByText("Backups keep it until newer ones replace them. The company behind the AI or the chat app may keep a copy of its own.")).toBeVisible();
    expect(screen.queryByText("Before you press")).not.toBeInTheDocument();
  });
  it("sends exactly the ticks that are on the page, once, and says what went", async () => {
    open(); await look();
    fireEvent.click(screen.getByRole("checkbox", { name: "knee: needs rest" })); fireEvent.click(screen.getByRole("checkbox", { name: "Shopping list" }));
    const red = await button(RED); fireEvent.click(red); fireEvent.click(red);
    expect(await screen.findByRole("heading", { name: "This chat is forgotten" }, WAIT)).toHaveFocus();
    expect(posts().slice(1)).toEqual([{ route: "forget", body: { preview: LOOKED.id, also: ["note-1"], yes: "Forget this chat" } }]);
    for (const text of ["12 saved messages of this chat are gone. No search finds them any more.", "1 thing you chose is gone too.", "1 other place said something from this chat, and does not any more."]) expect(screen.getByText(text)).toBeVisible();
    const computers = screen.getByRole("heading", { name: "The copies on your computers" }).closest("section")!;
    expect(computers).toHaveTextContent("desktop: done"); expect(computers).toHaveTextContent("laptop: not yet. It removes its copy within about an hour, or when it is next on.");
    await press("Back to the chats"); expect(await screen.findByText(FENCE.starts, undefined, WAIT)).toBeVisible();
    expect(screen.queryByText(DOCTOR.starts)).not.toBeInTheDocument();
  });
  it("sends an empty choice as an empty choice", async () => {
    open(); await look(); fireEvent.click(screen.getByRole("checkbox", { name: "knee: needs rest" })); await press(RED);
    await waitFor(() => expect(posts().at(-1)!.body.also).toEqual([]), WAIT);
  });
  it("forgets nothing when the person keeps the chat, and leads back to its button", async () => {
    open(); await look(); await press("Keep this chat");
    await waitFor(async () => expect(await button(/^Forget this chat: .*Claude Code/)).toHaveFocus(), WAIT);
    expect(posts().map((p) => p.route)).toEqual(["preview"]);
  });
  it("asks for nothing but a look at the list when it is opened by an address, whatever the address says", async () => {
    open("/dashboard/past-chats?chat=claude-code:doctor&forget=1&yes=yes#forget"); await screen.findByText(DOCTOR.starts, undefined, WAIT); expect(posts()).toEqual([]);
  });
  it("says that it is working, and that nothing is removed yet", async () => {
    answers.preview = ["never"]; open(); await press(/^Forget this chat: .*Claude Code/);
    expect(await screen.findByRole("status", undefined, WAIT)).toHaveTextContent("Looking for everything this chat left behind. With many chats this can take a minute. Nothing is removed yet.");
    expect(screen.queryByRole("button", { name: RED })).not.toBeInTheDocument(); expect(await button("Back to the chats")).toBeEnabled();
  });
  it("offers another try when the look did not work", async () => {
    answers.preview = [{ status: 500, body: { error: "Godspeed could not find out what this chat left behind. Nothing was removed. Try again in a moment." } }, { body: LOOKED }]; open();
    await press(/^Forget this chat: .*Claude Code/); expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Nothing was removed.");
    expect(screen.queryByRole("button", { name: RED })).not.toBeInTheDocument();
    await press("Try again"); expect(await button(RED)).toBeVisible();
  });
  it("has the person look again when something changed, and keeps the ticks", async () => {
    answers.forget = [{ status: 409, body: { error: "Nothing was removed. The chat, or something that came from it, changed since you looked. Look at it again." } }, { body: WENT }];
    answers.preview = [{ body: LOOKED }, { body: { ...LOOKED, id: "abc.new", choice: [...LOOKED.choice, { id: "fact-2", kind: "fact", title: "sport: swims", words: "", ticked: true, why: "from" }] } }];
    open(); await look(); fireEvent.click(screen.getByRole("checkbox", { name: "knee: needs rest" })); fireEvent.click(screen.getByRole("checkbox", { name: "Shopping list" })); await press(RED);
    expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("changed since you looked"); expect(screen.queryByRole("button", { name: RED })).not.toBeInTheDocument();
    await press("Look again"); expect(await screen.findByRole("checkbox", { name: "sport: swims" }, WAIT)).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "knee: needs rest" })).not.toBeChecked(); await press(RED);
    await waitFor(() => expect(posts().at(-1)!.body).toEqual({ preview: "abc.new", also: ["note-1", "fact-2"], yes: "Forget this chat" }), WAIT);
  });
  it("does not say that nothing was removed when it cannot know", async () => {
    answers.forget = ["no answer"]; answers.preview = [{ body: LOOKED }, { body: { ...LOOKED, choice: [], always: [], chat: { chat: DOCTOR.chat, app: "claude-code", app_name: "Claude Code", messages: 0, unsaved: true, forgotten: true } } }];
    open(); await look(); await press(RED);
    expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("it is not certain that your yes arrived"); await press("Look again");
    expect(await screen.findByText(/^You already asked Godspeed to forget this chat/, undefined, WAIT)).toBeVisible(); expect(screen.queryByRole("button", { name: RED })).not.toBeInTheDocument();
  });
  it("lets the person press again when Mission Control was busy", async () => {
    answers.forget = [{ status: 503, body: { error: "Mission Control is busy with something else. Nothing was removed. Try again in a minute." } }, { body: { later: true, id: "x", computers: [] } }];
    open(); await look(); await press(RED); expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("busy"); await press(RED);
    expect(await screen.findByRole("heading", { name: "This chat is on its way out" }, WAIT)).toBeVisible(); expect(screen.getByText(/^Your yes is saved\./)).toBeVisible();
  });
  it("never holds back a ticked choice behind Show all", async () => {
    const choice = Array.from({ length: 30 }, (_, i) => ({ id: "c" + i, kind: "fact", title: "Fact " + i, words: "", ticked: i >= 20, why: "from" }));
    answers.preview = [{ body: { ...LOOKED, choice } }]; open(); await look();
    const part = screen.getByRole("heading", { name: "You decide about this" }).closest("section")!;
    expect(within(part).getAllByRole("checkbox", { checked: true })).toHaveLength(10); expect(within(part).queryByRole("checkbox", { name: "Fact 3" })).not.toBeInTheDocument();
    await press("Show all 30"); expect(within(part).getAllByRole("checkbox")).toHaveLength(30);
  });
});

describe("the sentences", () => {
  const seen = { ...LOOKED, chat: DOCTOR } as unknown as Preview;
  it("names before the yes what has to be done before it", () => {
    expect(beforeYouPress(seen)).toEqual([]);
    expect(beforeYouPress({ ...seen, always: [{ kind: "pictures", title: "", words: "" }] })).toEqual(["Pictures that Codex made in this chat go with it. Save the ones you want to keep first."]);
    expect(beforeYouPress({ ...seen, stays: [{ what: "shared", sentence: "" }], secret: true })).toEqual([expect.stringMatching(/^If you shared this chat on the internet, stop sharing it in OpenCode first/), expect.stringMatching(/password or a key\. Change it in any case/)]);
  });
  it("does not call gone what is still there", () => {
    expect(whatWent({ ...WENT, rows_later: true } as Forgotten)[0]).toMatch(/^12 saved messages of this chat go within about an hour/);
    expect(whatWent({ ...WENT, already: true } as Forgotten)).toEqual(["You had asked for this before, so there was nothing left to do here."]);
    expect(whatWent({ ...WENT, kept: ["Zoo"] } as Forgotten).at(-1)).toContain('Only the name of "Zoo" is still written down');
    for (const why of ["in-use", "locked", "not-supported", "failed", "something new"]) expect(computerText({ computer: "x", state: "waiting", why })).toMatch(/^not yet\. /);
    expect(computerText({ computer: "x", state: "waiting", why: "not-supported" }, ["codex"])).not.toMatch(/internet/);
  });
  it("reads a day that is missing as no day", () => { expect(chatDays({ chat: "x", app: "x", app_name: "X", messages: 1 })).toBe(""); });
});
