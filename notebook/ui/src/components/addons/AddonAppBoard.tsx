import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragCancelEvent,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  GripVertical,
  Info,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { ActionReply, Api, Part } from "./AddonParts";

type Assessment = { why: string; watch: string; checked: boolean; source: string };
type ConversationTurn = { role: "user" | "assistant"; text: string };
type AppField = {
  id: string;
  label: string;
  input?: "text" | "textarea";
  value: string;
  hint: string;
  language: string;
  proposal: string;
  conversation: ConversationTurn[];
};
type AppItem = {
  id: string;
  name: string;
  url: string;
  source: string;
  assessment: Assessment;
  fields: AppField[];
  photoIds: string[];
  formatAdvice: string;
};
type AppSection = { id: string; title: string; empty: string; apps: AppItem[] };
type AppFile = { id: string; title: string; preview?: string; download: string };
type UploadDeclaration = { kind: string; title: string; url: string };
type Commands = Partial<Record<"add" | "move" | "savePatch" | "remove" | "restore" | "talk" | "useText", string>>;
type BoardPart = Part & {
  instruction: string;
  assistantName: string;
  sections: AppSection[];
  files: AppFile[];
  uploads: UploadDeclaration[];
  actions: Commands;
};

const actionProblem = (answer: ActionReply) => {
  if (answer.state === "done") return "";
  if (answer.state === "failed") return answer.message || "That did not work.";
  return answer.state === "ask" ? "This action needs an answer before it can finish." : "This action is still working. Try again when it finishes.";
};

// An add-on can run a slow action as a job (the Wingman's field conversations do). Follow it the way
// the notebook's other actions do: every two seconds, for up to ten minutes.
async function finished(api: Api, answer: ActionReply, live: () => boolean) {
  const deadline = Date.now() + 10 * 60_000;
  for (let job = answer.job; answer.state === "working" && job && live(); job = answer.job ?? job) {
    if (Date.now() >= deadline) throw new Error("The add-on did not report a result in time.");
    await new Promise(resolve => window.setTimeout(resolve, 2000));
    if (live()) answer = await api.job(job);
  }
  return answer;
}

const httpUrl = (value: string) => {
  try { const parsed = new URL(value); return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : ""; }
  catch { return ""; }
};

const singleLineField = (field: AppField) => {
  if (field.input) return field.input === "text";
  const id = field.id.toLocaleLowerCase().replace(/[_\s]+/g, "-");
  const label = field.label.trim().toLocaleLowerCase();
  return /^(?:name|username|user-name|display-name|screen-name|handle|nickname|vrchat-name)$/.test(id) ||
    /^(?:name|user ?name|display name|screen name|handle|nickname|vrchat name)$/.test(label);
};

const appCollisionDetection: CollisionDetection = args => {
  if (args.pointerCoordinates) {
    const collisions = pointerWithin(args);
    const app = collisions.find(collision => !String(collision.id).startsWith("section:"));
    if (app) return [app];
    const section = collisions.find(collision => String(collision.id).startsWith("section:"));
    if (section) return [section];
    return [];
  }
  return closestCenter(args);
};

function AppRow({ app, assistantName, info, setInfo, edit, handle, overlay = false }: {
  app: AppItem;
  assistantName: string;
  info?: string;
  setInfo?: (id?: string) => void;
  edit?: () => void;
  handle?: ReactNode;
  overlay?: boolean;
}) {
  const assessment = app.assessment;
  return <article data-app-row={app.id} data-drag-overlay={overlay || undefined}
    className={cn("w-full min-w-0 rounded-xl border bg-background p-3", overlay && "pointer-events-none shadow-xl ring-2 ring-primary/40")}>
    <div className="flex min-w-0 items-center gap-2">
      {handle ?? (overlay ? <div className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground" aria-hidden="true"><GripVertical className="h-5 w-5" /></div> : null)}
      <div className="hidden size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 font-display text-base font-semibold text-primary sm:flex" aria-hidden="true">
        {app.name.trim().slice(0, 1).toLocaleUpperCase() || "A"}
      </div>
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-base font-semibold">{app.name}</h3>
        {app.source && <p className="line-clamp-3 text-sm leading-5 text-muted-foreground sm:line-clamp-2">{app.source}</p>}
      </div>
      {!overlay && setInfo && edit ? <>
        <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label={`${assistantName || "Add-on"} assessment of ${app.name}`}
          aria-expanded={info === app.id} onClick={() => setInfo(info === app.id ? undefined : app.id)}>
          <Info className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button type="button" variant="outline" size="icon" className="size-11 shrink-0" aria-label={`Edit ${app.name}`} onClick={edit}>
          <Pencil className="h-4 w-4" aria-hidden="true" />
        </Button>
      </> : null}
    </div>
    {!overlay && info === app.id && <div className="mt-3 space-y-3 border-t pt-3 text-sm leading-6">
      {assessment.why && <div><p className="font-semibold">Why {assistantName || "this add-on"} suggests it</p><p className="text-muted-foreground">{assessment.why}</p></div>}
      {assessment.watch && <div><p className="font-semibold">What may not fit</p><p className="text-muted-foreground">{assessment.watch}</p></div>}
      <p className="text-xs text-muted-foreground">{assessment.checked ? `Checked by ${assistantName || "the add-on"}` : "Not checked yet"}{assessment.source ? `, ${assessment.source}` : ""}</p>
    </div>}
  </article>;
}

function SortableApp({ app, section, index, info, setInfo, edit, assistantName }: {
  app: AppItem;
  section: string;
  index: number;
  info?: string;
  setInfo: (id?: string) => void;
  edit: () => void;
  assistantName: string;
}) {
  const sortable = useSortable({ id: app.id, data: { section, index } });
  const handle = <button type="button" className="flex size-11 shrink-0 touch-none cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing"
    aria-label={`Drag ${app.name} to arrange it`} {...sortable.attributes} {...sortable.listeners}>
    <GripVertical className="h-5 w-5" aria-hidden="true" />
  </button>;
  return <div ref={sortable.setNodeRef} style={{ transform: sortable.isDragging ? undefined : CSS.Transform.toString(sortable.transform), transition: sortable.transition }}
    className={cn("w-full", sortable.isDragging && "opacity-25")}>
    <AppRow app={app} assistantName={assistantName} info={info} setInfo={setInfo} edit={edit} handle={handle} />
  </div>;
}

function Section({ section, info, setInfo, edit, assistantName }: {
  section: AppSection;
  info?: string;
  setInfo: (id?: string) => void;
  edit: (id: string) => void;
  assistantName: string;
}) {
  const drop = useDroppable({ id: `section:${section.id}`, data: { section: section.id, index: section.apps.length } });
  return <section ref={drop.setNodeRef} data-drop-section={section.id} aria-labelledby={`app-section-${section.id}`} className={cn("space-y-3 rounded-xl border border-transparent bg-muted/30 p-3 sm:p-4", drop.isOver && "border-primary bg-primary/5")}>
    <div className="flex items-baseline justify-between gap-3">
      <h2 id={`app-section-${section.id}`} className="font-display text-lg font-semibold">{section.title}</h2>
      <span className="text-sm tabular-nums text-muted-foreground">{section.apps.length}</span>
    </div>
    <SortableContext items={section.apps.map(app => app.id)} strategy={verticalListSortingStrategy}>
      <div className="min-h-12 space-y-3">
        {section.apps.map((app, index) => <SortableApp key={app.id} app={app} section={section.id} index={index} info={info} setInfo={setInfo} edit={() => edit(app.id)} assistantName={assistantName} />)}
        {!section.apps.length && <p className="self-center py-2 text-sm text-muted-foreground">{section.empty || "Drag an app here."}</p>}
      </div>
    </SortableContext>
  </section>;
}

function FieldConversation({ app, field, assistantName, partId, command, useCommand, api, useDisabled, onUsing, onUse }: {
  app: AppItem;
  field: AppField;
  assistantName: string;
  partId: string;
  command?: string;
  useCommand?: string;
  api: Api;
  useDisabled: boolean;
  onUsing: (using: boolean) => void;
  onUse: (value: string) => void;
}) {
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const [turns, setTurns] = useState(field.conversation);
  const [proposal, setProposal] = useState(field.proposal);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const signature = JSON.stringify([field.conversation, field.proposal]);
  useEffect(() => { setTurns(field.conversation); setProposal(field.proposal); }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps
  const talk = async () => {
    const text = message.trim();
    if (!text || !command || sending) return;
    setSending(true); setProblem(""); setTurns(current => [...current, { role: "user", text }]); setMessage("");
    try {
      const started = await api.actLegacy(partId, command, { app: app.id, field: field.id, message: text });
      const answer = await finished(api, started, () => live.current);
      if (!live.current) return;
      const failed = actionProblem(answer);
      if (failed) throw new Error(failed);
      if (answer.message) setTurns(current => [...current, { role: "assistant", text: answer.message }]);
      // The job's proposal arrives with the page, so read the page again now that the job is done.
      if (started.state === "working" && answer.refresh) api.refresh();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That conversation could not continue.");
    } finally { setSending(false); }
  };
  const useText = async () => {
    if (!proposal || !useCommand || sending || useDisabled) return;
    onUsing(true);
    setSending(true); setProblem("");
    try {
      const answer = await api.actLegacy(partId, useCommand, { app: app.id, field: field.id });
      const failed = actionProblem(answer);
      if (failed) throw new Error(failed);
      onUse(proposal);
      setProposal("");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That text could not be used.");
    } finally { setSending(false); onUsing(false); }
  };
  return <div className="space-y-3 rounded-lg bg-muted/35 p-3">
    <p className="text-sm font-medium">Only changing: {field.label}</p>
    {!!turns.length && <div className="max-h-48 space-y-2 overflow-y-auto" aria-live="polite">
      {turns.map((turn, index) => <p key={`${turn.role}-${index}`} className={cn("w-fit max-w-[92%] rounded-lg px-3 py-2 text-sm leading-6", turn.role === "user" ? "ml-auto bg-primary text-primary-foreground" : "bg-background")}>
        {turn.text}
      </p>)}
    </div>}
    {proposal && <div className="space-y-2 rounded-lg border bg-background p-3">
      <p className="text-sm font-semibold">{assistantName ? `${assistantName}'s suggestion` : "Suggestion"}</p>
      <p className="whitespace-pre-wrap text-base leading-7">{proposal}</p>
      <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={sending || useDisabled || !useCommand} onClick={() => void useText()}>Use this text</Button>
    </div>}
    <div className="flex gap-2">
      <Input aria-label={`Message ${assistantName || "the add-on"} about ${field.label}`} value={message} onChange={event => setMessage(event.target.value)}
        placeholder={`Ask about ${field.label}`} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void talk(); } }} />
      <Button type="button" size="icon" className="size-11 shrink-0" disabled={!message.trim() || !command || sending} aria-label={`Send message about ${field.label}`} onClick={() => void talk()}>
        {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageSquare className="h-4 w-4" />}
      </Button>
    </div>
    {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
  </div>;
}

type TextDraft = { base: string; value: string; label: string };
const samePhotos = (left: string[], right: string[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);
const appText = (app: AppItem) => new Map([
  ["name", app.name],
  ["url", app.url],
  ...app.fields.map(field => [`field:${field.id}`, field.value] as const),
]);

function AppEditor({ app, part, api, open, onOpenChange }: { app: AppItem; part: BoardPart; api: Api; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { savePatch } = part.actions;
  const [text, setText] = useState(() => ({
    app,
    saved: new Map<string, string>(),
    drafts: new Map<string, TextDraft>(),
  }));
  const [photoSelection, setPhotoSelection] = useState(() => ({
    files: part.files,
    reported: app.photoIds,
    selected: app.photoIds,
    saved: app.photoIds,
    base: undefined as string[] | undefined,
  }));
  const [saving, setSaving] = useState(false);
  const [usingProposal, setUsingProposal] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [problem, setProblem] = useState("");
  const [talking, setTalking] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const inputId = useId();
  // Reconcile before rendering so the controls and Save use the same available photos.
  if (photoSelection.files !== part.files || photoSelection.reported !== app.photoIds) {
    const available = new Set(part.files.map(file => file.id));
    const keepAvailable = (ids: string[]) => ids.filter(id => available.has(id));
    const reported = keepAvailable(app.photoIds);
    const previous = keepAvailable(photoSelection.reported);
    const saved = samePhotos(previous, reported) ? keepAvailable(photoSelection.saved) : reported;
    let selected = keepAvailable(photoSelection.selected);
    let base = photoSelection.base && keepAvailable(photoSelection.base);
    const previousSaved = keepAvailable(photoSelection.saved);
    if (samePhotos(selected, previousSaved)) {
      selected = saved;
      base = undefined;
    } else {
      base ??= previousSaved;
      // A newly appended upload can join both orders without discarding local edits.
      if (samePhotos(base, saved.slice(0, base.length))) {
        selected = [...selected, ...saved.slice(base.length).filter(id => !selected.includes(id))];
        base = undefined;
      }
    }
    if (samePhotos(selected, saved)) base = undefined;
    setPhotoSelection({ files: part.files, reported: app.photoIds, selected, saved, base });
  }
  const server = appText(app);
  if (text.app !== app) {
    const previous = appText(text.app);
    const saved = new Map([...text.saved].filter(([key]) => server.get(key) === previous.get(key)));
    const drafts = new Map([...text.drafts].filter(([key, draft]) =>
      draft.value !== (saved.get(key) ?? server.get(key))));
    setText({ ...text, app, saved, drafts });
  }
  const currentValue = (key: string) => text.saved.get(key) ?? server.get(key);
  const inputValue = (key: string) => text.drafts.get(key)?.value ?? currentValue(key) ?? "";
  const name = inputValue("name");
  const url = inputValue("url");
  const conflicts = [...text.drafts].filter(([key, draft]) => currentValue(key) !== draft.base);
  const photos = photoSelection.selected;
  const photosChanged = !samePhotos(photos, photoSelection.saved);
  const photoConflict = photosChanged && photoSelection.base !== undefined && !samePhotos(photoSelection.base, photoSelection.saved);
  const dirty = text.drafts.size > 0 || photosChanged;
  const website = url ? httpUrl(url) : "";
  // Save sends only the edited values, through the add-on's patch Save. Without one the editor only shows the values.
  const readOnly = !savePatch;
  const photoControlsDisabled = saving || readOnly;
  const invalidWebsite = Boolean(url && !website && text.drafts.has("url"));
  const selected = new Map(photos.map((id, index) => [id, index + 1]));
  const updateText = (key: string, label: string, value: string) => {
    if (saving || readOnly) return;
    setText(state => {
      const current = state.saved.get(key) ?? appText(state.app).get(key);
      const drafts = new Map(state.drafts);
      if (value === current) drafts.delete(key);
      else drafts.set(key, { base: drafts.get(key)?.base ?? current ?? "", value, label });
      return { ...state, drafts };
    });
    setFeedback("");
  };
  const resolveConflict = (key: string, draft: TextDraft, base?: string) => {
    setText(state => {
      const drafts = new Map(state.drafts);
      if (base === undefined) drafts.delete(key);
      else drafts.set(key, { ...draft, base });
      return { ...state, drafts };
    });
  };
  const setPhotos = (update: (current: string[]) => string[]) => setPhotoSelection(current => {
    const selected = update(current.selected);
    return { ...current, selected, base: samePhotos(selected, current.saved) ? undefined : current.base };
  });
  const togglePhoto = (id: string) => { setPhotos(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]); setFeedback(""); };
  const movePhoto = (id: string, by: number) => setPhotos(current => {
    const from = current.indexOf(id), to = from + by;
    if (from < 0 || to < 0 || to >= current.length) return current;
    const next = [...current]; [next[from], next[to]] = [next[to], next[from]]; return next;
  });
  const save = async () => {
    if (!dirty || conflicts.length || photoConflict || !savePatch || saving || usingProposal) return;
    if (invalidWebsite) { setProblem("Use an http or https website address."); return; }
    setSaving(true); setProblem(""); setFeedback("");
    try {
      const input: Record<string, string> = { app: app.id };
      const fields: [string, string][] = [];
      const bases = new Map<string, string>();
      for (const [key, draft] of text.drafts) {
        if (key.startsWith("field:")) fields.push([key.slice(6), draft.value]);
        else input[key] = draft.value;
        bases.set(key, draft.base);
      }
      if (fields.length) input.fields = JSON.stringify(Object.fromEntries(fields));
      if (photosChanged) {
        input.photos = JSON.stringify(photos);
        bases.set("photos", JSON.stringify(photoSelection.saved));
      }
      const encoder = new TextEncoder();
      const hashes = await Promise.all([...bases].map(async ([key, value]) => {
        const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
        const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
        return [key, hex];
      }));
      input.base = JSON.stringify(Object.fromEntries(hashes));
      const answer = await api.actLegacy(part.id!, savePatch, input);
      const failed = actionProblem(answer);
      if (failed) throw new Error(failed);
      setText(state => {
        const saved = new Map(state.saved);
        const drafts = new Map(state.drafts);
        const latest = appText(state.app);
        for (const [key, submitted] of text.drafts) {
          // Keep the accepted value visible while waiting for the refreshed page.
          if (latest.get(key) === server.get(key)) saved.set(key, submitted.value);
          drafts.delete(key);
        }
        return { ...state, saved, drafts };
      });
      if (photosChanged) setPhotoSelection(current => {
        const available = new Set(current.files.map(file => file.id));
        const submitted = photos.filter(id => available.has(id));
        const reportedBeforeSave = photoSelection.reported.filter(id => available.has(id));
        const reported = current.reported.filter(id => available.has(id));
        const saved = samePhotos(reported, reportedBeforeSave) ? submitted : current.saved;
        return { ...current, selected: saved, saved, base: undefined };
      });
      setFeedback(`Saved for ${name}`);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "This app could not be saved.");
    }
    finally { setSaving(false); }
  };
  const remove = async () => {
    if (!part.actions.remove) return;
    setProblem("");
    try {
      const answer = await api.actLegacy(part.id!, part.actions.remove, { app: app.id });
      const failed = actionProblem(answer);
      if (failed) throw new Error(failed);
      onOpenChange(false);
      toast.success(`${app.name} removed`, { action: part.actions.restore ? { label: "Undo", onClick: () => void api.actLegacy(part.id!, part.actions.restore!, { app: app.id }) } : undefined });
    } catch (error) { setProblem(error instanceof Error ? error.message : "This app could not be removed."); }
  };
  const upload = async (file?: File) => {
    const declaration = part.uploads[0];
    if (!file || !declaration || uploading) return;
    setUploading(true); setProblem("");
    try {
      const answer = await api.upload(declaration.url, file, { app: app.id });
      const failed = actionProblem(answer);
      if (failed) throw new Error(failed);
      setFeedback(answer.message || `Added a photo to ${name}`);
    } catch (error) { setProblem(error instanceof Error ? error.message : "That photo could not be uploaded."); }
    finally { setUploading(false); if (fileInput.current) fileInput.current.value = ""; }
  };
  return <Sheet open={open} onOpenChange={onOpenChange}>
    <SheetContent className="flex w-full flex-col p-0 sm:max-w-sm">
      <SheetHeader className="shrink-0 border-b px-4 py-4 text-left">
        <SheetTitle className="font-display text-xl">Configure {app.name}</SheetTitle>
        <SheetDescription>Profile text and photos for this app.</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-7 overflow-y-auto px-4 pb-24 pt-5 text-base [scroll-padding-bottom:6rem]">
        <section className="space-y-4" aria-labelledby={`${inputId}-details`}>
          <h2 id={`${inputId}-details`} className="font-display text-lg font-semibold">App details</h2>
          <div className="space-y-2"><Label htmlFor={`${inputId}-name`}>App name</Label><Input id={`${inputId}-name`} className="min-h-11" value={name} disabled={saving} readOnly={readOnly} onChange={event => updateText("name", "App name", event.target.value)} /></div>
          <div className="space-y-2"><Label htmlFor={`${inputId}-url`}>Website</Label><Input id={`${inputId}-url`} className="min-h-11" type="url" inputMode="url" value={url} disabled={saving} readOnly={readOnly} onChange={event => updateText("url", "Website", event.target.value)} />
            {website && <a className="inline-flex min-h-11 items-center gap-2 text-sm text-primary underline underline-offset-4" href={website} target="_blank" rel="noreferrer">Open website <ExternalLink className="h-4 w-4" aria-hidden="true" /></a>}</div>
        </section>
        <section className="space-y-5" aria-labelledby={`${inputId}-text`}>
          <div><h2 id={`${inputId}-text`} className="font-display text-lg font-semibold">Profile text</h2><p className="mt-1 text-sm leading-6 text-muted-foreground">Keep the general text or adapt each field for this app.</p></div>
          {app.fields.map(field => <div key={field.id} className="space-y-3 border-t pt-5 first:border-t-0 first:pt-0">
            <div className="flex items-baseline justify-between gap-3"><Label htmlFor={`${inputId}-field-${field.id}`}>{field.label}</Label>{field.language && <span className="text-sm text-muted-foreground">{field.language}</span>}</div>
            {singleLineField(field)
              ? <Input id={`${inputId}-field-${field.id}`} value={inputValue(`field:${field.id}`)} disabled={saving} readOnly={readOnly} placeholder={field.hint} className="min-h-11 text-base" onChange={event => updateText(`field:${field.id}`, field.label, event.target.value)} />
              : <Textarea id={`${inputId}-field-${field.id}`} value={inputValue(`field:${field.id}`)} disabled={saving} readOnly={readOnly} placeholder={field.hint} className="min-h-32 text-base leading-7 [field-sizing:content]" onChange={event => updateText(`field:${field.id}`, field.label, event.target.value)} />}
            <Button type="button" variant="outline" className="min-h-11 max-w-full whitespace-normal" aria-expanded={talking === field.id} onClick={() => setTalking(current => current === field.id ? undefined : field.id)}>
              <MessageSquare className="mr-2 h-4 w-4 shrink-0" aria-hidden="true" />{part.assistantName ? `Talk with ${part.assistantName} about ${field.label}` : `Talk about ${field.label}`}
            </Button>
            {talking === field.id && <FieldConversation app={app} field={field} assistantName={part.assistantName} partId={part.id!} command={part.actions.talk} useCommand={part.actions.useText} api={api} useDisabled={saving || usingProposal || readOnly} onUsing={setUsingProposal} onUse={value => updateText(`field:${field.id}`, field.label, value)} />}
          </div>)}
        </section>
        <section className="space-y-4" aria-labelledby={`${inputId}-photos`}>
          <div><h2 id={`${inputId}-photos`} className="font-display text-lg font-semibold">Photos</h2><p className="mt-1 text-sm leading-6 text-muted-foreground">Selected photos are numbered in the order this app will use.</p></div>
          {app.formatAdvice && <p className="rounded-lg bg-muted/40 p-3 text-sm leading-6">{app.formatAdvice}</p>}
          <div className="grid grid-cols-2 gap-3">
            {part.files.map(file => {
              const order = selected.get(file.id), checked = order !== undefined;
              return <div key={file.id} className={cn("relative overflow-hidden rounded-xl border", checked && "border-primary ring-1 ring-primary")}>
                <button type="button" className="block w-full text-left" disabled={photoControlsDisabled} aria-pressed={checked} aria-label={`${checked ? "Deselect" : "Select"} ${file.title}`} onClick={() => togglePhoto(file.id)}>
                  {file.preview ? <img src={file.preview} alt={file.title} className="aspect-[4/5] w-full object-cover" /> : <div className="flex aspect-[4/5] items-center justify-center bg-muted text-sm text-muted-foreground">{file.title}</div>}
                  <span className="absolute left-2 top-2 flex size-7 items-center justify-center rounded-full border bg-background text-xs font-semibold shadow-sm">{checked ? <><Check className="h-3.5 w-3.5" /><span className="sr-only">Selected {order}</span></> : ""}</span>
                  {checked && <span className="absolute right-2 top-2 flex size-7 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground" aria-label={`Order ${order}`}>{order}</span>}
                </button>
                <div className="grid grid-cols-2 border-t bg-background p-1">
                  {checked && <>
                    <Button type="button" size="icon" variant="ghost" className="size-11 justify-self-center" disabled={photoControlsDisabled || order === 1} aria-label={`Move ${file.title} earlier`} onClick={() => movePhoto(file.id, -1)}><ChevronLeft className="h-4 w-4" /></Button>
                    <Button type="button" size="icon" variant="ghost" className="size-11 justify-self-center" disabled={photoControlsDisabled || order === photos.length} aria-label={`Move ${file.title} later`} onClick={() => movePhoto(file.id, 1)}><ChevronRight className="h-4 w-4" /></Button>
                  </>}
                  <Button asChild size="sm" variant="ghost" className="col-span-2 min-h-11">
                    <a href={file.download} aria-label={`Download ${file.title}`}><Download className="mr-2 h-4 w-4" aria-hidden="true" />Download</a>
                  </Button>
                </div>
              </div>;
            })}
          </div>
          {part.uploads[0] && <><input ref={fileInput} className="sr-only" type="file" accept="image/*" disabled={photoControlsDisabled} onChange={event => void upload(event.target.files?.[0])} />
            <Button type="button" variant="outline" className="min-h-11" disabled={photoControlsDisabled || uploading} onClick={() => fileInput.current?.click()}>{uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}{uploading ? "Adding photo…" : "Upload another photo"}</Button></>}
        </section>
        <AlertDialog>
          <AlertDialogTrigger asChild><Button type="button" variant="ghost" className="min-h-11 text-destructive" disabled={!part.actions.remove}><Trash2 className="mr-2 h-4 w-4" />Remove app</Button></AlertDialogTrigger>
          <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Remove {app.name}?</AlertDialogTitle><AlertDialogDescription>The app will leave this list. You can undo right after removing it.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Keep app</AlertDialogCancel><AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => void remove()}>Remove app</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
        </AlertDialog>
      </div>
      <div className="shrink-0 border-t bg-background px-4 py-3">
        {(conflicts.length > 0 || photoConflict) && <div role="alert" className="mb-3 max-h-48 space-y-3 overflow-y-auto text-sm">
          <p>Save is paused. Review the changes made while you were editing.</p>
          {conflicts.map(([key, draft]) => {
            const current = currentValue(key);
            return <div key={key} className="space-y-2">
              <p className="font-semibold">{draft.label}</p>
              <dl className="grid grid-cols-2 gap-2 break-words">
                <div><dt>Current value</dt><dd className="whitespace-pre-wrap">{current === undefined ? "(field removed)" : current || "(empty)"}</dd></div>
                <div><dt>Your draft</dt><dd className="whitespace-pre-wrap">{draft.value || "(empty)"}</dd></div>
              </dl>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => resolveConflict(key, draft)}>Use current value</Button>
                {current !== undefined && <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => resolveConflict(key, draft, current)}>Keep my draft</Button>}
              </div>
            </div>;
          })}
          {photoConflict && <div className="space-y-2">
            <p className="font-semibold">Photo selection</p>
            <dl className="grid grid-cols-2 gap-2 break-words">
              <div><dt>Current photos</dt><dd>{photoSelection.saved.map(id => part.files.find(file => file.id === id)?.title).join(", ") || "(none)"}</dd></div>
              <div><dt>Your photos</dt><dd>{photos.map(id => part.files.find(file => file.id === id)?.title).join(", ") || "(none)"}</dd></div>
            </dl>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setPhotos(() => photoSelection.saved)}>Use current photos</Button>
              <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setPhotoSelection(current => ({ ...current, base: undefined }))}>Keep my photo selection</Button>
            </div>
          </div>}
        </div>}
        {problem && <p role="alert" className="mb-2 text-sm text-destructive">{problem}</p>}
        {feedback && <p role="status" className="mb-2 text-sm text-muted-foreground">{feedback}</p>}
        {readOnly
          ? <p className="text-sm leading-6 text-muted-foreground">This add-on cannot save app changes from the notebook yet.</p>
          : <Button type="button" className="min-h-11 w-full" disabled={!dirty || conflicts.length > 0 || photoConflict || !name.trim() || invalidWebsite || saving || usingProposal} onClick={() => void save()}>{saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Save {name || "app"}</Button>}
      </div>
    </SheetContent>
  </Sheet>;
}

export function AddonAppBoard({ part: raw, api }: { part: Part; api: Api }) {
  const part = raw as BoardPart;
  const [sections, setSections] = useState(part.sections);
  const [info, setInfo] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState("");
  const [activeId, setActiveId] = useState<string>();
  const [overlayWidth, setOverlayWidth] = useState<number>();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const signature = JSON.stringify(part.sections);
  useEffect(() => setSections(part.sections), [signature]); // eslint-disable-line react-hooks/exhaustive-deps
  const app = useMemo(() => part.sections.flatMap(section => section.apps).find(item => item.id === editing), [editing, part.sections]);
  const activeApp = useMemo(() => sections.flatMap(section => section.apps).find(item => item.id === activeId), [activeId, sections]);
  const start = (event: DragStartEvent) => {
    setActiveId(String(event.active.id));
    setOverlayWidth(event.active.rect.current.initial?.width);
    setProblem("");
  };
  const cancel = (_event?: DragCancelEvent) => { setActiveId(undefined); setOverlayWidth(undefined); };
  const move = async (event: DragEndEvent) => {
    setActiveId(undefined); setOverlayWidth(undefined);
    const id = String(event.active.id), over = event.over;
    if (!over || !part.actions.move) return;
    const sourceSection = sections.find(section => section.apps.some(app => app.id === id));
    if (!sourceSection) return;
    const targetApp = sections.flatMap(section => section.apps.map((app, index) => ({ app, section, index }))).find(row => row.app.id === String(over.id) && row.app.id !== id);
    const targetSection = targetApp?.section ?? sections.find(section => `section:${section.id}` === String(over.id));
    if (!targetSection) return;
    const sourceIndex = sourceSection.apps.findIndex(app => app.id === id);
    const targetIndex = targetApp?.index ?? targetSection.apps.length;
    if (sourceSection.id === targetSection.id && sourceIndex === targetIndex) return;
    const before = sections;
    const moved = sourceSection.apps[sourceIndex];
    const finalIndex = sourceSection.id === targetSection.id
      ? Math.max(0, Math.min(targetIndex, sourceSection.apps.length - 1))
      : Math.max(0, Math.min(targetIndex, targetSection.apps.length));
    setSections(current => sourceSection.id === targetSection.id
      ? current.map(section => section.id === sourceSection.id ? { ...section, apps: arrayMove(section.apps, sourceIndex, finalIndex) } : section)
      : current.map(section => {
        if (section.id === sourceSection.id) return { ...section, apps: section.apps.filter(item => item.id !== id) };
        if (section.id !== targetSection.id) return section;
        const apps = [...section.apps]; apps.splice(finalIndex, 0, moved); return { ...section, apps };
      }));
    setProblem("");
    try {
      const answer = await api.actLegacy(part.id!, part.actions.move, { app: id, section: targetSection.id, index: String(finalIndex) });
      const failed = actionProblem(answer);
      if (failed) throw new Error(failed);
    } catch (error) { setSections(before); setProblem(error instanceof Error ? error.message : "That app could not be moved."); }
  };
  const add = async () => {
    if (!name.trim()) { setProblem("Enter an app name."); return; }
    if (!part.actions.add || adding) return;
    setAdding(true); setProblem("");
    try {
      const answer = await api.actLegacy(part.id!, part.actions.add, { name: name.trim(), url: url.trim() });
      const failed = actionProblem(answer);
      if (failed) throw new Error(failed);
      setName(""); setUrl("");
      toast.success(`${name.trim()} added`);
    } catch (error) { setProblem(error instanceof Error ? error.message : "That app could not be added."); }
    finally { setAdding(false); }
  };
  return <div className="space-y-6">
    {part.instruction && <p className="max-w-[65ch] text-base leading-7 text-muted-foreground">{part.instruction}</p>}
    <form className="grid gap-3 rounded-xl border bg-muted/20 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end sm:p-4" onSubmit={event => { event.preventDefault(); void add(); }}>
      <div className="space-y-2"><Label htmlFor={`${part.id}-new-name`}>App name</Label><Input id={`${part.id}-new-name`} className="min-h-11" value={name} onChange={event => { setName(event.target.value); setProblem(""); }} placeholder="Name" /></div>
      <div className="space-y-2"><Label htmlFor={`${part.id}-new-url`}>Website</Label><Input id={`${part.id}-new-url`} className="min-h-11" type="url" inputMode="url" value={url} onChange={event => { setUrl(event.target.value); setProblem(""); }} placeholder="https://" /></div>
      <Button type="submit" className="min-h-11" disabled={!part.actions.add || adding}>{adding ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}Add app</Button>
    </form>
    {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
    <DndContext sensors={sensors} collisionDetection={appCollisionDetection} onDragStart={start} onDragCancel={cancel} onDragEnd={event => void move(event)}>
      <div className="space-y-5">{sections.map(section => <Section key={section.id} section={section} info={info} setInfo={setInfo} edit={setEditing} assistantName={part.assistantName} />)}</div>
      <DragOverlay dropAnimation={null} zIndex={60}>
        {activeApp ? <div style={{ width: overlayWidth }} aria-hidden="true"><AppRow app={activeApp} assistantName={part.assistantName} overlay /></div> : null}
      </DragOverlay>
    </DndContext>
    {app && <AppEditor key={app.id} app={app} part={part} api={api} open onOpenChange={open => { if (!open) setEditing(undefined); }} />}
  </div>;
}
