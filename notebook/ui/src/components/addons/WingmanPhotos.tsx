import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Download,
  Check,
  Plus,
  UserRound,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  useAddonAction,
  type AddonStep,
  type Api,
  type JobListing,
  type ListedJob,
  type Part,
} from "./AddonParts";
import type { PublicFileAction } from "../../../../shared/addon-wire.mjs";

type Page = JobListing & { id: string; title: string; intro?: string; parts: Part[] };
type FileItem = {
  id: string;
  title: string;
  shape?: "1:1" | "4:5";
  preview?: string;
  download?: string;
  actions?: PublicFileAction[];
};

const find = (page: Page, id: string) => page.parts.find((part) => part.id === id);
const cleanStepTitle = (title: string) => title.replace(/^\s*\d+[.)]?\s*/, "");

function StatusText({ answer }: { answer: ReturnType<typeof useAddonAction>["answer"] }) {
  if (!answer?.message) return null;
  return <p role={answer.state === "failed" ? "alert" : "status"} className={cn(
    "text-sm",
    answer.state === "failed" ? "text-destructive" : "text-muted-foreground",
  )}>{answer.message}</p>;
}

function ActionButton({ part, page, api, children, className, variant = "default", iconLabel }: {
  part: Part;
  page: Page;
  api: Api;
  children?: ReactNode;
  className?: string;
  variant?: "default" | "outline" | "ghost";
  iconLabel?: string;
}) {
  const action = useAddonAction(api, { part: part.id! }, page, part.action, part.continuable === true);
  return <div className="space-y-2">
    <Button type="button" aria-label={iconLabel} title={iconLabel} variant={variant} className={className} disabled={action.running}
      onClick={() => void action.run(part.input ?? {})}>
      {children ?? part.label ?? part.title}
    </Button>
    <StatusText answer={action.answer} />
  </div>;
}

function PhotoSteps({ steps, disabled, go }: { steps: AddonStep[]; disabled: boolean; go: (step: AddonStep) => void }) {
  return <nav aria-label="Photo steps" className="space-y-3 rounded-xl border bg-card p-5">
    <h2 className="font-semibold">Make dating photos</h2>
    <ol className="grid gap-2 sm:grid-cols-4">
      {steps.map((step, index) => <li key={step.id}>
        <button type="button" aria-current={step.state === "current" ? "step" : undefined} disabled={disabled || !!step.reason}
          className={cn("flex min-h-[72px] w-full flex-col gap-1 rounded-lg border p-2 text-left disabled:text-muted-foreground",
            step.state === "current" && "border-primary bg-primary/15")}
          onClick={() => go(step)}>
          <span className="flex items-center gap-2 font-semibold">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs" aria-hidden="true">
              {step.state === "done" ? <Check className="size-4" /> : index + 1}
            </span>
            {cleanStepTitle(step.title)}
          </span>
          <span className="pl-8 text-xs text-muted-foreground">{step.state === "current" ? "You are here" : step.reason || (step.state === "done" ? "Ready" : "No content yet")}</span>
        </button>
      </li>)}
    </ol>
  </nav>;
}

function FileActionButton({ page, api, part, file, action, iconOnly = false }: {
  page: Page;
  api: Api;
  part: Part;
  file: FileItem;
  action: PublicFileAction;
  iconOnly?: boolean;
}) {
  const run = useAddonAction(api, { part: part.id!, file: file.id, fileAction: action.id }, page, undefined, action.continuable);
  const label = `${action.title} ${file.title}`;
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirming) cancel.current?.focus(); }, [confirming]);
  const close = () => { setConfirming(false); trigger.current?.focus(); };
  return <div className="space-y-1">
    <Button ref={trigger} type="button" size={iconOnly ? "icon" : "sm"} variant="outline" disabled={run.running}
      className={iconOnly ? "h-10 w-10" : "h-auto min-h-10 whitespace-normal px-2"}
      aria-label={label} title={iconOnly ? action.title : undefined} aria-expanded={action.confirm ? confirming : undefined}
      onClick={() => action.confirm ? setConfirming(true) : void run.run({})}>
      {iconOnly ? <Trash2 className="h-4 w-4" /> : action.title}
    </Button>
    {confirming && <div role="group" aria-label="Remove this photo?" className="space-y-2 rounded-lg border bg-card p-2">
      <p className="text-sm">Remove this photo?</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="destructive" onClick={() => { close(); void run.run({}, undefined, true); }}>Remove</Button>
        <Button ref={cancel} type="button" size="sm" variant="outline" onClick={close}>Keep it</Button>
      </div>
    </div>}
    <StatusText answer={run.answer} />
  </div>;
}

function ReferenceState({ page, api, part }: { page: Page; api: Api; part: Part }) {
  const files: FileItem[] = part.files ?? [];
  const upload = part.uploads?.[0];
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean }>();
  const remove = (file: FileItem) => file.actions?.find((action) => /remove|delete/i.test(`${action.id} ${action.title}`));
  const openPicker = () => input.current?.click();
  const choose = async (file?: File) => {
    if (!file || !upload || uploading) return;
    setUploading(true);
    setMessage(undefined);
    try {
      const answer = await api.upload(upload.url, file);
      setMessage({ text: answer.message, failed: answer.state === "failed" });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "That photo could not be added.", failed: true });
    } finally {
      setUploading(false);
      if (input.current) input.current.value = "";
    }
  };
  return <section className={panel} aria-labelledby="wingman-photo-references">
    <h2 id="wingman-photo-references" className="text-lg font-semibold">1. Add photos of you</h2>
    <p className="text-sm text-muted-foreground">One clear face photo is enough. A full-length photo helps with whole-body pictures. Up to five.</p>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {Array.from({ length: files.length + Number(!!upload) }, (_, index) => {
        const file = files[index];
        const removeAction = file && remove(file);
        if (file) return <div key={file.id} className="relative rounded-xl border border-border bg-card">
          {file.preview ? <img src={file.preview} alt={file.title} className="aspect-square w-full rounded-t-xl object-cover" />
            : <div className="flex aspect-square items-center justify-center"><UserRound className="h-10 w-10 text-muted-foreground" /></div>}
          <div className="flex flex-wrap items-start gap-2 p-2">
            <span className="mr-auto text-sm">{file.title}</span>
            <DownloadPhoto file={file} />
            {removeAction && <FileActionButton page={page} api={api} part={part} file={file} action={removeAction} iconOnly />}
          </div>
        </div>;
        return <button key={index} type="button" onClick={openPicker} disabled={!upload || uploading}
          aria-label={files.length ? "Add another photo" : "Add a photo"}
          className="flex aspect-[4/5] min-h-32 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/35 text-muted-foreground transition-colors hover:border-primary hover:text-primary disabled:opacity-50">
          <span className="flex h-9 w-9 items-center justify-center rounded-full border border-current"><Plus className="h-4 w-4" /></span>
          <span className="text-sm">{uploading ? "Adding photo…" : files.length ? "Add another photo" : "Add a photo"}</span>
        </button>;
      })}
    </div>
    <input ref={input} id={inputId} className="sr-only" type="file" accept="image/*" disabled={!upload || uploading}
      onChange={(event) => void choose(event.target.files?.[0])} />
    {message && <p role={message.failed ? "alert" : "status"} className={cn("text-sm", message.failed ? "text-destructive" : "text-muted-foreground")}>{message.text}</p>}
    {!!find(page, "photos")?.files?.length && <p className="rounded-lg bg-primary/10 p-3 text-sm">New photos are added to the {find(page, "photos")?.files.length} you already have.</p>}
  </section>;
}

function SceneChoice({ page, api, part }: { page: Page; api: Api; part: Part }) {
  const action = useAddonAction(api, { part: part.id! }, page, part.action);
  return <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background p-3">
    <div><h3>{part.title}</h3>{part.text && <p className="text-xs text-muted-foreground">{part.text}</p>}</div>
    <div className="flex gap-2">
      {(part.choices as { id: string; title: string }[]).filter((choice) => choice.id !== "undo").map(({ id: value, title: label }) => <Button key={value} type="button" className="rounded-full"
        variant={part.value === value ? "default" : "outline"} aria-pressed={part.value === value} disabled={action.running}
        onClick={() => void action.run({ choice: part.value === value ? "undo" : value })}>{label}</Button>)}
    </div>
    <StatusText answer={action.answer} />
  </li>;
}

function ActivityChoice({ page, api, part }: { page: Page; api: Api; part: Part }) {
  const [value, setValue] = useState("");
  const action = useAddonAction(api, { part: part.id! }, page, part.action, part.continuable === true);
  return <div className="rounded-xl border border-dashed border-border bg-card/30 p-4">
    <label className="font-display text-base font-semibold" htmlFor="wingman-real-activity">Your own idea</label>
    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
      <Input id="wingman-real-activity" value={value} onChange={(event) => setValue(event.target.value)}
        placeholder="For example, cooking for friends" className="min-h-11" />
      <Button type="button" variant="outline" disabled={!value.trim() || action.running}
        onClick={() => void action.run({ text: value.trim() })}>Add idea</Button>
    </div>
    <StatusText answer={action.answer} />
  </div>;
}

function SceneState({ page, api }: { page: Page; api: Api }) {
  const help = find(page, "photo-scene-help");
  const own = find(page, "photos-own");
  return <section className={panel}>
    <h2 className="text-lg font-semibold">{help?.title}</h2>
    <p className="text-sm text-muted-foreground">{help?.description}</p>
    <ul className="space-y-2">
      {help?.steps?.map((step) => <li key={step.id} className="flex justify-between rounded-lg border bg-background p-3">{step.title}<span className="text-sm text-primary">Made</span></li>)}
      {page.parts.filter((part) => part.id?.startsWith("photo-idea-")).map((part) => <SceneChoice key={part.id} page={page} api={api} part={part} />)}
    </ul>
    {own && <ActivityChoice page={page} api={api} part={own} />}
    {help?.hint && <p className="text-sm text-muted-foreground">{help.hint}</p>}
  </section>;
}

const panel = "space-y-4 rounded-xl border bg-card p-5";

function DownloadPhoto({ file }: { file: FileItem }) {
  return file.download ? <Button asChild size="icon" variant="outline" className="h-10 w-10">
    <a href={file.download} aria-label={`Download ${file.title}`} title="Download"><Download className="size-4" /></a>
  </Button> : null;
}

function MakingState({ page, api, part, visible }: { page: Page; api: Api; part: Part; visible: boolean }) {
  const run = useAddonAction(api, { part: part.id! }, page, part.action);
  const make = find(page, "photo-make-stage");
  const progress = find(page, "photo-progress");
  if (!visible || !make) return null;
  return <section className={panel}>
    <h2 className="text-lg font-semibold">{make.title}</h2>
    <p className="text-sm text-muted-foreground">{make.description} You can leave this page while your photos are made.</p>
    {progress ? <>
      <ul className="space-y-2">{progress.steps?.map((step) => <li key={step.id} className="flex justify-between gap-2 rounded-lg border bg-background p-3">
        {step.title}<span className="text-sm capitalize text-muted-foreground">{step.reason || step.status}</span>
      </li>)}</ul>
      <p className="text-sm text-muted-foreground">Each photo appears in step 4 as soon as it is ready.</p>
    </> : <>
      <ul className="list-disc space-y-1 pl-5">{make.steps?.map((step) => <li key={step.id}>{step.title}</li>)}</ul>
      {make.hint && <p className="text-sm text-muted-foreground">{make.hint}</p>}
      <Button type="button" disabled={run.running || !!make.hint} onClick={() => void run.run(part.input ?? {})}>{part.label}</Button>
    </>}
    {run.showStop && <Button type="button" variant="outline" disabled={!run.canStop} onClick={() => void run.stop()}>Stop</Button>}
    <StatusText answer={run.answer} />
  </section>;
}

function DownloadAll({ page, api, part, listing }: { page: Page; api: Api; part: Part; listing: Part }) {
  const run = useAddonAction(api, { part: part.id! }, page, part.action);
  const url = listing.downloadAll?.url;
  const [requested, setRequested] = useState(false);
  const link = useRef<HTMLAnchorElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!requested || run.running) return;
    if (run.answer?.state === "failed") {
      setRequested(false);
      return;
    }
    if (run.answer?.state !== "done") return;
    if (url) {
      link.current?.click();
      setRequested(false);
      return;
    }
    const timeout = window.setTimeout(() => {
      setRequested(false);
      setUnavailable(true);
    }, 10000);
    return () => window.clearTimeout(timeout);
  }, [requested, run.answer, run.running, url]);
  return <div className="space-y-1">
    <Button type="button" disabled={run.running || requested || !listing.files?.length} onClick={() => {
      setUnavailable(false);
      setRequested(true);
      void run.run({});
    }}><Download className="mr-2 size-4" />{part.label}</Button>
    {url && <a className="block text-sm underline" ref={link} href={url}>{listing.downloadAll.title}</a>}
    <StatusText answer={run.answer} />
    {unavailable && !url && <p role="alert" className="text-sm text-destructive">The download link did not arrive. Try again.</p>}
    {requested && run.answer?.state === "done" && !url && <p role="status" className="text-sm">Waiting for the download link…</p>}
  </div>;
}

function ResultsState({ page, api, part, more }: { page: Page; api: Api; part: Part; more: () => void }) {
  const files: FileItem[] = part.files ?? [];
  const download = find(page, "photos-download-all");
  return <section className={panel}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-lg font-semibold">{part.title}</h2><p className="max-w-sm text-sm text-muted-foreground">{part.description}</p></div>
      {download && <DownloadAll page={page} api={api} part={download} listing={part} />}
    </div>
    <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr))]">
      {files.map((file) => <article key={file.id} className="overflow-hidden rounded-xl border bg-background">
        {file.preview && <img src={file.preview} alt={file.title} className={cn("w-full object-contain", file.shape === "1:1" ? "aspect-square" : "aspect-[4/5]")} />}
        <div className="space-y-2 p-3">
          <h3 className="font-semibold">{file.title}</h3>
          <div className="flex flex-wrap items-start gap-2">
            {file.actions?.filter((action) => !action.confirm).map((action) => <FileActionButton key={action.id} page={page} api={api} part={part} file={file} action={action} />)}
            <DownloadPhoto file={file} />
            {file.actions?.filter((action) => action.confirm).map((action) => <FileActionButton key={action.id} page={page} api={api} part={part} file={file} action={action} iconOnly />)}
          </div>
        </div>
      </article>)}
      {find(page, "photo-failures")?.steps?.map((step) => {
        const retry = find(page, `photos-redo-${step.id}`);
        const forget = find(page, `photos-forget-${step.id}`);
        return <article key={step.id} className="flex min-h-64 flex-col justify-center gap-2 rounded-xl border border-dashed border-amber-700/60 bg-amber-950/20 p-4">
          <h3 className="font-semibold">{step.title}</h3>
          <p className="text-sm text-amber-200">{step.reason}</p>
          <div className="flex gap-2">
            {retry && <ActionButton page={page} api={api} part={retry} />}
            {forget && <ActionButton page={page} api={api} part={forget} variant="outline" className="h-10 w-10" iconLabel={forget.label}><Trash2 className="size-4" /></ActionButton>}
          </div>
        </article>;
      })}
      <button type="button" onClick={more} className="flex min-h-64 flex-col items-center justify-center gap-2 rounded-xl border border-dashed hover:border-primary">
        <Plus />Make more photos<span className="text-sm text-muted-foreground">Choose more scenes</span>
      </button>
    </div>
  </section>;
}

function WatchRedo({ page, api, job }: { page: Page; api: Api; job: ListedJob }) {
  useAddonAction(api, job, page);
  return null;
}

export function WingmanPhotos({ page, api }: { page: Page; api: Api }) {
  const steps = find(page, "photo-guide")?.steps ?? [];
  const stage = steps.findIndex((step) => step.state === "current");
  const current = steps[stage]?.id;
  const references = find(page, "photo-references");
  const results = find(page, "photos");
  const make = find(page, "photos-make");
  const navigation = find(page, "photos-stage");
  const run = useAddonAction(api, { part: "photos-stage" }, page, navigation?.action);
  const go = (step?: AddonStep) => {
    if (navigation && step?.id && !step.reason) void run.run({ stage: step.id });
  };
  const previous = steps[stage - 1];
  const next = steps[stage + 1];
  return <main className="mx-auto w-full max-w-[800px] space-y-4 px-4 py-8 sm:px-5">
    <header className="space-y-1"><h1 className="text-2xl font-bold">{page.title}</h1><p className="text-muted-foreground">{page.intro}</p></header>
    <PhotoSteps steps={steps} disabled={run.running || !navigation} go={go} />
    {current === "references" && references && <ReferenceState page={page} api={api} part={references} />}
    {current === "scenes" && <SceneState page={page} api={api} />}
    {make && <MakingState page={page} api={api} part={make} visible={current === "making"} />}
    {current === "results" && results && <ResultsState page={page} api={api} part={results} more={() => go(steps[1])} />}
    {page.jobs?.filter((job) => job.fileAction === "redo" ? current !== "results"
      : job.part.startsWith("photos-redo-") && (current !== "results" || !find(page, "photo-failures")?.steps?.some((step) => `photos-redo-${step.id}` === job.part))).map((job) => <WatchRedo key={job.job} page={page} api={api} job={job} />)}
    <div className="flex flex-wrap justify-between gap-2">
      {previous && <Button variant="outline" onClick={() => go(previous)} disabled={run.running}>← Back: {cleanStepTitle(previous.title)}</Button>}
      {next && <Button className="ml-auto" onClick={() => go(next)} disabled={run.running || !!next.reason} title={next.reason}>Next: {cleanStepTitle(next.title)} →</Button>}
    </div>
    <StatusText answer={run.answer} />
  </main>;
}
