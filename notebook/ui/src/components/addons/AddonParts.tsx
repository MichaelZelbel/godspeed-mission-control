import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";
import { Link, useLocation } from "react-router-dom";
import { Check, Circle, Download, Loader2, Plus, Trash2, X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { personLabel } from "@/components/timeline/people";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import type { ActionSlot, DraftEntry, FieldDraft, PageDrafts } from "./AddonDrafts";
import { MEDIA_UPLOAD_MAX_BYTES, MEDIA_UPLOAD_MAX_MB } from "../../../../shared/media-limits.mjs";
import type { AddonFieldValue } from "@/lib/addon-chat";
import { NOTE_AUTOSAVE_MS } from "@/lib/autosave";
import { openAddonChat } from "./AddonChatDock";
import { addonPagePath } from "@/lib/addon-pages";
import type { ActionReply, PublicFileAction } from "../../../../shared/addon-wire.mjs";
import type { AddonPartModel } from "../../../../shared/addon-page.mts";
import { sameJobScope, type JobScope } from "../../../../shared/addon-routes.mjs";
import { AddonAppBoard } from "./AddonAppBoard";

// The parts of an add-on's page (core/addon-notebook.mjs). Every string the add-on sent is shown as
// text; nothing it sends is rendered as markup, and a kind this screen does not know is one plain line.
export type Part = AddonPartModel;
export const fieldLabel = (part: Part) => String(part.label || part.title || (part.kind === "list" ? "List" : "Text"));
export type SaveResult<T> = { state: "saved"; value: T; base?: string; warning?: string } | { state: "conflict"; current: T; base?: string };
export type { JobScope } from "../../../../shared/addon-routes.mjs";
export type ListedJob = JobScope & { job: string };
export type { ActionReply } from "../../../../shared/addon-wire.mjs";
export type Api = {
  save: (part: string, value: any, base: any, binding: string | undefined, indices?: (number | null)[]) => Promise<SaveResult<any>>;
  actLegacy: (part: string, command: string, input: Record<string, string>) => Promise<ActionReply>;
  job: (job: string) => Promise<ActionReply>;
  act: (scope: JobScope, input: Record<string, string>, previous: string | null, confirmed?: boolean, command?: string) => Promise<ActionReply>;
  observe: (scope: JobScope, job: string) => Promise<ActionReply | null>;
  answer: (scope: JobScope, job: string, phase: string, answer: string) => Promise<ActionReply>;
  stop: (scope: JobScope, job: string, phase?: string) => Promise<ActionReply>;
  upload: (url: string, file: File, input?: Record<string, string>) => Promise<ActionReply>;
  refresh: () => void;
};

// Typing is saved after a pause, one write at a time. A section that changed since this page loaded
// it is not overwritten: the newer text is shown beside what the person typed, and they choose.
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export type AddonEditor = { settle: () => Promise<void>; version: () => number };
type FieldHelp = {
  focus: () => void;
  register: (editor: AddonEditor) => () => void;
  request?: () => void;
  busy: boolean;
  status?: string;
  problem?: string;
  review?: ReactNode;
  overlay?: { value: AddonFieldValue; editable: boolean; edit: (value: AddonFieldValue) => void };
};
type ActionLocation = { actions?: Map<string, ActionSlot>; draftKey?: string };
type DraftLocation = ActionLocation & { drafts?: PageDrafts; draftKey?: string; help?: FieldHelp };

function useField<T>(initial: T, save: (value: T, base: T | string, previous: T, binding?: string) => Promise<SaveResult<T>>, location: DraftLocation, binding?: string, section?: string, sameValue = same, source?: unknown) {
  const { drafts, draftKey, help } = location;
  const version = useRef(0);
  const [entry] = useState<DraftEntry<T>>(() => (draftKey && drafts?.get(draftKey)) || {
    snapshot: { value: initial, base: { value: initial, section, binding }, conflict: null, error: "", warning: "", resolving: false },
    blocked: false, busy: false, again: false, listeners: new Set(),
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subscribe = useCallback((listener: () => void) => {
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }, [entry]);
  const getSnapshot = useCallback(() => entry.snapshot, [entry]);
  const state = useSyncExternalStore(subscribe, getSnapshot);
  const publish = useCallback((change: Partial<FieldDraft<T>>) => {
    entry.snapshot = { ...entry.snapshot, ...change };
    entry.listeners.forEach((listener) => listener());
  }, [entry]);

  useEffect(() => {
    const { value, base } = entry.snapshot;
    if (entry.busy || entry.blocked || !same(value, base.value)) return;
    // A fresh server response with the same value can reuse the existing editor state.
    const next = sameValue(value, initial) ? value : initial;
    publish({ value: next, base: { value: next, section, binding } });
  }, [initial, section, binding, sameValue, entry, publish]);

  const flush = useCallback(async (keepingDraft = false) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const { value: sent, base: baseline } = entry.snapshot;
    if (entry.blocked) return;
    if (entry.busy) { entry.again = true; return; }
    if (same(sent, baseline.value)) return;
    entry.busy = true;
    try {
      const write = save(sent, baseline.section ?? baseline.value, baseline.value, baseline.binding);
      entry.pending = write.then(() => {}, () => {});
      const result = await write;
      if (result.state === "conflict") {
        entry.blocked = true;
        publish({ conflict: result });
      } else {
        const value = same(entry.snapshot.value, sent) ? result.value : entry.snapshot.value;
        publish({
          value, base: { ...baseline, value: result.value, section: result.base },
          conflict: null, error: "", warning: result.warning ?? "",
        });
      }
    } catch (e: any) {
      if (keepingDraft) entry.blocked = true;
      publish({ error: e.message || "This could not be saved." });
    } finally {
      entry.busy = false;
      entry.pending = undefined;
      if (keepingDraft) publish({ resolving: false });
      if (draftKey && drafts?.get(draftKey) === entry && !entry.snapshot.conflict &&
          same(entry.snapshot.value, entry.snapshot.base.value)) drafts.delete(draftKey);
      if (entry.again) { entry.again = false; void flush(); }
    }
  }, [save, entry, publish, drafts, draftKey]);
  // A fresh page reading tells a stopped draft whether the server's text moved on. The draft stays if the
  // text is back to what it started from (an ordinary change again) and goes if the server holds the same words.
  useEffect(() => {
    const { value, base, conflict } = entry.snapshot;
    // Only a page that still keeps this field in the note the draft was made for may end the conflict.
    if (!conflict || entry.busy || binding !== base.binding) return;
    if (sameValue(initial, value)) {
      entry.blocked = false;
      publish({ conflict: null, value: initial, base: { value: initial, section, binding }, error: "" });
      if (draftKey) drafts?.delete(draftKey);
    } else if (sameValue(initial, base.value)) {
      entry.blocked = false;
      publish({ conflict: null, base: { value: initial, section, binding }, error: "" });
      void flush();
    }
  }, [source]);
  const register = help?.register;
  useEffect(() => register?.({
    version: () => version.current,
    settle: async () => {
      while (entry.pending) await entry.pending;
      await flush();
      while (entry.pending) await entry.pending;
      if (entry.blocked || !same(entry.snapshot.value, entry.snapshot.base.value)) {
        throw new Error("Finish saving your manual edits before asking Godspeed.");
      }
    },
  }), [entry, flush, register]);
  const touch = () => { version.current++; };
  const change = (next: T) => {
    touch();
    if (draftKey && drafts) {
      if (entry.busy || entry.blocked || !same(next, entry.snapshot.base.value)) drafts.set(draftKey, entry);
      else drafts.delete(draftKey);
    }
    publish({ value: next, error: "" });
    if (entry.blocked) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), NOTE_AUTOSAVE_MS);
  };
  useEffect(() => () => { if (timer.current) void flush(); }, [flush]);
  // A tab that is closed or hidden does not wait for the pause: the typing goes out now.
  useEffect(() => {
    const leaving = () => { if (timer.current) void flush(); };
    const hidden = () => { if (document.visibilityState === "hidden") leaving(); };
    window.addEventListener("pagehide", leaving);
    document.addEventListener("visibilitychange", hidden);
    return () => { window.removeEventListener("pagehide", leaving); document.removeEventListener("visibilitychange", hidden); };
  }, [flush]);
  const resolve = (keep: boolean) => {
    const { conflict, base, value } = entry.snapshot;
    if (!conflict || entry.busy) return;
    touch();
    const nextBase = { ...base, value: conflict.current, section: conflict.base };
    entry.blocked = false;
    if (keep && !same(value, conflict.current)) {
      publish({ base: nextBase, resolving: true });
      void flush(true);
    } else {
      publish({ base: nextBase, conflict: null, value: conflict.current });
      if (draftKey) drafts?.delete(draftKey);
    }
  };
  return {
    ...state, conflict: state.conflict?.current ?? null,
    change, flush, touch, keepMine: () => resolve(true), useNewer: () => resolve(false),
  };
}

function Conflict({ newer, resolving, keepMine, useNewer }: { newer: string; resolving: boolean; keepMine: () => void; useNewer: () => void }) {
  return (
    <Alert role="alert">
      <AlertDescription className="space-y-2">
        <p>This changed while you were typing. Your text is kept below; the newer text is:</p>
        <p className="whitespace-pre-wrap break-words rounded border p-2 text-sm">{newer || "(empty)"}</p>
        <div className="flex flex-wrap gap-2"><Button size="sm" disabled={resolving} onClick={keepMine}>{resolving ? "Saving…" : "Keep mine"}</Button><Button size="sm" variant="outline" disabled={resolving} onClick={useNewer}>Use newer</Button></div>
      </AlertDescription>
    </Alert>
  );
}

function DraftControl({ help, label }: { help?: FieldHelp; label: string }) {
  if (!help) return null;
  return <>
    {help.review}
    {help.request && <Button type="button" variant="outline" className="min-h-11 max-w-full whitespace-normal"
      aria-label={`Discuss with Godspeed about ${label}`} disabled={help.busy} onClick={help.request}>Discuss with Godspeed</Button>}
    <div aria-live="polite" className="break-words text-sm">{help.status && <p role="status">{help.status}</p>}</div>
    {help.problem && <p role="alert" className="text-sm text-destructive">{help.problem}</p>}
  </>;
}

function TextPart({ part, api, ...location }: { part: Part; api: Api } & DraftLocation) {
  const inputId = useId();
  const f = useField<string>(part.value ?? "", useCallback((v, b, _previous, binding) => api.save(part.id!, v, b, binding), [api, part.id]), location, part.binding, undefined, undefined, part);
  const { help } = location;
  const overlay = help?.overlay;
  const label = fieldLabel(part);
  return (
    <div className="space-y-2" onFocus={help?.focus}>
      <Label className="break-words" htmlFor={inputId}>{label}</Label>
      <Textarea id={inputId} value={typeof overlay?.value === "string" ? overlay.value : f.value} readOnly={overlay && !overlay.editable} placeholder={part.hint} className="min-h-24 [field-sizing:content]" onChange={(e) => overlay ? overlay.edit(e.target.value) : f.change(e.target.value)} onBlur={() => { if (!overlay) void f.flush(); }} />
      <DraftControl help={help} label={label} />
      {f.warning && <p role="status" className="text-sm text-muted-foreground">{f.warning}</p>}
      {f.error && <p role="alert" className="text-sm text-destructive">{f.error}</p>}
      {f.conflict !== null && <Conflict newer={f.conflict} resolving={f.resolving} keepMine={f.keepMine} useNewer={f.useNewer} />}
    </div>
  );
}

const emptyItems: string[] = [];
type ListItem = { id: number; text: string };
let nextItemId = 0;
const listItem = (text: string): ListItem => ({ id: ++nextItemId, text });
const sameListText = (a: ListItem[], b: ListItem[]) =>
  a.length === b.length && a.every((item, index) => item.text === b[index].text);

function ListPart({ part, api, ...location }: { part: Part; api: Api } & DraftLocation) {
  const items: string[] = part.items ?? emptyItems;
  const initial = useMemo(() => items.map(listItem), [items]);
  const save = useCallback(async (draft: ListItem[], base: ListItem[] | string, previous: ListItem[], binding?: string): Promise<SaveResult<ListItem[]>> => {
    const positions = new Map(previous.map((item, index) => [item.id, index]));
    const indices = draft.map((item) => positions.get(item.id) ?? null);
    const value = draft.map((item) => item.text);
    // Fresh keys on a conflict mean there are no reliable positions for “Keep mine”.
    const result = await api.save(part.id!, value, typeof base === "string" ? base : base.map((item) => item.text), binding,
      indices.some((index) => index !== null) || previous.length === 0 ? indices : undefined);
    if (result.state === "conflict") return { ...result, current: result.current.map(listItem) };
    const kept = draft.filter((item) => item.text.trim());
    return { ...result, value: result.value.map((text: string, index: number) => ({ ...kept[index], text })) };
  }, [api, part.id]);
  const inputId = useId();
  const f = useField(initial, save, location, part.binding, part.base, sameListText, part);
  const [fresh, setFresh] = useState("");
  const { help } = location;
  const overlay = help?.overlay;
  const aiItems = Array.isArray(overlay?.value) ? overlay.value : undefined;
  const rows = aiItems?.map((text, index) => ({ id: f.value[index]?.id ?? `draft-${index}`, text })) ?? f.value;
  const label = fieldLabel(part);
  const add = () => {
    const item = fresh.trim();
    if (!item) return;
    if (aiItems) overlay?.edit([...aiItems, item]);
    else f.change([...f.value, listItem(item)]);
    setFresh("");
  };
  const canAdd = !overlay || overlay.editable;
  return (
    <div className="space-y-2" onFocus={help?.focus}>
      {canAdd || rows.length > 0
        ? <Label className="break-words" htmlFor={inputId}>{label}</Label>
        : <p className="break-words text-sm font-medium">{label}</p>}
      <ul className="space-y-2">
        {rows.map((item, i) => (
          <li key={item.id} className="flex items-start gap-2">
            <Textarea id={!canAdd && i === 0 ? inputId : undefined} rows={1} className="min-h-9 resize-none break-words py-2 [field-sizing:content]" aria-label={`${part.label || part.title || "List item"} ${i + 1}`} value={item.text} readOnly={overlay && !overlay.editable}
              onChange={(e) => {
                const text = e.target.value;
                if (aiItems) overlay?.edit(aiItems.map((x, j) => j === i ? text : x));
                else f.change(f.value.map((x, j) => j === i ? { ...x, text } : x));
              }} onBlur={() => { if (!overlay) void f.flush(); }} />
            <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label={`Remove ${item.text}`} disabled={overlay && !overlay.editable} onClick={() => {
              if (aiItems) overlay?.edit(aiItems.filter((_, j) => j !== i));
              else { f.change(f.value.filter((_, j) => j !== i)); void f.flush(); }
            }}><X className="h-4 w-4" /></Button>
          </li>
        ))}
      </ul>
      {canAdd && <div className="flex gap-2">
        <Input id={inputId} value={fresh} placeholder={part.hint || "Add one"} onChange={(e) => { f.touch(); setFresh(e.target.value); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <Button type="button" variant="outline" className="min-h-11" onClick={add}><Plus className="mr-1 h-4 w-4" />Add</Button>
      </div>}
      <DraftControl help={help} label={label} />
      {f.warning && <p role="status" className="text-sm text-muted-foreground">{f.warning}</p>}
      {f.error && <p role="alert" className="text-sm text-destructive">{f.error}</p>}
      {f.conflict !== null && <Conflict newer={f.conflict.map((item) => item.text).join("\n")} resolving={f.resolving} keepMine={f.keepMine} useNewer={f.useNewer} />}
    </div>
  );
}

function useActionSlot(command: string, { actions, draftKey }: ActionLocation) {
  const [slot] = useState<ActionSlot>(() => {
    const previous = draftKey ? actions?.get(draftKey) : undefined;
    return previous?.command === command ? previous : { command, listeners: new Set() };
  });
  const subscribe = useCallback((listener: () => void) => {
    slot.listeners.add(listener);
    return () => { slot.listeners.delete(listener); };
  }, [slot]);
  const exchange = useSyncExternalStore(subscribe, () => slot.exchange);
  const ownsSlot = useCallback(() => !actions || !draftKey || actions.get(draftKey) === slot, [actions, draftKey, slot]);
  const publish = useCallback((next: ActionSlot["exchange"]) => {
    slot.exchange = next;
    slot.listeners.forEach(listener => listener());
  }, [slot]);
  useEffect(() => {
    if (draftKey) actions?.set(draftKey, slot);
  }, [actions, draftKey, slot]);
  return { slot, exchange, ownsSlot, publish };
}

// Older declarations can return unlisted jobs without the scoped job protocol.
function useRun(api: Api, part: Part, location: ActionLocation) {
  const command = String(part.action ?? "");
  const { slot, exchange, ownsSlot, publish } = useActionSlot(command, location);
  const [running, setRunning] = useState(false);
  useEffect(() => () => {
    if (ownsSlot() && slot.exchange?.poll) publish({ ...slot.exchange, poll: undefined });
  }, [ownsSlot, publish, slot]);

  useEffect(() => {
    if (!exchange?.poll) return;
    const { input, poll: { job, deadline } } = exchange;
    let live = true;
    const timer = window.setTimeout(async () => {
      if (!ownsSlot() || slot.exchange !== exchange) return;
      try {
        if (Date.now() >= deadline) throw new Error("The add-on did not report a result in time.");
        const reply = await api.job(job);
        if (live && ownsSlot() && slot.exchange === exchange) {
          publish({ reply, input, poll: reply.state === "working" ? { job: reply.job ?? job, deadline } : undefined });
        }
      } catch (error) {
        if (live && ownsSlot() && slot.exchange === exchange) publish({ reply: failedAction(error), input });
      }
    }, Math.min(2000, Math.max(0, deadline - Date.now())));
    return () => { live = false; window.clearTimeout(timer); };
  }, [api, exchange, ownsSlot, publish, slot]);

  const run = async (input: Record<string, string>, form = input, as?: string) => {
    const request = Symbol();
    slot.pending = request;
    slot.form = form;
    const ownsRequest = () => slot.pending === request && ownsSlot();
    setRunning(true);
    if (slot.exchange?.reply.state === "ask") publish(undefined);
    try {
      const reply = await api.actLegacy(part.id!, as ?? command, input);
      if (ownsRequest()) {
        const poll = reply.state === "working" && reply.job ? { job: reply.job, deadline: Date.now() + 10 * 60_000 } : undefined;
        publish({ reply, input, poll });
      }
    } catch (error) {
      if (ownsRequest()) publish({ reply: failedAction(error), input });
    } finally {
      if (slot.pending === request) {
        slot.pending = undefined;
        setRunning(false);
      }
    }
  };
  return { answer: running ? null : exchange?.reply ?? null, running: running || Boolean(exchange?.poll), run, submitted: exchange?.input, form: slot.form };
}

function actionToast(answer: ActionReply) {
  if (answer.state === "done") toast.success(answer.message || "Done.");
  if (answer.state === "failed") toast.error(answer.message || "That did not work.");
}

function useUpload() {
  const [answer, setAnswer] = useState<ActionReply | null>(null);
  const [running, setRunning] = useState(false);
  const gone = useRef(false);
  const busy = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; };
  }, []);
  const run = async (start: () => Promise<ActionReply>) => {
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    setAnswer(null);
    try {
      const next = await start();
      if (!gone.current) {
        actionToast(next);
        setAnswer(next);
      }
    } catch (e) {
      if (!gone.current) {
        const message = e instanceof Error ? e.message : "That did not work.";
        setAnswer({ state: "failed", message });
        toast.error(message);
      }
    } finally {
      busy.current = false;
      if (!gone.current) setRunning(false);
    }
  };
  return { answer, running, run };
}

function failedAction(error: unknown): ActionReply {
  return { state: "failed", message: error instanceof Error ? error.message : "That did not work." };
}

const working: ActionReply = { state: "working", message: "Working…" };
const reconnecting: ActionReply = { state: "working", message: "Reconnecting to the add-on…" };

const lostJob: ActionReply = { state: "failed", message: "The notebook can no longer follow this job." };
const jobWaitLimit = 10 * 60_000;
const waitExpired: ActionReply = {
  state: "failed",
  message: "The add-on is still working. Use the button again to check its latest state.",
};

type JobListing = { jobs?: ListedJob[]; parts?: Part[] };

function useManagedRun(api: Api, { part, file, fileAction }: JobScope, listing: JobListing, command?: string, location: ActionLocation = {}, continuable = false) {
  const { slot, exchange, ownsSlot, publish } = useActionSlot(command ?? "", location);
  const scope = useMemo(() => ({ part, file, fileAction }), [part, file, fileAction]);
  const listedJob = listing.jobs?.find((entry) => sameJobScope(entry, scope))?.job;
  const currentListing = useRef(listing);
  useEffect(() => { currentListing.current = listing; }, [listing]);
  const settledStop = useRef<string>();
  const [start, setStart] = useState<{ previous?: string; job: string; reply: ActionReply }>();
  const [observed, setObserved] = useState<{ job: string; answer: ActionReply | null; missingFrom?: JobListing }>();
  const [timedOutJob, setTimedOutJob] = useState<string>();
  const [sending, setSending] = useState(false);
  const [changingJob, setChangingJob] = useState(false);
  const pollGeneration = useRef(0);
  const busy = useRef(false);
  const changing = useRef(false);
  const commandRef = useRef(command);
  const job = start && start.previous === listedJob ? start.job : listedJob;
  const observedAnswer = observed && observed.job === job ? observed.answer : undefined;
  const jobAnswer = observedAnswer === undefined && job ? (start?.job === job ? start.reply : working) : observedAnswer;
  const paused = job !== undefined && timedOutJob === job && job !== listedJob && jobAnswer?.state === "working";
  const active = jobAnswer?.state === "working" && !paused;
  const answerPhase = jobAnswer?.state === "ask" ? jobAnswer.phase : undefined;
  const waiting = !!answerPhase;
  const phase = observedAnswer?.phase;
  const showStop = (active || waiting) && job === listedJob && (!continuable || !!observedAnswer && observedAnswer !== reconnecting);
  const current = useRef(job);
  useEffect(() => { current.current = job; }, [job]);
  useEffect(() => {
    // The listing can catch up before the first status reply. Keep the
    // acknowledged question visible until that job has been observed.
    if (start && start.previous !== listedJob && (start.job !== listedJob || observed?.job === listedJob)) {
      setStart(undefined);
    }
  }, [start, listedJob, observed]);

  useEffect(() => {
    if (!observed?.missingFrom || observed.missingFrom === listing || listedJob === observed.job) return;
    setStart(undefined);
    if (!listedJob) publish({ reply: lostJob, input: {}, previous: null });
    setObserved((current) => current === observed ? undefined : current);
  }, [listing, listedJob, observed, publish]);

  useEffect(() => {
    if (!job || paused || changingJob) return;
    const generation = pollGeneration.current;
    let live = true;
    let timer: number | undefined;
    const deadline = window.setTimeout(() => setTimedOutJob(job), jobWaitLimit);
    const poll = async () => {
      if (settledStop.current === job) return;
      try {
        const next = await api.observe(scope, job);
        if (!live || !ownsSlot() || generation !== pollGeneration.current || settledStop.current === job) return;
        setObserved({ job, answer: next, missingFrom: next === null ? currentListing.current : undefined });
        if (next?.state !== "working" && next?.state !== "ask") {
          window.clearTimeout(deadline);
          api.refresh();
          return;
        }
      } catch {
        if (!live || !ownsSlot() || generation !== pollGeneration.current || settledStop.current === job) return;
        setObserved({ job, answer: reconnecting });
      }
      timer = window.setTimeout(poll, 2000);
    };
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    };
  }, [api, scope, job, paused, changingJob, ownsSlot]);

  const run = async (inputs: Record<string, string>, response?: string, confirmed?: boolean, as?: string) => {
    if (busy.current || changing.current || active || waiting || (job && observedAnswer === null)) return;
    if (as !== undefined) commandRef.current = as;
    if (paused) {
      setTimedOutJob(undefined);
      return;
    }
    const request = response === undefined
      ? { input: inputs, previous: job ?? null, confirmed }
      : exchange?.reply.state === "ask" ? exchange : undefined;
    if (!request) return;
    const token = Symbol();
    slot.pending = token;
    if (response === undefined) slot.form = inputs;
    const ownsRequest = () => slot.pending === token && ownsSlot();
    busy.current = true;
    setSending(true);
    if (exchange?.reply.state === "ask") publish(undefined);
    try {
      const values = response === undefined ? request.input : { ...request.input, answer: response };
      const next = await api.act(scope, values, request.previous ?? null, request.confirmed, commandRef.current);
      if (!ownsRequest()) return;
      if ((next.state === "working" || next.phase) && next.job) {
        publish(undefined);
        setStart({ previous: listedJob, job: next.job, reply: next });
      } else {
        publish({ ...request, reply: next });
        actionToast(next);
      }
    } catch (error) {
      if (!ownsRequest()) return;
      const reply = failedAction(error);
      publish({ ...request, reply });
      actionToast(reply);
    } finally {
      if (slot.pending === token) slot.pending = undefined;
      busy.current = false;
      setSending(false);
    }
  };
  const changeJob = async (response?: string) => {
    if (!job || changing.current) return;
    const operation = response === undefined
      ? showStop && (() => api.stop(scope, job, phase))
      : waiting && answerPhase && (() => api.answer(scope, job, answerPhase, response));
    if (!operation) return;
    changing.current = true;
    pollGeneration.current++;
    setChangingJob(true);
    try {
      const next = await operation();
      if (!ownsSlot() || current.current !== job) return;
      setObserved({ job, answer: next });
      if (next.state === "done" || next.state === "failed") {
        settledStop.current = job;
        api.refresh();
      }
    } catch (error) {
      if (ownsSlot() && current.current === job) toast.error(failedAction(error).message);
    } finally {
      changing.current = false;
      setChangingJob(false);
    }
  };
  const answer = jobAnswer === null ? lostJob
    : sending || changingJob ? working : !active && !waiting && exchange && exchange.previous === (job ?? null)
      ? exchange.reply : paused ? waitExpired : jobAnswer;
  return {
    answer: answer ?? null,
    running: sending || changingJob || active || waiting || (job !== undefined && observedAnswer === null),
    canStop: showStop && !changingJob,
    showStop,
    run, stop: () => changeJob(), form: slot.form,
    submit: (response: string) => waiting ? changeJob(response) : run({}, response),
  };
}

function ActionAnswer({ answer, submit }: { answer: ActionReply | null; submit: (answer: string) => void }) {
  const [text, setText] = useState("");
  if (!answer) return null;
  const progress = answer.progress == null ? undefined : Math.max(0, Math.min(100, answer.progress * 100));
  return (
    <div className="space-y-2">
      {answer.message.length > 1000 && answer.state !== "working" ? (
        <details><summary>More</summary><p className="whitespace-pre-wrap break-words">{answer.message}</p></details>
      ) : <p role="status" className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{answer.message || (answer.state === "working" ? working.message : "")}</p>}
      {answer.state === "working" && progress !== undefined && <Progress aria-label="Add-on progress" aria-valuenow={progress} value={progress} />}
      {answer.state === "ask" && (answer.choices?.length ? (
        <div className="flex flex-wrap gap-2">
          {answer.choices.map((choice) => (
            <Button key={choice.id} type="button" className="h-auto min-h-9 max-w-full whitespace-normal break-all"
              onClick={() => submit(choice.id)}>{choice.title}</Button>
          ))}
        </div>
      ) : (
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (text.trim()) { submit(text.trim()); setText(""); } }}>
          <label className="block space-y-1"><span>Your answer</span><Input value={text} onChange={(event) => setText(event.target.value)} /></label>
          <Button type="submit" disabled={!text.trim()}>Answer</Button>
        </form>
      ))}
    </div>
  );
}

function LegacyActionPart({ part, api, ...location }: { part: Part; api: Api } & ActionLocation) {
  const r = useRun(api, part, location);
  const [inputs, setInputs] = useState(() => r.form ?? {});
  return (
    <div className="space-y-2">
      <ActionFields part={part} inputs={inputs} change={setInputs} />
      <Button disabled={r.running} onClick={() => void r.run(inputs)}>{part.label || part.title}</Button>
      <ActionAnswer answer={r.answer} submit={(answer) => void r.run({ ...(r.answer?.choices?.length ? r.submitted : inputs), answer }, inputs)} />
    </div>
  );
}

type ActionInputs = { id: string; label: string }[];
function ActionFields({ part, inputs, change }: { part: Part; inputs: Record<string, string>; change: (inputs: Record<string, string>) => void }) {
  const fields: ActionInputs = part.inputs ?? [];
  return fields.map((i) => (
    <div key={i.id} className="space-y-1">
      <Label htmlFor={`part-${part.id}-${i.id}`}>{i.label}</Label>
      <Input id={`part-${part.id}-${i.id}`} value={inputs[i.id] ?? ""} onChange={(e) => change({ ...inputs, [i.id]: e.target.value })} />
    </div>
  ));
}

function ActionPart({ part, api, listing, ...location }: { part: Part; api: Api; listing: JobListing } & ActionLocation) {
  const r = useManagedRun(api, { part: part.id! }, listing, part.action, location, part.continuable === true);
  const [inputs, setInputs] = useState(() => r.form ?? {});
  return (
    <div className="space-y-2">
      <ActionFields part={part} inputs={inputs} change={setInputs} />
      <div className="flex gap-2">
        <Button disabled={r.running} onClick={() => void r.run(inputs)}>{part.label || part.title}</Button>
        {r.showStop && <Button variant="outline" disabled={!r.canStop} onClick={() => void r.stop()}>Stop</Button>}
      </div>
      <ActionAnswer answer={r.answer} submit={(answer) => void r.submit(answer)} />
    </div>
  );
}

function LegacyChoicePart({ part, api, ...location }: { part: Part; api: Api } & ActionLocation) {
  const r = useRun(api, part, location);
  return (
    <div className="space-y-2">
      {part.text && <p>{part.text}</p>}
      <RadioGroup value={part.value ?? ""} aria-label={part.title} disabled={r.running} onValueChange={(choice) => void r.run({ choice })}>
        {part.choices?.map((c: any) => (<div key={c.id} className="flex items-center gap-2"><RadioGroupItem id={`part-${part.id}-${c.id}`} value={c.id} /><Label htmlFor={`part-${part.id}-${c.id}`}>{c.title}</Label></div>))}
      </RadioGroup>
      <ActionAnswer answer={r.answer} submit={(answer) => void r.run({ ...r.submitted, answer })} />
    </div>
  );
}

function ChoicePart({ part, api, listing, ...location }: { part: Part; api: Api; listing: JobListing } & ActionLocation) {
  const r = useManagedRun(api, { part: part.id! }, listing, part.action, location, part.continuable === true);
  return (
    <div className="space-y-2">
      {part.text && <p>{part.text}</p>}
      <RadioGroup value={part.value ?? ""} aria-label={part.title} disabled={r.running} onValueChange={(choice) => void r.run({ choice })}>
        {part.choices?.map((c: any) => (<div key={c.id} className="flex items-center gap-2"><RadioGroupItem id={`part-${part.id}-${c.id}`} value={c.id} /><Label htmlFor={`part-${part.id}-${c.id}`}>{c.title}</Label></div>))}
      </RadioGroup>
      {r.showStop && <Button variant="outline" disabled={!r.canStop} onClick={() => void r.stop()}>Stop</Button>}
      <ActionAnswer answer={r.answer} submit={(answer) => void r.submit(answer)} />
    </div>
  );
}

function StepsPart({ part, addon }: { part: Part; addon: string }) {
  return (
    <ol className="space-y-1">
      {part.steps?.map((s: any, i: number) => (
        <li key={i} className="flex items-center gap-2" aria-current={s.state === "current" ? "step" : undefined}>
          {s.state === "done" ? <Check className="h-4 w-4 text-primary" /> : <Circle className={`h-4 w-4 ${s.state === "current" ? "text-primary" : "text-muted-foreground"}`} />}
          {s.page && s.part
            ? <Link className={`underline underline-offset-2 ${s.state === "todo" ? "text-muted-foreground" : ""}`}
                to={`${addonPagePath(addon, s.page)}#addon-part-${s.part}`}>{s.title}</Link>
            : <span className={s.state === "todo" ? "text-muted-foreground" : ""}>{s.title}</span>}
          {s.state === "current" && <Badge variant="secondary">Now</Badge>}
        </li>
      ))}
    </ol>
  );
}

type StepRun = { answer: ActionReply | null; running: boolean; showStop?: boolean; canStop?: boolean; stop?: () => void; submit: (answer: string) => void };

// Steps that carry an action are a rail of buttons; the part keeps its plain list when none does.
function StepRail({ part, run, pick }: { part: Part; run: StepRun; pick: (action: string) => void }) {
  const [last, setLast] = useState<string>();
  const steps: any[] = part.steps ?? [];
  const columns = ["", "sm:grid-cols-1", "sm:grid-cols-2", "sm:grid-cols-3", "sm:grid-cols-4"][Math.min(4, Math.max(1, steps.length))];
  return (
    <div className="space-y-2">
      <ol className={`grid grid-cols-2 gap-2 ${columns}`} aria-label={part.title || "Steps"}>
        {steps.map((s, i) => {
          const current = s.state === "current";
          const busy = run.running && s.action !== undefined && s.action === last;
          const body = (
            <>
              <span className="flex w-full items-center gap-2">
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${s.state === "done" ? "border-primary bg-primary text-primary-foreground" : current ? "border-primary text-primary" : "text-muted-foreground"}`}>
                  {busy ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : s.state === "done" ? <Check aria-hidden className="h-3.5 w-3.5" /> : i + 1}
                </span>
                <span className="font-medium">{s.title}</span>
              </span>
              {s.sub && <span className="text-xs font-normal text-muted-foreground">{s.sub}</span>}
            </>
          );
          const shape = "h-auto min-h-[44px] w-full flex-col items-start justify-start gap-1 whitespace-normal py-2 text-left";
          return (
            <li key={i}>
              {current
                ? <Button type="button" variant="outline" aria-current="step" aria-disabled="true" tabIndex={-1}
                    className={`${shape} pointer-events-none border-primary bg-primary/10`}>{body}</Button>
                : s.action
                  ? <Button type="button" variant="outline" className={shape} disabled={run.running}
                      aria-busy={busy || undefined} onClick={() => { setLast(s.action); pick(s.action); }}>{body}</Button>
                  : <Button type="button" variant="outline" className={shape} disabled>{body}</Button>}
            </li>
          );
        })}
      </ol>
      {run.showStop && <Button variant="outline" disabled={!run.canStop} onClick={() => run.stop?.()}>Stop</Button>}
      <ActionAnswer answer={run.answer} submit={run.submit} />
    </div>
  );
}

function LegacyStepRail({ part, api, ...location }: { part: Part; api: Api } & ActionLocation) {
  const r = useRun(api, part, location);
  const last = useRef<string>();
  return <StepRail part={part} run={{ answer: r.answer, running: r.running, submit: (answer) => void r.run({ ...(r.submitted ?? {}), answer }, {}, last.current) }}
    pick={(action) => { last.current = action; void r.run({}, {}, action); }} />;
}

function ManagedStepRail({ part, api, listing, ...location }: { part: Part; api: Api; listing: JobListing } & ActionLocation) {
  const r = useManagedRun(api, { part: part.id! }, listing, undefined, location);
  return <StepRail part={part} run={{ ...r, stop: () => void r.stop() }} pick={(action) => void r.run({}, undefined, undefined, action)} />;
}

function PeoplePart({ part, addon, page }: { part: Part; addon: string; page?: string }) {
  const { search, hash } = useLocation();
  const people = part.people ?? [];
  return people.length ? (
    <ul className="space-y-2">
      {people.map(person => {
        const name = personLabel(person);
        const tab = person.open_tab;
        const app = person.app === "other" ? undefined : person.app;
        const link = (
          <Link className="underline" to={`/dashboard/people/${encodeURIComponent(person.id)}${tab ? `?tab=${tab}` : ""}`}
            state={page ? { fromAddon: { addon, page, search, hash } } : undefined}>
            {name}
          </Link>
        );
        return (
          <li key={person.id} className="flex flex-wrap items-center gap-2">
            {person.note || app ? (
              <div className="min-w-0 max-w-full">
                <div className="flex flex-wrap items-center gap-2">
                  {link}
                  {app && <Badge variant="secondary" className="min-w-0 break-all">{app}</Badge>}
                </div>
                {person.note && <p className="truncate text-sm text-muted-foreground" title={person.note}>{person.note}</p>}
              </div>
            ) : link}
            {page && person.discussions?.map(({ id, title }) => <Button key={id} type="button" variant="outline"
              className="h-auto min-h-10 max-w-full whitespace-normal break-all text-left"
              aria-label={`${title} for ${name}`}
              onClick={() => openAddonChat(addon, page, { label: `${name} · ${title}`, discussion: { person: person.id, id } })}
            >{title}</Button>)}
          </li>
        );
      })}
    </ul>
  ) : <p className="text-sm text-muted-foreground">Nobody here yet.</p>;
}

type FileItem = {
  id: string; title: string; state: string; preview?: string; download: string;
  actions: PublicFileAction[];
};
type Upload = { kind: string; title: string; url: string };

function UploadFile({ upload, api }: { upload: Upload; api: Api }) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const r = useUpload();
  const tooLarge = file !== undefined && file.size > MEDIA_UPLOAD_MAX_BYTES;
  const submit = async () => {
    if (!file || tooLarge) return;
    await r.run(async () => {
      const result = await api.upload(upload.url, file);
      if (result.state === "done") {
        if (input.current) input.current.value = "";
        setFile(undefined);
      }
      return result;
    });
  };
  return (
    <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <Label htmlFor={inputId}>{upload.title}</Label>
      <Input id={inputId} ref={input} type="file" disabled={r.running} onChange={(event) => setFile(event.target.files?.[0])} />
      <Button type="submit" size="sm" disabled={!file || tooLarge || r.running}>{r.running ? "Uploading…" : "Upload"}</Button>
      {tooLarge && <p role="alert">This file is too large. Max is {MEDIA_UPLOAD_MAX_MB} MB.</p>}
      {r.answer?.message && <p role="status">{r.answer.message}</p>}
    </form>
  );
}

function FileAction({ file, partId, action, api, listing }: {
  file: FileItem; partId: string; action: FileItem["actions"][number]; api: Api; listing: JobListing;
}) {
  const r = useManagedRun(api, { part: partId, file: file.id, fileAction: action.id }, listing, undefined, {}, action.continuable);
  const label = `${action.title} ${file.title}`;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button size={action.icon === "remove" ? "icon" : "sm"} variant="outline" disabled={r.running} aria-label={label}
          title={action.icon === "remove" ? action.title : undefined} onClick={() => {
          if (action.confirm && !window.confirm(`${label}?`)) return;
          void r.run({}, undefined, action.confirm);
        }}>{action.icon === "remove" ? <Trash2 aria-hidden className="h-4 w-4" /> : action.title}</Button>
        {r.showStop && <Button size="sm" variant="outline" disabled={!r.canStop} onClick={() => void r.stop()}>Stop</Button>}
      </div>
      <ActionAnswer answer={r.answer} submit={(answer) => void r.submit(answer)} />
    </div>
  );
}

function FileCard({ file, partId, api, listing }: { file: FileItem; partId: string; api: Api; listing: JobListing }) {
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">{file.title}</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {file.preview && <img loading="lazy" className="aspect-square w-full rounded object-contain" src={file.preview} alt={file.title} />}
        {file.state && <p className="text-sm text-muted-foreground">{file.state}</p>}
        <div className="flex flex-wrap items-start gap-2">
          {file.actions.map((action) => <FileAction key={action.id} file={file} partId={partId} action={action} api={api}
            listing={listing} />)}
          <Button asChild size="icon" variant="outline"><a href={file.download} aria-label={`Download ${file.title}`} title="Download"><Download aria-hidden className="h-4 w-4" /></a></Button>
        </div>
      </CardContent>
    </Card>
  );
}

function FilesPart({ part, api, listing }: { part: Part; api: Api; listing: JobListing }) {
  const files: FileItem[] = part.files;
  const uploads: Upload[] = part.uploads;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {files.map((file) => <FileCard key={file.id} file={file} partId={part.id!} api={api} listing={listing} />)}
      </div>
      {uploads.map((upload) => <UploadFile key={upload.kind} upload={upload} api={api} />)}
      {part.downloadAll && <Button asChild variant="outline"><a href={part.downloadAll.url}><Download aria-hidden className="mr-2 h-4 w-4" />{part.downloadAll.title}</a></Button>}
    </div>
  );
}

function Body({ part, api, listing, addon, page, ...location }: { part: Part; api: Api; listing: JobListing; addon: string; page?: string } & DraftLocation) {
  // Files and declared job slots use scoped polling. Keep the legacy action protocol for earlier declarations.
  const managed = listing.jobs !== undefined || listing.parts?.some(item => item.kind === "files");
  switch (part.kind) {
    case "text": return <TextPart part={part} api={api} {...location} />;
    case "list": return <ListPart part={part} api={api} {...location} />;
    case "action": return managed || part.continuable ? <ActionPart key={part.action} part={part} api={api} listing={listing} {...location} />
      : <LegacyActionPart key={part.action} part={part} api={api} {...location} />;
    case "files": return <FilesPart part={part} api={api} listing={listing} />;
    case "app-board": return <AddonAppBoard part={part} api={api} />;
    case "choice": return managed || part.continuable ? <ChoicePart key={part.action} part={part} api={api} listing={listing} {...location} />
      : <LegacyChoicePart key={part.action} part={part} api={api} {...location} />;
    case "steps":
      if (!part.steps?.some((step: any) => step.action)) return <StepsPart part={part} addon={addon} />;
      return managed ? <ManagedStepRail key={part.id} part={part} api={api} listing={listing} {...location} />
        : <LegacyStepRail key={part.id} part={part} api={api} {...location} />;
    case "people": return <PeoplePart part={part} addon={addon} page={page} />;
    case "note": return part.noteId ? <Link className="underline" to={`/dashboard/notes/${part.noteId}`}>{part.title || "Open the note"}</Link> : <p className="text-sm text-muted-foreground">That note is not there yet.</p>;
    default: return <p className="text-sm text-muted-foreground">This part is not available in this version of the notebook.</p>;
  }
}

export function AddonPart({ part, api, hidden, listing, addon, page, ...location }: { part: Part; api: Api; hidden?: boolean; listing: JobListing; addon: string; page?: string } & DraftLocation) {
  if (part.kind === "app-board") return <section id={part.id ? `addon-part-${part.id}` : undefined} hidden={hidden} className="scroll-mt-12">
    <Body part={part} api={api} listing={listing} addon={addon} page={page} {...location} />
  </section>;
  const titled = !["text", "list", "unknown"].includes(part.kind) && part.title && part.kind !== "action";
  return (
    <Card id={part.id ? `addon-part-${part.id}` : undefined} hidden={hidden} className="break-words scroll-mt-12">
      {titled && <CardHeader><CardTitle className="font-display text-lg">{part.title}</CardTitle></CardHeader>}
      <CardContent className={titled ? "" : "pt-6"}><Body part={part} api={api} listing={listing} addon={addon} page={page} {...location} />
        {part.aiHookInvalid && <p className="text-sm text-muted-foreground">Godspeed’s draft is unavailable because the add-on declared an invalid AI action.</p>}
      </CardContent>
    </Card>
  );
}
