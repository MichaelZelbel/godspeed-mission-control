import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { Check, Circle, Plus, X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import type { ActionSlot, DraftEntry, FieldDraft, PageDrafts } from "./AddonDrafts";
import type { AddonFieldValue } from "@/lib/addon-chat";
import { NOTE_AUTOSAVE_MS } from "@/lib/autosave";

// The parts of an add-on's page (core/addon-notebook.mjs). Every string the add-on sent is shown as
// text; nothing it sends is rendered as markup, and a kind this screen does not know is one plain line.
export type Part = { kind: string; id?: string; title?: string; binding?: string; [key: string]: any };
export type SaveResult<T> = { state: "saved"; value: T; base?: string; warning?: string } | { state: "conflict"; current: T; base?: string };
export type ActionReply = { state: string; message: string; job?: string; progress?: number };
export type Api = {
  save: (part: string, value: any, base: any, binding: string | undefined, indices?: (number | null)[]) => Promise<SaveResult<any>>;
  act: (part: string, command: string, input: Record<string, string>) => Promise<ActionReply>;
  job: (job: string) => Promise<ActionReply>;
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
  overlay?: { value: AddonFieldValue; editable: boolean; edit: (value: AddonFieldValue) => void };
};
type ActionLocation = { actions?: Map<string, ActionSlot>; draftKey?: string };
type DraftLocation = ActionLocation & { drafts?: PageDrafts; draftKey?: string; help?: FieldHelp };

function useField<T>(initial: T, save: (value: T, base: T | string, previous: T, binding?: string) => Promise<SaveResult<T>>, location: DraftLocation, binding?: string, section?: string, sameValue = same) {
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
  if (help?.overlay) return <p className="text-sm font-medium">Godspeed’s draft</p>;
  return help?.request && <Button type="button" variant="outline" size="sm" aria-label={`Draft ${label}`} disabled={help.busy} onClick={help.request}>Draft</Button>;
}

function TextPart({ part, api, ...location }: { part: Part; api: Api } & DraftLocation) {
  const inputId = useId();
  const f = useField<string>(part.value ?? "", useCallback((v, b, _previous, binding) => api.save(part.id!, v, b, binding), [api, part.id]), location, part.binding);
  const { help } = location;
  const overlay = help?.overlay;
  const label = part.label || part.title || "Text";
  return (
    <div className="space-y-2" onFocus={help?.focus}>
      <Label className="break-words" htmlFor={inputId}>{label}</Label>
      <DraftControl help={help} label={label} />
      <Textarea id={inputId} value={typeof overlay?.value === "string" ? overlay.value : f.value} readOnly={overlay && !overlay.editable} aria-describedby={part.guide ? `${inputId}-guide` : undefined} placeholder={part.hint} className="min-h-24 [field-sizing:content]" onChange={(e) => overlay ? overlay.edit(e.target.value) : f.change(e.target.value)} onBlur={() => { if (!overlay) void f.flush(); }} />
      {part.guide && <p id={`${inputId}-guide`} className="break-words text-sm text-muted-foreground">{part.guide}</p>}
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
  const f = useField(initial, save, location, part.binding, part.base, sameListText);
  const [fresh, setFresh] = useState("");
  const { help } = location;
  const overlay = help?.overlay;
  const aiItems = Array.isArray(overlay?.value) ? overlay.value : undefined;
  const rows = aiItems?.map((text, index) => ({ id: `draft-${index}`, text })) ?? f.value;
  const label = part.label || part.title || "List";
  const add = () => {
    const item = fresh.trim();
    if (!item) return;
    if (aiItems) overlay?.edit([...aiItems, item]);
    else f.change([...f.value, listItem(item)]);
    setFresh("");
  };
  return (
    <div className="space-y-2" onFocus={help?.focus}>
      <Label className="break-words" htmlFor={inputId}>{label}</Label>
      <DraftControl help={help} label={label} />
      <ul className="space-y-2">
        {rows.map((item, i) => (
          <li key={item.id} className="flex items-center gap-2">
            <Input aria-label={`${part.label || part.title || "List item"} ${i + 1}`} value={item.text} readOnly={overlay && !overlay.editable}
              onChange={(e) => {
                const text = e.target.value;
                if (aiItems) overlay?.edit(aiItems.map((x, j) => j === i ? text : x));
                else f.change(f.value.map((x, j) => j === i ? { ...x, text } : x));
              }} onBlur={() => { if (!overlay) void f.flush(); }} />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${item.text}`} disabled={overlay && !overlay.editable} onClick={() => {
              if (aiItems) overlay?.edit(aiItems.filter((_, j) => j !== i));
              else { f.change(f.value.filter((_, j) => j !== i)); void f.flush(); }
            }}><X className="h-4 w-4" /></Button>
          </li>
        ))}
      </ul>
      {(!overlay || overlay.editable) && <div className="flex gap-2">
        <Input id={inputId} value={fresh} aria-describedby={part.guide ? `${inputId}-guide` : undefined} placeholder={part.hint || "Add one"} onChange={(e) => { f.touch(); setFresh(e.target.value); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <Button type="button" variant="outline" onClick={add}><Plus className="mr-1 h-4 w-4" />Add</Button>
      </div>}
      {part.guide && <p id={`${inputId}-guide`} className="break-words text-sm text-muted-foreground">{part.guide}</p>}
      {f.warning && <p role="status" className="text-sm text-muted-foreground">{f.warning}</p>}
      {f.error && <p role="alert" className="text-sm text-destructive">{f.error}</p>}
      {f.conflict !== null && <Conflict newer={f.conflict.map((item) => item.text).join("\n")} resolving={f.resolving} keepMine={f.keepMine} useNewer={f.useNewer} />}
    </div>
  );
}

// An action runs at the add-on and answers done, ask or failed; while it answers "working" the job is asked again.
function useRun(api: Api, part: Part, { actions, draftKey }: ActionLocation) {
  const command = String(part.action ?? "");
  const [slot] = useState<ActionSlot>(() => {
    const previous = draftKey ? actions?.get(draftKey) : undefined;
    return previous?.command === command ? previous : { command, listeners: new Set() };
  });
  const subscribe = useCallback((listener: () => void) => {
    slot.listeners.add(listener);
    return () => { slot.listeners.delete(listener); };
  }, [slot]);
  const exchange = useSyncExternalStore(subscribe, () => slot.exchange);
  const [running, setRunning] = useState(false);
  const ownsSlot = useCallback(() => !actions || !draftKey || actions.get(draftKey) === slot, [actions, draftKey, slot]);
  const publish = useCallback((next: ActionSlot["exchange"]) => {
    slot.exchange = next;
    slot.listeners.forEach(listener => listener());
  }, [slot]);
  useEffect(() => {
    if (draftKey) actions?.set(draftKey, slot);
    return () => {
      if (ownsSlot() && slot.exchange?.poll) publish({ ...slot.exchange, poll: undefined });
    };
  }, [actions, draftKey, ownsSlot, publish, slot]);

  useEffect(() => {
    if (!exchange?.poll) return;
    const { input, poll: { job, deadline } } = exchange;
    let live = true;
    const timer = window.setTimeout(async () => {
      if (!ownsSlot() || slot.exchange !== exchange) return;
      try {
        if (Date.now() >= deadline) throw new Error("The add-on is still working. Open this page again to see its latest state.");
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

  const run = async (input: Record<string, string>, form = input) => {
    const request = Symbol();
    slot.pending = request;
    slot.form = form;
    const ownsRequest = () => slot.pending === request && ownsSlot();
    setRunning(true);
    if (slot.exchange?.reply.state === "ask") publish(undefined);
    try {
      const reply = await api.act(part.id!, command, input);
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

function failedAction(error: unknown): ActionReply {
  return { state: "failed", message: error instanceof Error ? error.message : "That did not work." };
}

function ActionAnswer({ answer, submit }: { answer: ActionReply | null; submit: (answer: string) => void }) {
  const [text, setText] = useState("");
  if (!answer) return null;
  return (
    <div className="space-y-2">
      {answer.message.length > 1000 ? (
        <details><summary>More</summary><p className="whitespace-pre-wrap break-words">{answer.message}</p></details>
      ) : <p role="status" className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{answer.message}</p>}
      {answer.state === "working" && answer.progress != null && <progress aria-label="Add-on progress" max={1} value={answer.progress} />}
      {answer.state === "ask" && (
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (text.trim()) { submit(text.trim()); setText(""); } }}>
          <label className="block space-y-1"><span>Your answer</span><Input value={text} onChange={(event) => setText(event.target.value)} /></label>
          <Button type="submit" disabled={!text.trim()}>Answer</Button>
        </form>
      )}
    </div>
  );
}

function ActionPart({ part, api, ...location }: { part: Part; api: Api } & ActionLocation) {
  const r = useRun(api, part, location);
  const [inputs, setInputs] = useState(() => r.form ?? {});
  return (
    <div className="space-y-2">
      {part.inputs?.map((i: any) => (
        <div key={i.id} className="space-y-1"><Label htmlFor={`part-${part.id}-${i.id}`}>{i.label}</Label><Input id={`part-${part.id}-${i.id}`} value={inputs[i.id] ?? ""} onChange={(e) => setInputs({ ...inputs, [i.id]: e.target.value })} /></div>
      ))}
      <Button disabled={r.running} onClick={() => void r.run(inputs)}>{part.label || part.title}</Button>
      <ActionAnswer answer={r.answer} submit={(answer) => void r.run({ ...inputs, answer }, inputs)} />
    </div>
  );
}

function ChoicePart({ part, api, ...location }: { part: Part; api: Api } & ActionLocation) {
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

function StepsPart({ part }: { part: Part }) {
  return (
    <ol className="space-y-1">
      {part.steps?.map((s: any, i: number) => (
        <li key={i} className="flex items-center gap-2" aria-current={s.state === "current" ? "step" : undefined}>
          {s.state === "done" ? <Check className="h-4 w-4 text-primary" /> : <Circle className={`h-4 w-4 ${s.state === "current" ? "text-primary" : "text-muted-foreground"}`} />}
          <span className={s.state === "todo" ? "text-muted-foreground" : ""}>{s.title}</span>
          {s.state === "current" && <Badge variant="secondary">Now</Badge>}
        </li>
      ))}
    </ol>
  );
}

function PeoplePart({ part }: { part: Part }) {
  return part.people?.length
    ? <ul className="space-y-1">{part.people.map((p: any) => <li key={p.id}><Link className="underline" to={`/dashboard/people/${p.id}`}>{p.name}</Link></li>)}</ul>
    : <p className="text-sm text-muted-foreground">Nobody here yet.</p>;
}

function Body({ part, api, ...location }: { part: Part; api: Api } & DraftLocation) {
  switch (part.kind) {
    case "text": return <TextPart part={part} api={api} {...location} />;
    case "list": return <ListPart part={part} api={api} {...location} />;
    case "action": return <ActionPart key={part.action} part={part} api={api} {...location} />;
    case "choice": return <ChoicePart key={part.action} part={part} api={api} {...location} />;
    case "steps": return <StepsPart part={part} />;
    case "people": return <PeoplePart part={part} />;
    case "note": return part.noteId ? <Link className="underline" to={`/dashboard/notes/${part.noteId}`}>{part.title || "Open the note"}</Link> : <p className="text-sm text-muted-foreground">That note is not there yet.</p>;
    default: return <p className="text-sm text-muted-foreground">This part is not available in this version of the notebook.</p>;
  }
}

export function AddonPart({ part, api, hidden, ...location }: { part: Part; api: Api; hidden?: boolean } & DraftLocation) {
  const titled = !["text", "list", "unknown"].includes(part.kind) && part.title && part.kind !== "action";
  return (
    <Card hidden={hidden} className="break-words">
      {titled && <CardHeader><CardTitle className="font-display text-lg">{part.title}</CardTitle></CardHeader>}
      <CardContent className={titled ? "" : "pt-6"}><Body part={part} api={api} {...location} />
        {part.aiHookInvalid && <p className="text-sm text-muted-foreground">Godspeed’s draft is unavailable because the add-on declared an invalid AI action.</p>}
      </CardContent>
    </Card>
  );
}
