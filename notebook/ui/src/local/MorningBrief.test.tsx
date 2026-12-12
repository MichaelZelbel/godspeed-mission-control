// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { MorningBrief, BRIEF_LANGUAGES } from "./MorningBrief";
import { WAIT } from "@/test/wait-limits";

// Settings > Morning brief (2.0.0-beta.44, ticket 18, #1466): the brief's hour and zone, its 13
// languages, the areas and what is at stake, proposed sites to tick, calendars by their secret address,
// Gmail and LinkedIn's count, every source's sentence, removal that asks first, and a brief sent at
// once. Every name, address and mailbox here is made up.
const SECRET = "https://calendar.invented.test/calendar/ical/fictional/private-0a1b2c3d4e5f/basic.ics";
const base = {
  available: true, here: true, owner: null,
  when: { routine: { id: "job-brief", time: "07:30", times: ["07:30"], weekdays: [0, 1, 2, 3, 4, 5, 6], paused: false, delivery: "telegram" }, zone: "America/Sao_Paulo" },
  language: "pt",
  areas: [{ id: "personal-ai", name: "Personal AI", stake: "I build a fictional assistant and want to be heard on it.", languages: ["pt", "en"] }],
  sources: [
    { id: "watch", kind: "watch", label: "Your watch topics", note: null, enabled: true, area: null, last: null },
    { id: "gmail", kind: "mail", label: "Gmail", note: "Only mail from people.", enabled: true, area: null, last: { ok: true, today: true, at: "2026-12-11T06:00:00Z", count: 4, error_kind: null, words: null } },
    { id: "calendar-0a1b2c3d", kind: "calendar", label: "Fictional work", note: null, enabled: true, area: null, link_here: true, last: { ok: true, today: true, at: "2026-12-11T06:00:00Z", count: 3, error_kind: null, words: null } },
  ],
  gmail: { connected: true, address: "ada@invented.test", window: true },
  setup_times: { gmail_app_password_minutes: 5, calendar_link_minutes: 3, telegram_qr_minutes: 2 },
  search_seconds: 20,
};

function serve(routes: Record<string, (body?: any) => [number, unknown]>) {
  const calls: { route: string; body?: any }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const route = String(url).replace(/^\/api\//, ""), body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ route, body });
    const [status, data] = (routes[route] || (() => [404, { error: "unknown" }]))(body);
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MorningBrief /></QueryClientProvider>);
const linkedin = (count: number) => () => [200, { connected: true, count, days: 21, error: null }] as [number, unknown];

describe("The morning brief in Settings", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("shows the hour and zone, the 13 languages by their own names, an area with its stake, Gmail's address and LinkedIn's count", async () => {
    serve({ "brief/settings": () => [200, base], "brief/settings/linkedin": linkedin(17) });
    show();
    expect(await screen.findByText(/Your brief comes every day at/, undefined, WAIT)).toHaveTextContent("07:30, America/Sao_Paulo time.");
    expect(screen.getByText(/To change it, tell your assistant the city you live in/)).toBeInTheDocument();
    expect((screen.getByLabelText("Time of your brief") as HTMLInputElement).value).toBe("07:30");
    const languages = screen.getByLabelText("Language of your brief") as HTMLSelectElement;
    expect(Array.from(languages.options).map(o => o.textContent)).toEqual(["English", "Español", "Português", "Français", "Deutsch", "Italiano", "Nederlands", "हिन्दी", "日本語", "한국어", "Bahasa Indonesia", "Türkçe", "العربية"]);
    expect(languages.options).toHaveLength(13);
    expect(languages.value).toBe("pt");
    const area = screen.getByRole("article", { name: "Personal AI" });
    expect(within(area).getByText(/At stake for you:/)).toHaveTextContent("I build a fictional assistant and want to be heard on it.");
    expect(screen.getByText(/Connected as/)).toHaveTextContent("ada@invented.test");
    expect(await screen.findByText(/LinkedIn sent this mailbox 17 emails in the last 21 days/, undefined, WAIT)).toBeInTheDocument();
    const table = screen.getByRole("table");
    expect(within(table).getByText("Making a Gmail app password").nextSibling).toHaveTextContent("5 minutes");
    expect(within(table).getByText("Copying a calendar's secret address").nextSibling).toHaveTextContent("3 minutes");
    expect(within(table).getByText("Connecting Telegram by QR code").nextSibling).toHaveTextContent("2 minutes");
  });

  it("says when LinkedIn does not write to the connected mailbox", async () => {
    serve({ "brief/settings": () => [200, base], "brief/settings/linkedin": linkedin(0) });
    show();
    expect(await screen.findByText(/LinkedIn sent this mailbox no email in the last 21 days/, undefined, WAIT)).toBeInTheDocument();
  });

  it("changes the hour through the brief's routine time change, and the language through setBriefLanguage", async () => {
    const calls = serve({ "brief/settings": () => [200, base], "brief/settings/linkedin": linkedin(1), "functions/personal-operation": () => [200, { data: {} }], });
    show();
    fireEvent.change(await screen.findByLabelText("Time of your brief", undefined, WAIT), { target: { value: "09:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this time" }));
    expect(await screen.findByText("Saved. Your brief comes at 09:30.", undefined, WAIT)).toBeInTheDocument();
    expect(calls.find(c => c.route === "functions/personal-operation")?.body).toEqual({ type: "routine-change", id: "job-brief", calendar: { times: ["09:30"], weekdays: [0, 1, 2, 3, 4, 5, 6] } });
    serve({ "brief/settings": body => body ? [200, { language: "ja" }] : [200, base], "brief/settings/linkedin": linkedin(1) });
    fireEvent.change(screen.getByLabelText("Language of your brief"), { target: { value: "ja" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the language" }));
    expect(await screen.findByText("Saved. Your next brief is written in 日本語.", undefined, WAIT)).toBeInTheDocument();
  });

  it("proposes sites and searches to tick, uses only the ticked ones, and waits plainly for yesterday's news", async () => {
    const proposal = { area: "personal-ai", dropped: [{ url: "https://news.google.com/rss", reason: "news-aggregator" }], sources: [
      { id: "personal-ai-feed-1a2b3c4d", kind: "feed", label: "Fictional maker blog", area: "personal-ai", url: "https://maker.invented.test/feed.xml", site: "https://maker.invented.test/", maker: true },
      { id: "personal-ai-feed-5e6f7a8b", kind: "feed", label: "Fictional gossip site", area: "personal-ai", url: "https://gossip.invented.test/rss", site: "https://gossip.invented.test/", maker: false },
      { id: "personal-ai-search-9c0d1e2f", kind: "search", label: "assistente pessoal IA", area: "personal-ai", query: "assistente pessoal IA", lang: "pt" },
    ] };
    let release: () => void = () => {};
    const calls = serve({ "brief/settings": body => {
      if (!body) return [200, base];
      if (body.op === "propose") return [200, proposal];
      if (body.op === "confirm") return [200, { area: "personal-ai", sources: [] }];
      return [400, { error: "unexpected" }];
    }, "brief/settings/linkedin": linkedin(1) });
    // Asking the AI where to look makes no searches: the page says what it waits for.
    const served = globalThis.fetch as any;
    let answer: () => void = () => {};
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (body?.op === "propose") await new Promise<void>(resolve => { answer = resolve; });
      return served(url, init);
    }));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Find where to look" }, WAIT));
    expect(await screen.findByText(/Asking your AI where to look for Personal AI/, undefined, WAIT)).toHaveTextContent("Keep this page open.");
    expect(screen.queryByText(/Each search takes about/)).toBeNull();
    answer();
    const maker = await screen.findByLabelText("Read Fictional maker blog (maker.invented.test), the maker's own news", undefined, WAIT);
    expect(maker).toBeChecked();
    expect(screen.getByText(/Left out:/)).toHaveTextContent("news.google.com, a news aggregator");
    fireEvent.click(screen.getByLabelText("Read Fictional gossip site (gossip.invented.test)"));
    expect(screen.getByLabelText('Search for "assistente pessoal IA" in Português')).toBeChecked();
    // Yesterday's news takes a while: the page says so while it waits.
    const fetchNow = globalThis.fetch as any;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (body?.op !== "preview") return fetchNow(url, init);
      calls.push({ route: "brief/settings", body });
      await new Promise<void>(resolve => { release = resolve; });
      return new Response(JSON.stringify({ preview: { area: "personal-ai", day: "2026-12-10", stories: [{ key: "s1", title: "A fictional assistant ships", links: [{ link: "https://maker.invented.test/news/1", outlet: "maker.invented.test" }] }], errors: [] } }), { status: 200 });
    }));
    fireEvent.click(screen.getByRole("button", { name: "What it would have found yesterday" }));
    expect(await screen.findByText(/Each search takes about 20 seconds/, undefined, WAIT)).toHaveTextContent("Keep this page open.");
    release();
    expect(await screen.findByText(/A fictional assistant ships/, undefined, WAIT)).toHaveTextContent("A fictional assistant ships (maker.invented.test)");
    expect(screen.getByRole("link", { name: "maker.invented.test" })).toHaveAttribute("href", "https://maker.invented.test/news/1");
    expect(calls.find(c => c.body?.op === "preview")?.body.sources.map((s: any) => s.id)).toEqual(["personal-ai-feed-1a2b3c4d", "personal-ai-search-9c0d1e2f"]);
    vi.stubGlobal("fetch", fetchNow);
    fireEvent.click(screen.getByRole("button", { name: "Use these" }));
    expect(await screen.findByText(/Saved\. The brief reads these from its next collection/, undefined, WAIT)).toBeInTheDocument();
    expect(calls.find(c => c.body?.op === "confirm")?.body).toEqual({ op: "confirm", area: "personal-ai", sources: [proposal.sources[0], proposal.sources[2]] });
  });

  it("shows a calendar with its check, empties the address field when adding, and never shows the address again", async () => {
    const calls = serve({ "brief/settings": body => {
      if (!body) return [200, base];
      if (body.op === "calendar-add") return [200, { calendar: { id: "calendar-9f8e7d6c", label: "Fictional family", note: null, events: 12 } }];
      if (body.op === "calendar-check") return [200, { id: body.id, ok: true, events_today: 2, error_kind: null, words: null }];
      return [400, { error: "unexpected" }];
    }, "brief/settings/linkedin": linkedin(1) });
    show();
    expect(await screen.findByText("Its address answered today.", undefined, WAIT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check Fictional work now" }));
    expect(await screen.findByText("Its address answered just now: 2 events today.", undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Where Google Calendar shows it" })).toHaveAttribute("href", "https://support.google.com/calendar/answer/37648");
    fireEvent.change(screen.getByLabelText("Name of the calendar"), { target: { value: "Fictional family" } });
    const address = screen.getByLabelText("Secret address in iCal format") as HTMLInputElement;
    expect(address).toHaveAttribute("autocomplete", "off");
    fireEvent.change(address, { target: { value: SECRET } });
    fireEvent.click(screen.getByRole("button", { name: "Add a calendar" }));
    expect(address.value).toBe("");
    expect(await screen.findByText("Added Fictional family: its address answered with a calendar of 12 events.", undefined, WAIT)).toBeInTheDocument();
    expect(calls.filter(c => c.body?.url === SECRET)).toHaveLength(1);
    expect(calls.filter(c => c.body?.url === SECRET).map(c => c.body.op)).toEqual(["calendar-add"]);
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(document.body.innerHTML).not.toContain("private-0a1b2c3d4e5f");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("asks before removing and names what is deleted", async () => {
    const calls = serve({ "brief/settings": body => body ? [200, { removed: body.id }] : [200, base], "brief/settings/linkedin": linkedin(1) });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Remove the calendar Fictional work" }, WAIT));
    const asking = screen.getByRole("alertdialog", { name: "Remove the calendar Fictional work?" });
    expect(asking).toHaveTextContent("Remove the calendar Fictional work? Everything collected from it is deleted at once. Its secret address on this computer is deleted with it.");
    expect(calls.some(c => c.body)).toBe(false);
    fireEvent.click(within(asking).getByRole("button", { name: "Keep it" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove Gmail" }));
    const gmail = screen.getByRole("alertdialog", { name: "Remove Gmail?" });
    expect(gmail).toHaveTextContent("Remove Gmail from your brief? Everything collected from it is deleted at once. Gmail stays connected for your assistant.");
    expect(calls.some(c => c.body)).toBe(false);
    fireEvent.click(within(gmail).getByRole("button", { name: "Remove and delete" }));
    expect(await screen.findByText("Removed.", undefined, WAIT)).toBeInTheDocument();
    expect(calls.filter(c => c.body).map(c => c.body)).toEqual([{ op: "source-remove", id: "gmail" }]);
    expect(screen.queryByRole("button", { name: "Remove Your watch topics" })).toBeNull();
  });

  it("says where a calendar's secret address is deleted when it is kept on another computer", async () => {
    serve({ "brief/settings": () => [200, { ...base, sources: [...base.sources, { id: "calendar-5e6f7a8b", kind: "calendar", label: "Fictional club", note: null, enabled: true, area: null, link_here: false, last: null }] }], "brief/settings/linkedin": linkedin(1) });
    show();
    expect(await screen.findByText("Its secret address is kept on another computer, so this computer cannot read it.", undefined, WAIT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove the calendar Fictional club" }));
    const asking = screen.getByRole("alertdialog", { name: "Remove the calendar Fictional club?" });
    expect(asking).toHaveTextContent("Everything collected from it is deleted at once. Its secret address is kept on another computer and is deleted there at that computer's next collection.");
    expect(asking).not.toHaveTextContent("on this computer");
  });

  it("changes an area's name and what is at stake in place, keeping its sources", async () => {
    const calls = serve({ "brief/settings": body => body?.op === "area-save" ? [200, { area: { ...body.area, languages: ["pt", "en"] } }] : [200, base], "brief/settings/linkedin": linkedin(1) });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Change the area Personal AI" }, WAIT));
    const stake = screen.getByLabelText("What is at stake for you in Personal AI") as HTMLInputElement;
    expect(stake.value).toBe("I build a fictional assistant and want to be heard on it.");
    fireEvent.change(stake, { target: { value: "I want to be the one people ask about fictional assistants." } });
    expect(screen.getByText("Its sites, searches and what they collected stay.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save Personal AI" }));
    expect(await screen.findByText("Saved Personal AI.", undefined, WAIT)).toBeInTheDocument();
    expect(calls.filter(c => c.body).map(c => c.body)).toEqual([{ op: "area-save", area: { id: "personal-ai", name: "Personal AI", stake: "I want to be the one people ask about fictional assistants." } }]);
    expect(screen.queryByLabelText("What is at stake for you in Personal AI")).toBeNull();
  });

  it("sends a brief now through send-now and says where to look", async () => {
    const calls = serve({ "brief/settings": body => body ? [200, { started: true, id: "job-brief", delivery: "telegram" }] : [200, base], "brief/settings/linkedin": linkedin(1) });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Send me a brief now" }, WAIT));
    expect(await screen.findByText(/Your brief is being written now/, undefined, WAIT)).toHaveTextContent("Look for it in Telegram.");
    expect(calls.filter(c => c.body).map(c => c.body)).toEqual([{ op: "send-now" }]);
  });

  it("switches the observed state of the world on, credited and linked, and keeps it out of the sources' sentences", async () => {
    let on = false;
    const view = () => ({ ...base, observed_state: { on, site: "Observed State", author: "Angel Cabrera", link: "https://observedstate.com/en/" },
      sources: on ? [...base.sources, { id: "observed-state", kind: "observed-state", label: "The observed state of the world", note: null, enabled: true, area: null, last: null }] : base.sources });
    const calls = serve({ "brief/settings": body => { if (body?.op === "observed-state") { on = body.on; return [200, { observed_state: on }]; } return [200, view()]; }, "brief/settings/linkedin": linkedin(1) });
    show();
    const box = await screen.findByRole("checkbox", { name: "Put the observed state of the world in my brief" }, WAIT);
    expect(box).not.toBeChecked();
    expect(screen.getByRole("link", { name: "Observed State" })).toHaveAttribute("href", "https://observedstate.com/en/");
    expect(screen.getByText(/by Angel Cabrera/)).toBeInTheDocument();
    fireEvent.click(box);
    expect(await screen.findByText("Switched on. Your next brief ends with the line.", undefined, WAIT)).toBeInTheDocument();
    expect(calls.filter(c => c.body).map(c => c.body)).toEqual([{ op: "observed-state", on: true }]);
    expect(await screen.findByRole("checkbox", { name: "Put the observed state of the world in my brief", checked: true }, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Your sentence for The observed state of the world" })).toBeNull();
  });

  it("on a computer that does not write the brief, says where its hour, Gmail and calendars are set", async () => {
    serve({ "brief/settings": () => [200, { ...base, here: false, owner: "fictional-server", when: { routine: null, zone: "Europe/Berlin" }, gmail: { connected: false, address: null, window: false } }] });
    show();
    expect(await screen.findByText(/Your brief is written on the computer named "fictional-server"/, undefined, WAIT)).toHaveTextContent("a calendar's secret address stays locked on the computer that reads it");
    expect(screen.queryByLabelText("Secret address in iCal format")).toBeNull();
    expect(screen.getByRole("button", { name: "Send me a brief now" })).toBeDisabled();
  });

  it("offers Connect Gmail where a window can open, and the assistant where there is no screen", async () => {
    const calls = serve({ "brief/settings": body => body ? [200, { started: true, words: "A window opened on this computer." }] : [200, { ...base, gmail: { connected: false, address: null, window: true } }] });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Gmail" }, WAIT));
    expect(await screen.findByText("A window opened on this computer.", undefined, WAIT)).toBeInTheDocument();
    expect(calls.filter(c => c.body).map(c => c.body)).toEqual([{ op: "gmail-connect" }]);
    cleanup();
    serve({ "brief/settings": () => [200, { ...base, gmail: { connected: false, address: null, window: false } }] });
    show();
    expect(await screen.findByText(/ask your assistant "Connect Gmail for me"/, undefined, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Connect Gmail" })).toBeNull();
  });

  it("is not shown where no assistant writes a brief", async () => {
    serve({ "brief/settings": () => [200, { available: false }] });
    const { container } = show();
    await new Promise(r => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
    expect(BRIEF_LANGUAGES).toHaveLength(13);
  });
});
