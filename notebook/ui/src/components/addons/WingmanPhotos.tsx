import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  CircleAlert,
  Clock3,
  LoaderCircle,
  Plus,
  Shirt,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  useAddonAction,
  type AddonStep,
  type Api,
  type JobListing,
  type Part,
} from "./AddonParts";
import type { PublicFileAction } from "../../../../shared/addon-wire.mjs";

type Page = JobListing & { id: string; title: string; intro?: string; parts: Part[] };
type FileItem = {
  id: string;
  title: string;
  state?: string;
  preview?: string;
  download?: string;
  actions?: PublicFileAction[];
};

type PhotoStatus = "ready" | "making" | "waiting" | "failed";
type ProgressRow = {
  id: string;
  title: string;
  fileId?: string;
  status: PhotoStatus;
  reason?: string;
};

const find = (page: Page, id: string) => page.parts.find((part) => part.id === id);
const findAll = (page: Page, prefix: string) => page.parts.filter((part) => part.id?.startsWith(prefix));
const cleanStepTitle = (title: string) => title.replace(/^\s*\d+[.)]?\s*/, "");
const activityTitle = (part: Part) => String(part.title || "Your activity").replace(/^Use\s+/i, "");
const sceneTitle = (id: string, fallback: string) => ({
  lead: "New first photo",
  "full-length": "Full-length",
  "dressed-up": "Dressed up",
}[id] || fallback);
const progressSceneTitle = (title: string) => {
  const clean = cleanStepTitle(title).trim();
  const statusAt = clean.lastIndexOf(": ");
  return statusAt < 0 ? clean : clean.slice(0, statusAt).trim();
};

function StatusText({ answer }: { answer: ReturnType<typeof useAddonAction>["answer"] }) {
  if (!answer?.message) return null;
  return <p role={answer.state === "failed" ? "alert" : "status"} className={cn(
    "text-sm",
    answer.state === "failed" ? "text-destructive" : "text-muted-foreground",
  )}>{answer.message}</p>;
}

function ActionButton({ part, page, api, children, className, variant = "default", input, disabled }: {
  part: Part;
  page: Page;
  api: Api;
  children?: ReactNode;
  className?: string;
  variant?: "default" | "outline" | "ghost";
  input?: Record<string, string>;
  disabled?: boolean;
}) {
  const action = useAddonAction(api, { part: part.id! }, page, part.action, part.continuable === true);
  return <div className="space-y-2">
    <Button type="button" variant={variant} className={className} disabled={action.running || disabled}
      onClick={() => void action.run(input ?? part.input ?? {})}>
      {children ?? part.label ?? part.title}
    </Button>
    <StatusText answer={action.answer} />
  </div>;
}

function PhotoSteps({ page, active }: { page: Page; active: number }) {
  const declared = find(page, "photo-guide")?.steps;
  const fallback = ["Add photos", "Choose scenes", "Make photos", "Pick favorites"];
  const labels = fallback.map((label, index) => cleanStepTitle(String(declared?.[index]?.title || label)));
  return <nav aria-label="Photo steps" className="py-1">
    <ol className="grid grid-cols-4 gap-0">
      {labels.map((label, index) => {
        const number = index + 1;
        const done = number < active;
        const current = number === active;
        return <li key={label} className="relative min-w-0 text-center">
          {index > 0 && <span aria-hidden="true" className={cn(
            "absolute left-0 right-1/2 top-[15px] h-px",
            number <= active ? "bg-primary" : "bg-border",
          )} />}
          {index < labels.length - 1 && <span aria-hidden="true" className={cn(
            "absolute left-1/2 right-0 top-[15px] h-px",
            number < active ? "bg-primary" : "bg-border",
          )} />}
          <span aria-current={current ? "step" : undefined} className={cn(
            "relative z-10 mx-auto flex h-8 w-8 items-center justify-center rounded-full border text-xs font-semibold",
            done || current ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground",
          )}>{done ? <Check className="h-4 w-4" /> : number}</span>
          <span className={cn(
            "mt-2 block px-1 text-[11px] leading-4 sm:text-xs",
            current ? "font-semibold text-foreground" : "text-muted-foreground",
          )}>{label}</span>
        </li>;
      })}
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
  const invoke = () => {
    if (action.confirm && !window.confirm(`${label}?`)) return;
    void run.run({}, undefined, action.confirm);
  };
  return <div className="space-y-1">
    <Button type="button" size={iconOnly ? "icon" : "sm"} variant="outline" disabled={run.running}
      className={iconOnly ? "h-8 w-8 rounded-full border-white/20 bg-black/55 text-white hover:bg-black/75" : "min-w-20"}
      aria-label={label} onClick={invoke}>
      {iconOnly ? <X className="h-4 w-4" /> : action.title}
    </Button>
    {!iconOnly && <StatusText answer={run.answer} />}
  </div>;
}

function ReferenceState({ page, api, part }: { page: Page; api: Api; part: Part }) {
  const files: FileItem[] = part.files ?? [];
  const upload = part.uploads?.[0];
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean }>();
  const stage = find(page, "photos-stage");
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
  return <section aria-labelledby="wingman-photo-references" className="space-y-6">
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Step 1 of 4</p>
      <h1 id="wingman-photo-references" className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">Make dating photos</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground sm:text-base">
        Add 1 to 5 recent photos where your face is easy to see. One is enough. More angles can help.
      </p>
    </div>
    <PhotoSteps page={page} active={1} />
    <div className="rounded-2xl border border-border bg-card/30 p-3 sm:p-4">
    <h2 className="mb-4 font-display text-xl font-semibold sm:text-2xl">Your reference photos</h2>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
      {Array.from({ length: 5 }, (_, index) => {
        const file = files[index];
        const removeAction = file && remove(file);
        if (file) return <div key={file.id} className="group relative aspect-[4/5] overflow-hidden rounded-xl border border-border bg-card">
          {file.preview ? <img src={file.preview} alt={file.title} className="h-full w-full object-cover" />
            : <div className="flex h-full items-center justify-center"><UserRound className="h-10 w-10 text-muted-foreground" /></div>}
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-3 pb-3 pt-10 text-xs font-medium text-white">Photo {index + 1}</div>
          {file.download && <Button asChild size="sm" variant="outline" className="absolute left-2 top-2 h-8 px-2">
            <a href={file.download} aria-label={`Download ${file.title}`}>Download</a>
          </Button>}
          {removeAction && <div className="absolute right-2 top-2"><FileActionButton page={page} api={api} part={part} file={file} action={removeAction} iconOnly /></div>}
        </div>;
        return <button key={index} type="button" onClick={openPicker} disabled={!upload || uploading}
          aria-label={`Add reference photo ${index + 1}`}
          className="flex aspect-[4/5] min-h-32 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/35 text-muted-foreground transition-colors hover:border-primary hover:text-primary disabled:opacity-50">
          <span className="flex h-9 w-9 items-center justify-center rounded-full border border-current"><Plus className="h-4 w-4" /></span>
          <span className="text-xs font-medium">Add photo</span>
        </button>;
      })}
    </div></div>
    <input ref={input} id={inputId} className="sr-only" type="file" accept="image/*" disabled={!upload || uploading}
      onChange={(event) => void choose(event.target.files?.[0])} />
    {message && <p role={message.failed ? "alert" : "status"} className={cn("text-sm", message.failed ? "text-destructive" : "text-muted-foreground")}>{message.text}</p>}
    <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-start sm:justify-between">
      {files.length < 5 && <Button type="button" variant="outline" disabled={!upload || uploading} onClick={openPicker}>
        <Plus className="mr-2 h-4 w-4" />{uploading ? "Adding photo..." : "Add another"}
      </Button>}
      {stage && <ActionButton page={page} api={api} part={stage} className="sm:ml-auto" input={{ ...(stage.input ?? {}), stage: "scenes" }}>
        Choose scenes
      </ActionButton>}
    </div>
  </section>;
}

const sceneDetails: Record<string, { title: string; description: string; icon: ReactNode }> = {
  lead: { title: "First photo", description: "Close-up, looking at the camera, in natural light.", icon: <UserRound className="h-7 w-7" /> },
  "full-length": { title: "Full-length", description: "A clear view of you from head to toe.", icon: <Sparkles className="h-7 w-7" /> },
  "dressed-up": { title: "Dressed up", description: "What you would really wear on a date.", icon: <Shirt className="h-7 w-7" /> },
};

function SceneChoice({ page, api, part, image }: { page: Page; api: Api; part: Part; image?: string }) {
  const key = part.id?.replace(/^photo-idea-/, "") || "";
  const detail = sceneDetails[key] ?? { title: activityTitle(part), description: "A real activity you chose.", icon: <Sparkles className="h-7 w-7" /> };
  const selected = part.value === "yes" || part.selected === true;
  const action = useAddonAction(api, { part: part.id! }, page, part.action, part.continuable === true);
  return <button type="button" aria-pressed={selected} disabled={action.running}
    onClick={() => void action.run({ choice: selected ? "no" : "yes" })}
    className={cn(
      "flex w-full items-center gap-4 rounded-xl border p-3 text-left transition-colors sm:p-4",
      selected ? "border-primary bg-primary/8" : "border-border bg-card/45 hover:border-muted-foreground",
      action.running && "opacity-60",
    )}>
    <span className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground">
      {image && key === "lead" ? <img src={image} alt="" className="h-full w-full object-cover" /> : detail.icon}
    </span>
    <span className="min-w-0 flex-1">
      <span className="block font-display text-base font-semibold sm:text-lg">{detail.title}</span>
      <span className="mt-1 block text-sm leading-5 text-muted-foreground">{detail.description}</span>
    </span>
    <span aria-hidden="true" className={cn(
      "flex h-6 w-6 shrink-0 items-center justify-center rounded-md border",
      selected ? "border-primary bg-primary text-primary-foreground" : "border-border",
    )}>{selected && <Check className="h-4 w-4" />}</span>
  </button>;
}

function ActivityChoice({ page, api, part }: { page: Page; api: Api; part: Part }) {
  const field = part.inputs?.[0];
  const [value, setValue] = useState("");
  const action = useAddonAction(api, { part: part.id! }, page, part.action, part.continuable === true);
  return <div className="rounded-xl border border-dashed border-border bg-card/30 p-4">
    <label className="font-display text-base font-semibold" htmlFor="wingman-real-activity">Add a real activity</label>
    <p className="mt-1 text-sm text-muted-foreground">Choose something you genuinely do and want shown.</p>
    <div className="mt-3 flex flex-col gap-2 sm:flex-row">
      <Input id="wingman-real-activity" value={value} onChange={(event) => setValue(event.target.value)}
        placeholder="Describe your activity" className="min-h-11" />
      <Button type="button" variant="outline" disabled={!value.trim() || action.running}
        onClick={() => void action.run({ [field?.id || "scene"]: value.trim() })}>Choose activity</Button>
    </div>
    <StatusText answer={action.answer} />
  </div>;
}

function SceneState({ page, api }: { page: Page; api: Api }) {
  const sceneParts = findAll(page, "photo-idea-");
  const references = find(page, "photo-references")?.files as FileItem[] | undefined;
  const own = find(page, "photos-own");
  const back = find(page, "photos-stage");
  const make = find(page, "photos-make") ?? find(page, "photo-make-stage");
  const selected = sceneParts.filter((part) => part.value === "yes" || part.selected === true).length;
  const count = Math.min(5, selected);
  return <section aria-labelledby="wingman-photo-scenes" className="space-y-6">
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Step 2 of 4</p>
      <h1 id="wingman-photo-scenes" className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">Choose the photos you want</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground sm:text-base">Choose up to five. Add an activity only when it is real for you.</p>
    </div>
    <PhotoSteps page={page} active={2} />
    <div className="space-y-3 rounded-2xl border border-border bg-card/30 p-3 sm:p-4">
      {sceneParts.map((part) => <SceneChoice key={part.id} page={page} api={api} part={part} image={references?.[0]?.preview} />)}
      {own && <ActivityChoice page={page} api={api} part={own} />}
    </div>
    <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-start sm:justify-between">
      {back && <ActionButton page={page} api={api} part={back} variant="ghost" className="justify-start px-0 hover:bg-transparent"
        input={{ ...(back.input ?? {}), stage: "references" }}>
        <ArrowLeft className="mr-2 h-4 w-4" />Back to photos
      </ActionButton>}
      {make && <ActionButton page={page} api={api} part={make} className="sm:ml-auto" input={make.input ?? {}} disabled={count === 0}>
        {count === 0 ? "Choose at least one" : <>Make {count} {count === 1 ? "photo" : "photos"}</>}
      </ActionButton>}
    </div>
  </section>;
}

function progressRows(page: Page): ProgressRow[] {
  const steps = find(page, "photo-progress")?.steps ?? [];
  return steps.map((step: AddonStep) => {
    const text = String(step.title || "Photo");
    const id = String(step.id || "");
    const declared = String(step.status || "").toLowerCase();
    const status: PhotoStatus = declared === "done" ? "ready"
      : declared === "failed" ? "failed"
        : declared === "making" || declared === "checking" ? "making"
          : declared === "waiting" ? "waiting"
            : step.state === "done" ? "ready" : step.state === "current" ? "making" : "waiting";
    const sourceTitle = progressSceneTitle(text);
    return {
      id,
      title: sceneTitle(id, sourceTitle),
      fileId: step.fileId,
      status,
      ...(step.reason ? { reason: step.reason } : {}),
    };
  });
}

function fileForScene(files: FileItem[], row: ProgressRow) {
  return row.status === "ready" ? files.find((file) => file.id === row.fileId) : undefined;
}

// Older declarations list the files without linking them to progress rows.
function resultRows(rows: ProgressRow[], files: FileItem[]): ProgressRow[] {
  if (rows.some((row) => row.fileId) || (rows.length && !rows.some((row) => row.status === "ready"))) return rows;
  return [
    ...rows.filter((row) => row.status !== "ready"),
    ...files.map((file): ProgressRow => ({ id: file.id, fileId: file.id, title: file.title, status: "ready" })),
  ];
}

function ResultCard({ page, api, part, file, title = file.title }: { page: Page; api: Api; part: Part; file: FileItem; title?: string }) {
  return <article className="overflow-hidden rounded-xl border border-border bg-card/45">
    {file.preview ? <img src={file.preview} alt={title} className="aspect-[4/5] w-full object-cover" />
      : <div className="flex aspect-[4/5] items-center justify-center bg-muted"><UserRound className="h-12 w-12 text-muted-foreground" /></div>}
    <div className="space-y-3 p-4">
      <div><h3 className="font-display font-semibold">{title}</h3>{file.state && <p className="mt-1 text-xs text-muted-foreground">{file.state}</p>}</div>
      <div className="flex flex-wrap gap-2">
        {(file.actions ?? []).map((action) => <FileActionButton key={action.id} page={page} api={api} part={part} file={file} action={action} />)}
        {file.download && <Button asChild size="sm" variant="outline"><a href={file.download} aria-label={`Download ${file.title}`}>Download</a></Button>}
      </div>
    </div>
  </article>;
}

function ReadyResult({ page, api, part, file, title }: { page: Page; api: Api; part: Part; file: FileItem; title: string }) {
  return <article className="flex flex-col gap-3 border-t border-border py-4 first:border-t-0 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
    {file.preview ? <img src={file.preview} alt={title} className="h-28 w-24 rounded-lg object-cover" />
      : <div className="flex h-28 w-24 items-center justify-center rounded-lg bg-muted"><UserRound className="h-8 w-8 text-muted-foreground" /></div>}
    <div className="min-w-0 flex-1"><h3 className="font-display font-semibold">{title}</h3>{file.state && <p className="mt-1 text-xs text-muted-foreground">{file.state}</p>}</div>
    <div className="flex flex-wrap gap-2">
      {(file.actions ?? []).map((action) => <FileActionButton key={action.id} page={page} api={api} part={part} file={file} action={action} />)}
      {file.download && <Button asChild size="sm" variant="outline"><a href={file.download} aria-label={`Download ${file.title}`}>Download</a></Button>}
    </div>
  </article>;
}

function MakingState({ page, api, results }: { page: Page; api: Api; results?: Part }) {
  const rows = progressRows(page);
  const files: FileItem[] = results?.files ?? [];
  const make = find(page, "photos-make");
  const run = make ? <MakingAction page={page} api={api} part={make} /> : null;
  const ready = rows.filter((row) => row.status === "ready").length;
  const current = Math.min(rows.length || 1, ready + 1);
  const progress = rows.length ? Math.max(8, Math.round(((ready + (rows.some((row) => row.status === "making") ? .45 : 0)) / rows.length) * 100)) : 8;
  const readyRows = resultRows(rows, files).flatMap((row) => {
    const file = fileForScene(files, row);
    return file ? [{ row, file }] : [];
  });
  return <section aria-labelledby="wingman-photo-making" className="space-y-6">
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Step 3 of 4</p>
      <h1 id="wingman-photo-making" className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">Making your dating photos</h1>
      <p className="mt-2 text-sm leading-6 text-muted-foreground sm:text-base">You can leave this page. Your photos will stay here when they are ready.</p>
    </div>
    <PhotoSteps page={page} active={3} />
    <div className="rounded-xl border border-border bg-card/45 p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-lg font-semibold">Making photo {current} of {rows.length || 1}</h2>
        <span className="text-xs text-muted-foreground">{ready} ready</span>
      </div>
      <div role="progressbar" aria-label="Photo generation progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}
        className="mt-4 h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${progress}%` }} />
      </div>
      <ol className="mt-5 divide-y divide-border">
        {rows.map((row, index) => <li key={`${row.id || row.title}-${index}`} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
          <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full", row.status === "ready" ? "bg-emerald-500/15 text-emerald-400" : row.status === "making" ? "bg-primary/15 text-primary" : row.status === "failed" ? "bg-destructive/15 text-destructive" : "bg-muted text-muted-foreground") }>
            {row.status === "ready" ? <CheckCircle2 className="h-4 w-4" /> : row.status === "making" ? <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : row.status === "failed" ? <CircleAlert className="h-4 w-4" /> : <Clock3 className="h-4 w-4" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-h-8 items-center justify-between gap-3">
              <span className="font-medium">{row.title}</span>
              <span className="text-xs font-medium capitalize text-muted-foreground">{row.status}</span>
            </div>
            {row.status === "failed" && <FailureDetails page={page} api={api} row={row} />}
          </div>
        </li>)}
      </ol>
      {run}
    </div>
    {results && readyRows.length > 0 && <div className="rounded-xl border border-border bg-card/45 p-4 sm:p-5">
      <h2 className="mb-4 font-display text-xl font-semibold">Ready photos ({readyRows.length})</h2>
      <div>{readyRows.map(({ row, file }) => <ReadyResult key={file.id} page={page} api={api} part={results} file={file} title={row.title} />)}</div>
    </div>}
  </section>;
}

function MakingAction({ page, api, part }: { page: Page; api: Api; part: Part }) {
  const action = useAddonAction(api, { part: part.id! }, page, part.action, part.continuable === true);
  return <div className="mt-4 space-y-2">
    <StatusText answer={action.answer} />
    {action.showStop && <Button type="button" variant="outline" size="sm" disabled={!action.canStop} onClick={() => void action.stop()}>Stop</Button>}
  </div>;
}

function FailureDetails({ page, api, row }: { page: Page; api: Api; row: ProgressRow }) {
  const retry = find(page, `photos-redo-${row.id}`);
  return <div className="space-y-3">
    {row.reason && <p className="text-sm leading-5 text-muted-foreground">{row.reason}</p>}
    {retry && <ActionButton page={page} api={api} part={retry} className="min-h-11">{retry.label || `Retry ${row.title}`}</ActionButton>}
  </div>;
}

function FailedResult({ page, api, row }: { page: Page; api: Api; row: ProgressRow }) {
  return <article className="overflow-hidden rounded-xl border border-destructive/35 bg-card/45">
    <div className="flex aspect-[4/5] items-center justify-center bg-destructive/5">
      <CircleAlert className="h-12 w-12 text-destructive" />
    </div>
    <div className="space-y-3 p-4">
      <div>
        <h3 className="font-display font-semibold">{row.title}</h3>
        <p className="mt-1 text-xs font-medium text-destructive">Could not make</p>
      </div>
      <FailureDetails page={page} api={api} row={row} />
    </div>
  </article>;
}

function PendingResult({ row }: { row: ProgressRow }) {
  return <article className="overflow-hidden rounded-xl border border-border bg-card/45">
    <div className="flex aspect-[4/5] items-center justify-center bg-muted"><Clock3 className="h-12 w-12 text-muted-foreground" /></div>
    <div className="space-y-1 p-4"><h3 className="font-display font-semibold">{row.title}</h3><p className="text-xs capitalize text-muted-foreground">{row.status}</p></div>
  </article>;
}

function ResultsState({ page, api, part, rows }: { page: Page; api: Api; part?: Part; rows: ProgressRow[] }) {
  const files: FileItem[] = part?.files ?? [];
  return <section aria-labelledby="wingman-photo-results" className="space-y-6">
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Step 4 of 4</p>
      <h1 id="wingman-photo-results" className="mt-2 font-display text-3xl font-semibold tracking-tight sm:text-4xl">Pick your favorites</h1>
      <p className="mt-2 text-sm leading-6 text-muted-foreground sm:text-base">Keep the photos you want to use. Remove the rest.</p>
    </div>
    <PhotoSteps page={page} active={4} />
    <div className="grid gap-4 sm:grid-cols-3">{resultRows(rows, files).map((row) => {
      if (row.status === "failed") return <FailedResult key={row.id} page={page} api={api} row={row} />;
      const file = fileForScene(files, row);
      return part && file ? <ResultCard key={file.id} page={page} api={api} part={part} file={file} title={row.title} /> : <PendingResult key={row.id || row.title} row={row} />;
    })}</div>
  </section>;
}

export function WingmanPhotos({ page, api }: { page: Page; api: Api }) {
  const references = find(page, "photo-references");
  const scenes = find(page, "photo-scene-help") || findAll(page, "photo-idea-").length > 0;
  const progress = find(page, "photo-progress");
  const results = find(page, "photos");
  const rows = useMemo(() => progressRows(page), [page]);
  const stillMaking = rows.some((row) => row.status === "making" || row.status === "waiting");
  const state = useMemo(() => progress ? (stillMaking ? "making" : "results") : references ? "references" : scenes ? "scenes" : results ? "results" : "unknown", [progress, stillMaking, references, scenes, results]);
  return <main className="mx-auto w-full max-w-[980px] p-4 pb-12 sm:p-6 lg:px-8">
    <div className="mb-6 text-xs font-medium text-muted-foreground"><span className="text-foreground">Wingman</span><span className="mx-2">/</span>Photos</div>
    {state === "references" && references && <ReferenceState page={page} api={api} part={references} />}
    {state === "scenes" && <SceneState page={page} api={api} />}
    {state === "making" && <MakingState page={page} api={api} results={results} />}
    {state === "results" && <ResultsState page={page} api={api} part={results} rows={rows} />}
    {state === "unknown" && <div className="rounded-xl border border-border bg-card p-5"><p role="status">Photos are not ready to show yet.</p></div>}
  </main>;
}
