import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { Check, Circle, Plus, X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import type { DraftEntry, FieldDraft, PageDrafts } from "./AddonDrafts";
import { MEDIA_UPLOAD_MAX_BYTES, MEDIA_UPLOAD_MAX_MB } from "../../../../shared/media-limits.mjs";
import { NOTE_AUTOSAVE_MS } from "@/lib/autosave";

// The parts of an add-on's page (core/addon-notebook.mjs). Every string the add-on sent is shown as
// text; nothing it sends is rendered as markup, and a kind this screen does not know is one plain line.
export type Part = { kind: string; id?: string; title?: string; binding?: string; [key: string]: any };
export type SaveResult<T> = { state: "saved"; value: T; base?: string; warning?: string } | { state: "conflict"; current: T; base?: string };
export type JobScope = { part: string; file?: string; fileAction?: string };
export type ListedJob = JobScope & { job: string };
export type ActionReply = { state: string; message: string; job?: string; progress?: number };
export type Api = {
  save: (part: string, value: any, base: any, binding: string | undefined, indices?: (number | null)[]) => Promise<SaveResult<any>>;
  act: (scope: JobScope, input: Record<string, string>, previous: string | null, confirmed?: boolean) => Promise<ActionReply>;
  observe: (scope: JobScope, job: string) => Promise<ActionReply | null>;
  stop: (scope: JobScope, job: string) => Promise<ActionReply>;
  upload: (url: string, file: File) => Promise<ActionReply>;
  refresh: () => void;
};

// Typing is saved after a pause, one write at a time. A section that changed since this page loaded
// it is not overwritten: the newer text is shown beside what the person typed, and they choose.
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type DraftLocation = { drafts?: PageDrafts; draftKey?: string };

function useField<T>(initial: T, save: (value: T, base: T | string, previous: T, binding?: string) => Promise<SaveResult<T>>, location: DraftLocation, binding?: string, section?: string, sameValue = same) {
  const { drafts, draftKey } = location;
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
      const result = await save(sent, baseline.section ?? baseline.value, baseline.value, baseline.binding);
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
      if (keepingDraft) publish({ resolving: false });
      if (draftKey && drafts?.get(draftKey) === entry && !entry.snapshot.conflict &&
          same(entry.snapshot.value, entry.snapshot.base.value)) drafts.delete(draftKey);
      if (entry.again) { entry.again = false; void flush(); }
    }
  }, [save, entry, publish, drafts, draftKey]);
  const change = (next: T) => {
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
    change, flush, keepMine: () => resolve(true), useNewer: () => resolve(false),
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

function TextPart({ part, api, ...location }: { part: Part; api: Api } & DraftLocation) {
  const inputId = useId();
  const f = useField<string>(part.value ?? "", useCallback((v, b, _previous, binding) => api.save(part.id!, v, b, binding), [api, part.id]), location, part.binding);
  return (
    <div className="space-y-2">
      <Label className="break-words" htmlFor={inputId}>{part.label || part.title || "Text"}</Label>
      <Textarea id={inputId} value={f.value} aria-describedby={part.guide ? `${inputId}-guide` : undefined} placeholder={part.hint} className="min-h-24 [field-sizing:content]" onChange={(e) => f.change(e.target.value)} onBlur={() => void f.flush()} />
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
  const add = () => { const item = fresh.trim(); if (!item) return; f.change([...f.value, listItem(item)]); setFresh(""); };
  return (
    <div className="space-y-2">
      <Label className="break-words" htmlFor={inputId}>{part.label || part.title || "List"}</Label>
      <ul className="space-y-2">
        {f.value.map((item, i) => (
          <li key={item.id} className="flex items-center gap-2">
            <Input aria-label={`${part.label || part.title || "List item"} ${i + 1}`} value={item.text} onChange={(e) => f.change(f.value.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} onBlur={() => void f.flush()} />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${item.text}`} onClick={() => { f.change(f.value.filter((_, j) => j !== i)); void f.flush(); }}><X className="h-4 w-4" /></Button>
          </li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Input id={inputId} value={fresh} aria-describedby={part.guide ? `${inputId}-guide` : undefined} placeholder={part.hint || "Add one"} onChange={(e) => setFresh(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        <Button type="button" variant="outline" onClick={add}><Plus className="mr-1 h-4 w-4" />Add</Button>
      </div>
      {part.guide && <p id={`${inputId}-guide`} className="break-words text-sm text-muted-foreground">{part.guide}</p>}
      {f.warning && <p role="status" className="text-sm text-muted-foreground">{f.warning}</p>}
      {f.error && <p role="alert" className="text-sm text-destructive">{f.error}</p>}
      {f.conflict !== null && <Conflict newer={f.conflict.map((item) => item.text).join("\n")} resolving={f.resolving} keepMine={f.keepMine} useNewer={f.useNewer} />}
    </div>
  );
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

const working: ActionReply = { state: "working", message: "Working…" };
const reconnecting: ActionReply = { state: "working", message: "Reconnecting to the add-on…" };

// `listed` is false for an add-on whose page lists no jobs: its job is followed while the page is
// open, but only a listed job can be stopped.
function useManagedRun(api: Api, { part, file, fileAction }: JobScope, listedJob?: string, listed = true) {
  const scope = useMemo(() => ({ part, file, fileAction }), [part, file, fileAction]);
  const settledStop = useRef<string>();
  const [start, setStart] = useState<{ previous?: string; job: string; reply: ActionReply }>();
  const [observed, setObserved] = useState<{ job: string; answer: ActionReply | null }>();
  const [immediate, setImmediate] = useState<{ job?: string; answer: ActionReply }>();
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState<string>();
  const busy = useRef(false);
  const stopBusy = useRef(false);
  const question = useRef<{ previous: string | null; inputs: Record<string, string>; confirmed?: boolean }>();
  const job = start && start.previous === listedJob ? start.job : listedJob;
  const observedAnswer = observed && observed.job === job ? observed.answer : undefined;
  const jobAnswer = observedAnswer === undefined && job ? (start?.job === job ? start.reply : working) : observedAnswer;
  const active = jobAnswer?.state === "working";
  const current = useRef(job);
  useEffect(() => { current.current = job; }, [job]);
  useEffect(() => {
    if (start && start.previous !== listedJob) setStart(undefined);
  }, [start, listedJob]);

  useEffect(() => {
    if (!job) return;
    let live = true;
    let timer: number | undefined;
    const poll = async () => {
      if (settledStop.current === job) return;
      try {
        const next = await api.observe(scope, job);
        if (!live || settledStop.current === job) return;
        setObserved({ job, answer: next });
        if (next?.state !== "working") {
          api.refresh();
          return;
        }
      } catch {
        if (!live || settledStop.current === job) return;
        setObserved({ job, answer: reconnecting });
      }
      timer = window.setTimeout(poll, 2000);
    };
    void poll();
    return () => { live = false; window.clearTimeout(timer); };
  }, [api, scope, job]);

  const run = async (inputs: Record<string, string>, response?: string, confirmed?: boolean) => {
    if (busy.current || active || (job && observedAnswer === null)) return;
    const request = response === undefined ? { inputs, previous: job ?? null, confirmed } : question.current;
    if (!request) return;
    busy.current = true;
    setSending(true);
    setImmediate(undefined);
    try {
      const next = await api.act(scope, response === undefined ? request.inputs : { ...request.inputs, answer: response }, request.previous, request.confirmed);
      question.current = next.state === "ask" ? request : undefined;
      if (next.state === "working" && next.job) setStart({ previous: listedJob, job: next.job, reply: next });
      else {
        setImmediate({ job, answer: next });
        actionToast(next);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "That did not work.";
      setImmediate({ job, answer: { state: "failed", message } });
      toast.error(message);
    } finally {
      busy.current = false;
      setSending(false);
    }
  };
  const stop = async () => {
    if (!job || stopBusy.current) return;
    stopBusy.current = true;
    setStopping(job);
    try {
      const next = await api.stop(scope, job);
      if (current.current === job && next.state !== "working") {
        settledStop.current = job;
        setObserved({ job, answer: next });
        api.refresh();
      }
    }
    catch {
      if (current.current === job) toast.error("The stop could not be confirmed. The notebook is still checking this job.");
    } finally {
      stopBusy.current = false;
      setStopping(undefined);
    }
  };
  return {
    answer: (!active && immediate && immediate.job === job ? immediate.answer : jobAnswer) ?? null,
    running: sending || active || (job !== undefined && observedAnswer === null),
    canStop: listed && active && stopping === undefined,
    showStop: listed && active,
    active, run, stop,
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
      {answer.state === "ask" && (
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); if (text.trim()) { submit(text.trim()); setText(""); } }}>
          <label className="block space-y-1"><span>Your answer</span><Input value={text} onChange={(event) => setText(event.target.value)} /></label>
          <Button type="submit" disabled={!text.trim()}>Answer</Button>
        </form>
      )}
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

function ActionPart({ part, api, listedJob, listed }: { part: Part; api: Api; listedJob?: string; listed: boolean }) {
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const r = useManagedRun(api, { part: part.id! }, listedJob, listed);
  return (
    <div className="space-y-2">
      <ActionFields part={part} inputs={inputs} change={setInputs} />
      <div className="flex gap-2">
        <Button disabled={r.running} onClick={() => void r.run(inputs)}>{part.label || part.title}</Button>
        {r.showStop && <Button variant="outline" disabled={!r.canStop} onClick={() => void r.stop()}>Stop</Button>}
      </div>
      <ActionAnswer answer={r.answer} submit={(answer) => void r.run(inputs, answer)} />
    </div>
  );
}

function ChoicePart({ part, api, listedJob, listed }: { part: Part; api: Api; listedJob?: string; listed: boolean }) {
  const r = useManagedRun(api, { part: part.id! }, listedJob, listed);
  return (
    <div className="space-y-2">
      {part.text && <p>{part.text}</p>}
      <RadioGroup value={part.value ?? ""} aria-label={part.title} disabled={r.running} onValueChange={(choice) => void r.run({ choice })}>
        {part.choices?.map((c: any) => (<div key={c.id} className="flex items-center gap-2"><RadioGroupItem id={`part-${part.id}-${c.id}`} value={c.id} /><Label htmlFor={`part-${part.id}-${c.id}`}>{c.title}</Label></div>))}
      </RadioGroup>
      {r.showStop && <Button variant="outline" disabled={!r.canStop} onClick={() => void r.stop()}>Stop</Button>}
      <ActionAnswer answer={r.answer} submit={(answer) => void r.run({}, answer)} />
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

type FileItem = {
  id: string; title: string; state: string; preview?: string; download: string;
  actions: { id: string; title: string; confirm: boolean }[];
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

function FileAction({ file, partId, action, api, listedJob, listed }: {
  file: FileItem; partId: string; action: FileItem["actions"][number]; api: Api; listedJob?: string; listed: boolean;
}) {
  const r = useManagedRun(api, { part: partId, file: file.id, fileAction: action.id }, listedJob, listed);
  const label = `${action.title} ${file.title}`;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={r.running} aria-label={label} onClick={() => {
          if (action.confirm && !window.confirm(`${label}?`)) return;
          void r.run({}, undefined, action.confirm);
        }}>{action.title}</Button>
        {r.showStop && <Button size="sm" variant="outline" disabled={!r.canStop} onClick={() => void r.stop()}>Stop</Button>}
      </div>
      <ActionAnswer answer={r.answer} submit={(answer) => void r.run({}, answer)} />
    </div>
  );
}

function FileCard({ file, partId, api, jobs }: { file: FileItem; partId: string; api: Api; jobs?: ListedJob[] }) {
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">{file.title}</CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {file.preview && <img loading="lazy" className="aspect-square w-full rounded object-contain" src={file.preview} alt={file.title} />}
        {file.state && <p className="text-sm text-muted-foreground">{file.state}</p>}
        <div className="flex flex-wrap items-start gap-2">
          {file.actions.map((action) => <FileAction key={action.id} file={file} partId={partId} action={action} api={api}
            listedJob={jobs?.find((entry) => entry.file === file.id && entry.fileAction === action.id)?.job} listed={jobs !== undefined} />)}
          <Button asChild size="sm" variant="outline"><a href={file.download} aria-label={`Download ${file.title}`}>Download</a></Button>
        </div>
      </CardContent>
    </Card>
  );
}

function FilesPart({ part, api, jobs }: { part: Part; api: Api; jobs?: ListedJob[] }) {
  const files: FileItem[] = part.files;
  const uploads: Upload[] = part.uploads;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {files.map((file) => <FileCard key={file.id} file={file} partId={part.id!} api={api} jobs={jobs} />)}
      </div>
      {uploads.map((upload) => <UploadFile key={upload.kind} upload={upload} api={api} />)}
      {part.downloadAll && <Button asChild variant="outline"><a href={part.downloadAll.url}>Download all <span className="sr-only">{part.downloadAll.title}</span></a></Button>}
    </div>
  );
}

function Body({ part, api, jobs, ...location }: { part: Part; api: Api; jobs?: ListedJob[] } & DraftLocation) {
  const listedJob = jobs?.find((entry) => entry.file === undefined)?.job, listed = jobs !== undefined;
  switch (part.kind) {
    case "text": return <TextPart part={part} api={api} {...location} />;
    case "list": return <ListPart part={part} api={api} {...location} />;
    case "action": return <ActionPart part={part} api={api} listedJob={listedJob} listed={listed} />;
    case "files": return <FilesPart part={part} api={api} jobs={jobs} />;
    case "choice": return <ChoicePart part={part} api={api} listedJob={listedJob} listed={listed} />;
    case "steps": return <StepsPart part={part} />;
    case "people": return <PeoplePart part={part} />;
    case "note": return part.noteId ? <Link className="underline" to={`/dashboard/notes/${part.noteId}`}>{part.title || "Open the note"}</Link> : <p className="text-sm text-muted-foreground">That note is not there yet.</p>;
    default: return <p className="text-sm text-muted-foreground">This part is not available in this version of the notebook.</p>;
  }
}

// `jobs` is undefined when the add-on's page lists no jobs at all.
export function AddonPart({ part, api, hidden, jobs, ...location }: { part: Part; api: Api; hidden?: boolean; jobs?: ListedJob[] } & DraftLocation) {
  const titled = !["text", "list", "unknown"].includes(part.kind) && part.title && part.kind !== "action";
  return (
    <Card hidden={hidden} className="break-words">
      {titled && <CardHeader><CardTitle className="font-display text-lg">{part.title}</CardTitle></CardHeader>}
      <CardContent className={titled ? "" : "pt-6"}><Body part={part} api={api} jobs={jobs} {...location} /></CardContent>
    </Card>
  );
}
