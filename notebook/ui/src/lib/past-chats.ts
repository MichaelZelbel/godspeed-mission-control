import { showDate, localDateISO, parseInstant } from "@/lib/local-date";

// PAST CHATS, WHAT THE PAGE SAYS (2.0.14, #1780). The server answers with what is known (server/past-chats.mjs and
// core/forget-chat.mjs say field by field what that is); here it becomes sentences. A person reads them before a
// removal nobody can take back, so each says only what is certain.

export type PastChat = {
  chat: string; guessed?: boolean; unsaved?: boolean; forgotten?: boolean; first?: string; last?: string; day?: string;
  computers?: string[]; app: string; app_name: string; messages: number; starts?: string; found?: "words" | "meaning";
};
export type Gone = { kind: string; title: string; words: string };
export type Choice = Gone & { id: string; ticked: boolean; why: string; older?: boolean; with?: number };
export type Stay = { what: string; sentence: string };
export type Preview = { id: string; chat: PastChat; always: Gone[]; choice: Choice[]; texts: string[]; stays: Stay[]; secret: boolean };
export type Computer = { computer: string; state: "done" | "coming" | "waiting" | "old"; why?: string };
export type Forgotten = {
  done?: boolean; already?: boolean; later?: boolean; id: string; went?: { messages: number; records: number; traces: number };
  kept?: string[]; rows_later?: boolean; computers: Computer[]; stays?: Stay[]; secret?: boolean;
};
export type Asked = { id: string; at: string; days: string[]; tools: string[]; apps: string[]; computers: Computer[] };

const many = (n: number, one: string, more = one + "s") => `${n} ${n === 1 ? one : more}`;
export const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] || "");
const span = (from: string, to: string) => (from === to ? showDate(from, "day") : `${showDate(from, "day")} to ${showDate(to, "day")}`);

/** "Dec 1, 2026", or "Dec 1, 2026 to Dec 3, 2026" for a chat that went on. */
export function chatDays(chat: PastChat): string {
  if (!chat.day) return "";
  const last = parseInstant(chat.last), end = last ? localDateISO(last) : chat.day;
  return span(chat.day, end > chat.day ? end : chat.day);
}
/** "Dec 1, 2026 · Claude Code on laptop · 12 messages" */
export const chatLine = (chat: PastChat) =>
  [chatDays(chat), chat.app_name + (chat.computers?.length ? " on " + listed(chat.computers) : ""), many(chat.messages, "message").replace(" ", "\u00a0")].filter(Boolean).join(" · ");
/** What one of several buttons with the same words is about, for a person who hears the page. */
export const chatName = (chat: PastChat) => `${[chatDays(chat), chat.app_name].filter(Boolean).join(", ")}${chat.starts ? `, "${chat.starts}"` : ""}`;

const dated = (title: string) => title.replace(/\d{4}-\d{2}-\d{2}/, (day) => "of " + showDate(day, "day"));
/** One thing that always goes. */
export function goneText({ kind, title }: Gone): string {
  if (kind === "saved messages") return title + " in Godspeed";
  if (kind === "line in the day log") return "A line in your " + dated(title).replace(/^D/, "d");
  if (kind === "words at a reminder") return `What you said about the reminder "${title}"`;
  if (kind === "words that ended a fact") return `What you said about "${title}"`;
  if (kind === "note of the nightly run") return "What Godspeed noted down from it at night";
  if (kind === "Now note") return "What the note about what is going on now says about it";
  return title;
}
const WHY: Record<string, string> = {
  from: "Godspeed learned it from this chat", during: "saved while you talked", repeats: "repeats words of this chat",
  named: "named in this chat for the first time", unsure: "from this chat or from another one",
};
/** Where something the person can choose comes from: "Note, saved while you talked". */
export function choiceText({ kind, why, older, with: parts }: Choice): string {
  const from = [kind.charAt(0).toUpperCase() + kind.slice(1), WHY[why], older && "there before this chat"].filter(Boolean).join(", ") + ".";
  return parts ? `${from} ${parts === 1 ? "One thing that belongs to it goes" : `${parts} things that belong to it go`} too.` : from;
}

/** What to do before the yes. */
export function beforeYouPress({ chat, always, stays, secret }: Preview): string[] {
  return [
    ...(chat.app === "codex" || always.some((a) => a.kind === "pictures") ? ["Pictures that Codex made in this chat go with it. Save the ones you want to keep first."] : []),
    ...(stays.some((s) => s.what === "shared") ? ["If you shared this chat on the internet, stop sharing it in OpenCode first, on the computer where you had it. Until then it stays there and on the internet."] : []),
    ...(secret ? ["Something in this chat looks like a password or a key. Change it in any case, because a copy may still exist somewhere."] : []),
  ];
}
/** What nobody but the person, or nobody at all, can take away, as one paragraph. */
export const whatStays = (stays: Stay[] = []) => stays.filter((s) => s.what !== "shared")
  .map((s) => (s.what === "history" ? "Older versions of your files, with this chat in them, stay in your private GitHub repository and on the computers that share it." : s.sentence)).join(" ");

/** What went, in sentences. */
export function whatWent(r: Forgotten): string[] {
  if (r.later) return ["Your yes is saved. Godspeed could not finish just now, so the rest goes by itself within about an hour. You do not have to do anything."];
  if (r.already) return ["You had asked for this before, so there was nothing left to do here."];
  const { messages = 0, records = 0, traces = 0 } = r.went || {};
  return [
    r.rows_later ? `${many(messages, "saved message")} of this chat ${messages === 1 ? "goes" : "go"} within about an hour, because another program is using the saved chats right now. No search shows them any more.`
      : `${many(messages, "saved message")} of this chat ${messages === 1 ? "is" : "are"} gone. No search finds ${messages === 1 ? "it" : "them"} any more.`,
    ...(records ? [`${many(records, "thing")} you chose ${records === 1 ? "is" : "are"} gone too.`] : []),
    ...(traces ? [`${many(traces, "other place")} said something from this chat, and ${traces === 1 ? "does" : "do"} not any more.`] : []),
    ...(r.kept?.length ? [`Only the name of ${listed(r.kept.map((k) => `"${k}"`))} is still written down, because something you kept points to it.`] : []),
  ];
}

/** How far one computer is, as the end of a sentence that starts with its name. */
export function computerText({ state, why }: Computer, tools: string[] = []): string {
  if (state === "done") return "done";
  if (state === "coming") return "not yet. It removes its copy within about an hour, or when it is next on.";
  if (state === "old") return "not possible yet. Godspeed is too old there and can go on saving this chat. Update it, and then it removes its copy.";
  if (why === "in-use") return "not yet. The chat was used there a short while ago. It goes about an hour after its last message.";
  if (why === "locked") return "not yet. The AI program is using its files. Close it there, and the copy goes within about an hour.";
  if (why === "not-supported" && tools.includes("opencode")) return "not yet. If you shared this chat on the internet, stop sharing it in OpenCode there. Godspeed tries again every hour.";
  if (why === "not-supported") return "not yet. Godspeed could not find a safe way to remove the copy the AI program keeps there. It tries again every hour, and you can delete the chat in that program yourself.";
  return "not yet. It did not work there. Godspeed tries again every hour.";
}
export const openComputers = (computers: Computer[]) => computers.filter((c) => c.state !== "done").length;
/** "A chat of Dec 1, 2026 with Claude Code" */
export const askedName = ({ days, apps }: Asked) => `A chat${days.length ? " of " + span(days[0], days[days.length - 1]) : ""}${apps.length ? " with " + listed(apps) : ""}`;
