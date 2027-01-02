import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { Link, useLocation } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Check, Clock, Search } from "lucide-react";
import { SEOHead } from "@/components/SEOHead";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadProblem } from "@/local/LoadProblem";
import { localRequest, NotebookError } from "@/lib/local-request";
import { showDate } from "@/lib/local-date";
import {
  askedName, beforeYouPress, chatLine, chatName, choiceText, computerText, goneText, openComputers, whatStays, whatWent,
  type Asked, type Computer, type Forgotten, type PastChat, type Preview,
} from "@/lib/past-chats";

// PAST CHATS (2.0.14, #1780): the chats Godspeed saved, and the button that has one forgotten. Three steps on one page,
// one at a time: the list, what goes and what stays, and what went. Nothing goes without the second step, and no link
// leads into it: a chat is forgotten by a press on the red button, with exactly the ticks that are on the page then.
const STEP = 20;
const LOOK_AGAIN = "The notebook did not answer, so it is not certain that your yes arrived. Look again, and you will see.";

const panel = "rounded-lg border bg-card p-4 sm:p-5";
const Quote = ({ children }: { children: ReactNode }) => <span className="block break-words text-sm text-muted-foreground">“{children}”</span>;
const Problem = ({ children }: { children: ReactNode }) => <div role="alert" className="space-y-3 rounded-lg border border-destructive/50 bg-destructive/10 p-4 text-sm">{children}</div>;

// The first few of a long list, and the rest when it is asked for. `atLeast`: how many are never held back.
function Some<T>({ items, show, className, atLeast = 0 }: { items: T[]; show: (item: T, i: number) => ReactNode; className?: string; atLeast?: number }) {
  const few = Math.max(6, atLeast), [all, setAll] = useState(items.length <= few + 2);
  return <>
    <ul className={className}>{(all ? items : items.slice(0, few)).map(show)}</ul>
    {!all && <Button type="button" variant="outline" className="min-h-11" onClick={() => setAll(true)}>Show all {items.length}</Button>}
  </>;
}

const STATE_ICON = { done: <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />, coming: <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />, waiting: <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />, old: <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" /> };
function Computers({ computers, tools }: { computers: Computer[]; tools?: string[] }) {
  if (!computers.length) return <p className="text-sm">None of your computers has answered yet. Each removes its own copy within about an hour, or when it is next on.</p>;
  return <ul className="space-y-2">{computers.map((c) => <li key={c.computer} className="flex gap-2 text-sm">{STATE_ICON[c.state]}<span className="min-w-0 break-words"><strong>{c.computer}</strong>: {computerText(c, tools)}</span></li>)}</ul>;
}

function ChatCard({ chat, onForget }: { chat: PastChat; onForget: () => void }) {
  return <li className={panel + " flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"}>
    <div className="min-w-0 space-y-1">
      <p className="line-clamp-2 break-words font-medium">{chat.starts || "A chat without words"}</p>
      <p className="break-words text-sm text-muted-foreground">{chatLine(chat)}</p>
      {chat.found === "meaning" && <p className="text-sm text-muted-foreground">It means something like your words, and does not say them.</p>}
    </div>
    <Button type="button" variant="outline" className="min-h-11 shrink-0" data-chat={chat.chat} aria-label={"Forget this chat: " + chatName(chat)} onClick={onForget}>Forget this chat</Button>
  </li>;
}

// The second step.
function Look({ chat, heading, onBack, onDone, onBusy }: { chat: PastChat; heading: RefObject<HTMLHeadingElement>; onBack: () => void; onDone: (result: Forgotten, chat: PastChat) => void; onBusy: (busy: boolean) => void }) {
  const [seen, setSeen] = useState<(Preview & { ticked: number }) | null>(null), [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [problem, setProblem] = useState(""), [again, setAgain] = useState(false), [round, setRound] = useState(0), [working, setWorking] = useState(false);
  const pressed = useRef(false), open = useRef(true), known = useRef(ticks);
  known.current = ticks;
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  useEffect(() => {
    const leave = new AbortController();
    setSeen(null); setProblem(""); setAgain(false);
    localRequest("past-chats/preview", { chat: chat.chat }, { signal: leave.signal }).then((found: Preview) => {
      if (leave.signal.aborted) return;
      // A tick the person set or took away stays as it was, whatever else is new. Those with a tick come first, so none
      // of them is held back behind "Show all".
      const now = Object.fromEntries(found.choice.map((c) => [c.id, known.current[c.id] ?? c.ticked]));
      const on = found.choice.filter((c) => now[c.id]);
      setTicks(now); setSeen({ ...found, choice: [...on, ...found.choice.filter((c) => !now[c.id])], ticked: on.length });
    }, (error: Error) => { if (!leave.signal.aborted) setProblem(error.message); });
    return () => leave.abort();
  }, [chat.chat, round]);

  async function forget() {
    if (!seen || pressed.current) return;
    pressed.current = true; setWorking(true); setProblem(""); onBusy(true);
    try {
      const result: Forgotten = await localRequest("past-chats/forget", { preview: seen.id, also: seen.choice.filter((c) => ticks[c.id]).map((c) => c.id), yes: "Forget this chat" });
      onBusy(false); onDone(result, seen.chat);
    } catch (error) {
      onBusy(false);
      if (!open.current) return;
      const status = error instanceof NotebookError ? error.status : 0;
      // No answer: the yes may have arrived. Another look tells.
      setAgain(!status || status === 409); setProblem(status ? (error as Error).message : LOOK_AGAIN);
    } finally { pressed.current = false; if (open.current) setWorking(false); }
  }

  const back = <Button type="button" variant="outline" className="min-h-11" disabled={working} onClick={onBack}>{seen && !seen.chat.forgotten ? "Keep this chat" : "Back to the chats"}</Button>;
  const before = seen ? beforeYouPress(seen) : [];
  return <section aria-labelledby="forget-heading" className="space-y-5">
    <h2 id="forget-heading" ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">Forget this chat?</h2>
    <div className={panel + " space-y-1"}>
      <p className="break-words font-medium">{chat.starts || "A chat without words"}</p>
      <p className="break-words text-sm text-muted-foreground">{chatLine(seen?.chat.messages ? seen.chat : chat)}</p>
      {chat.guessed && <p className="text-sm text-muted-foreground">These messages were saved before Godspeed kept the name of each chat. Messages less than two hours apart are taken for one chat.</p>}
    </div>

    {!seen && !problem && <>
      <p role="status" className="text-sm">Looking for everything this chat left behind. With many chats this can take a minute. Nothing is removed yet.</p>
      <div className="space-y-3" aria-hidden="true"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
      {back}
    </>}
    {!seen && problem && <><Problem><p>{problem}</p></Problem><div className="flex flex-wrap gap-3"><Button type="button" className="min-h-11" onClick={() => setRound(round + 1)}>Try again</Button>{back}</div></>}

    {seen?.chat.forgotten && <><p role="status">You already asked Godspeed to forget this chat. Below your chats you see how far each of your computers is.</p>{back}</>}
    {seen && !seen.chat.forgotten && <>
      <p>When you press the red button, Godspeed deletes the messages of this chat, and each of your computers deletes the copy its AI program keeps. <strong>You cannot undo this.</strong></p>
      <section aria-labelledby="goes-heading" className={panel + " space-y-3"}>
        <h3 id="goes-heading" className="text-base font-semibold">This goes</h3>
        <Some items={seen.always} className="list-disc space-y-2 pl-5 text-sm" show={(a, i) => <li key={i} className="break-words">{goneText(a)}{a.words && <Quote>{a.words}</Quote>}</li>} />
      </section>
      {seen.choice.length > 0 && <section aria-labelledby="choice-heading" className={panel + " space-y-3"}>
        <h3 id="choice-heading" className="text-base font-semibold">You decide about this</h3>
        <p className="text-sm text-muted-foreground">What you tick goes for good. Everything else stays.</p>
        <Some items={seen.choice} atLeast={seen.ticked} className="divide-y" show={(c) => <li key={c.id} className="flex items-start gap-3 py-1">
          <Checkbox id={"choice-" + c.id} className="mt-3.5" disabled={working} checked={!!ticks[c.id]} aria-describedby={"about-" + c.id} onCheckedChange={(on) => setTicks((t) => ({ ...t, [c.id]: on === true }))} />
          <div className="min-w-0 flex-1 pb-2">
            <Label htmlFor={"choice-" + c.id} className="flex min-h-11 items-center break-words leading-snug [overflow-wrap:anywhere]">{c.title}</Label>
            <div id={"about-" + c.id} className="space-y-1"><p className="text-sm text-muted-foreground">{choiceText(c)}</p>{c.words && <Quote>{c.words}</Quote>}</div>
          </div>
        </li>} />
      </section>}
      {seen.texts.length > 0 && <section aria-labelledby="texts-heading" className={panel + " space-y-3"}>
        <h3 id="texts-heading" className="text-base font-semibold">Only you can change these</h3>
        <p className="text-sm">These pages of yours repeat words of this chat. Godspeed leaves them as they are. Ask your assistant to take the words out, or do it yourself.</p>
        <Some items={seen.texts} className="list-disc space-y-1 pl-5 text-sm" show={(t) => <li key={t} className="break-words [overflow-wrap:anywhere]">{t}</li>} />
      </section>}
      <section aria-labelledby="stays-heading" className="space-y-1">
        <h3 id="stays-heading" className="text-base font-semibold">What stays</h3>
        <p className="text-sm">{whatStays(seen.stays)}</p>
      </section>
      {before.length > 0 && <section aria-labelledby="before-heading" className="space-y-2 rounded-lg border border-warning/60 bg-warning/10 p-4">
        <h3 id="before-heading" className="flex items-center gap-2 text-base font-semibold"><AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />Before you press</h3>
        {before.map((b) => <p key={b} className="text-sm">{b}</p>)}
      </section>}
      {problem && <Problem><p>{problem}</p></Problem>}
      <div className="flex flex-wrap items-center gap-3">
        {again ? <Button type="button" className="min-h-11" onClick={() => setRound(round + 1)}>Look again</Button>
          : <Button type="button" variant="destructive" className="min-h-11" disabled={working} onClick={() => { void forget(); }}>Forget this chat</Button>}
        {back}
      </div>
      {working && <p role="status" className="text-sm">Forgetting this chat. This can take a minute. You can leave this page, and it goes on.</p>}
    </>}
  </section>;
}

// The third step.
function Went({ result, chat, heading, onBack }: { result: Forgotten; chat: PastChat; heading: RefObject<HTMLHeadingElement>; onBack: () => void }) {
  const stays = whatStays(result.stays);
  return <section aria-labelledby="went-heading" className="space-y-5">
    <h2 id="went-heading" ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">{result.later ? "This chat is on its way out" : result.already ? "This chat was forgotten already" : "This chat is forgotten"}</h2>
    <div className="space-y-2">{whatWent(result).map((s) => <p key={s}>{s}</p>)}</div>
    <section aria-labelledby="computers-heading" className={panel + " space-y-3"}>
      <h3 id="computers-heading" className="text-base font-semibold">The copies on your computers</h3>
      <Computers computers={result.computers} tools={[chat.app]} />
      <p className="text-sm text-muted-foreground">You find this again below your past chats.</p>
    </section>
    {stays && <section aria-labelledby="still-heading" className="space-y-1"><h3 id="still-heading" className="text-base font-semibold">What stays</h3><p className="text-sm">{stays}</p></section>}
    {result.secret && <p className="rounded-lg border border-warning/60 bg-warning/10 p-4 text-sm">Something in this chat looked like a password or a key. Change it, because a copy may still exist somewhere.</p>}
    <Button type="button" className="min-h-11" onClick={onBack}>Back to the chats</Button>
  </section>;
}

// What was asked before, and how far each computer is.
function AskedBefore({ asked }: { asked: Asked[] }) {
  if (!asked.length) return null;
  return <section aria-labelledby="asked-heading" className="space-y-3">
    <h2 id="asked-heading" className="text-xl font-semibold">Chats you asked Godspeed to forget</h2>
    <p className="text-sm text-muted-foreground">Here you see whether each of your computers has removed its own copy.</p>
    <Some items={asked} className="space-y-3" show={(r) => <li key={r.id} className={panel + " space-y-3"}>
      <div><p className="break-words font-medium">{askedName(r)}</p><p className="text-sm text-muted-foreground">You asked on {showDate(r.at, "date")}.{r.computers.length > 0 && !openComputers(r.computers) && " Every computer is done."}</p></div>
      <Computers computers={r.computers} tools={r.tools} />
    </li>} />
  </section>;
}

type Step = { at: "list" } | { at: "look"; chat: PastChat } | { at: "went"; result: Forgotten; chat: PastChat };
export default function PastChats() {
  const qc = useQueryClient(), location = useLocation(), given = String((location.state as { words?: string } | null)?.words || "");
  const [words, setWords] = useState(given), [asked, setAsked] = useState(given), [limit, setLimit] = useState(STEP), [step, setStep] = useState<Step>({ at: "list" }), [gone, setGone] = useState<string[]>([]);
  const heading = useRef<HTMLHeadingElement>(null), list = useRef<HTMLDivElement>(null), from = useRef(""), busy = useRef(false);
  // What was said in a chat is asked for when it is looked at, and not kept in the page for later.
  const chats = useQuery<{ data: PastChat[]; more: boolean }>({
    queryKey: ["past-chats", asked, limit], gcTime: 0, retry: false, refetchOnWindowFocus: false, placeholderData: keepPreviousData,
    queryFn: ({ signal }) => localRequest(`past-chats?limit=${limit}&q=${encodeURIComponent(asked)}`, undefined, { signal }),
  });
  const before = useQuery<{ data: Asked[] }>({ queryKey: ["past-chats-asked"], gcTime: 0, refetchInterval: 60_000, queryFn: ({ signal }) => localRequest("past-chats/status", undefined, { signal }) });

  const look = (text: string) => { setWords(text); setAsked(text.trim()); setLimit(STEP); };
  // The search at the top of the window leads here with its words, also when this page is open already.
  useEffect(() => { if (given && !busy.current) { look(given); setStep({ at: "list" }); } }, [location.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // A new step is read from its heading. Back in the list, the person is where they left it.
  useEffect(() => {
    if (step.at !== "list") { heading.current?.focus(); return; }
    if (!from.current) return;
    const button = [...(list.current?.querySelectorAll<HTMLElement>("[data-chat]") || [])].find((b) => b.dataset.chat === from.current);
    from.current = ""; (button || list.current)?.focus();
  }, [step]);

  function done(result: Forgotten, chat: PastChat) {
    setStep({ at: "went", result, chat }); setGone((g) => [...g, chat.chat]);
    // Every other page may still hold something that is gone now.
    qc.removeQueries({ type: "inactive" }); void qc.invalidateQueries();
  }
  const found = (chats.data?.data || []).filter((c) => !gone.includes(c.chat)), fresh = !chats.isPlaceholderData;
  return <div className="max-w-3xl space-y-6">
    <SEOHead title="Past chats - Godspeed Mission Control" noIndex />
    <Link to="/dashboard/settings" className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Back to settings</Link>
    <h1 className="text-2xl font-semibold">Past chats</h1>
    {step.at === "look" && <Look key={step.chat.chat} chat={step.chat} heading={heading} onBusy={(now) => { busy.current = now; }} onBack={() => setStep({ at: "list" })} onDone={done} />}
    {step.at === "went" && <Went result={step.result} chat={step.chat} heading={heading} onBack={() => setStep({ at: "list" })} />}
    {step.at === "list" && <>
      <p>Godspeed saves your chats with your AI programs, so that you and your assistant can find again what was said. Here you can look for a chat and have it forgotten.</p>
      <form role="search" className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(e: FormEvent) => { e.preventDefault(); look(words); }}>
        <div className="flex-1 space-y-2"><Label htmlFor="find-chat">Find a chat</Label><Input id="find-chat" type="search" autoComplete="off" className="h-11" value={words} maxLength={500} placeholder="A word that was said in it" onChange={(e) => setWords(e.target.value)} /></div>
        <Button type="submit" className="min-h-11"><Search aria-hidden="true" />Find</Button>
      </form>
      <div ref={list} tabIndex={-1} className="space-y-3 outline-none">
        <h2 className="break-words text-xl font-semibold">{asked ? `Chats about "${asked}"` : "Your newest chats"}</h2>
        {chats.isFetching && <p role="status" className="text-sm text-muted-foreground">Looking through your saved chats.</p>}
        {chats.isPending && <div className="space-y-3" aria-hidden="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>}
        <LoadProblem what="Your saved chats" query={chats} />
        {chats.isSuccess && fresh && !found.length && (asked
          ? <div className={panel + " space-y-3"}><p>No saved chat fits these words. Try one single word that was said in it.</p><Button type="button" variant="outline" className="min-h-11" onClick={() => look("")}>Show the newest chats</Button></div>
          : <div className={panel}><p>No chat is saved yet. Godspeed looks for new ones every hour, so a chat with one of your AI programs is here about an hour later.</p></div>)}
        {found.length > 0 && <ul className={"space-y-3" + (fresh ? "" : " opacity-60")}>{found.map((c) => <ChatCard key={c.chat} chat={c} onForget={() => { from.current = c.chat; setStep({ at: "look", chat: c }); }} />)}</ul>}
        {chats.data?.more && <Button type="button" variant="outline" className="min-h-11" disabled={chats.isFetching} onClick={() => setLimit(limit + STEP)}>Show more chats</Button>}
      </div>
      <AskedBefore asked={before.data?.data || []} />
    </>}
  </div>;
}
