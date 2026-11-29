import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Part } from "./AddonParts";

// Godspeed leads the person through an add-on page, field by field (#1184). The walk only moves the
// focus and asks the page's field help for a draft (ticket 02's rules: nothing is saved until the
// person saves it). Where it starts comes from the page itself, so nothing extra is stored.
export type WalkField = { id: string; label: string; guide: string; eligible: boolean; filled: boolean; done: boolean };

const NEXT = /^(?:next|fine|ok|okay|weiter|passt)[.!]?$/i;
const SKIP = /^(?:skip|überspringen)[.!]?$/i;
const STOP = /^(?:stop|stopp|beenden)[.!]?$/i;
const fold = (value: unknown) => String(value ?? "").trim().toLowerCase();

export function walkFields(parts: Part[]): WalkField[] {
  const steps = new Map<string, string>();
  for (const part of parts) if (part.kind === "steps") for (const step of part.steps ?? []) steps.set(fold(step?.title), step?.state);
  return parts.filter((part) => (part.kind === "text" || part.kind === "list") && part.id).map((part) => {
    const label = String(part.label || part.title || part.id);
    const filled = part.kind === "text"
      ? fold(part.value) !== ""
      : (Array.isArray(part.items) ? part.items : []).some((item: unknown) => fold(item) !== "");
    const step = steps.get(fold(label)) ?? steps.get(fold(part.title));
    return { id: part.id!, label, guide: String(part.guide || part.hint || ""), eligible: !!part.aiEligible, filled, done: step === undefined || step === "done" };
  });
}

// The first field whose step is not done or that is empty; -1 when the page is finished.
export const walkStart = (fields: WalkField[]) => fields.findIndex((field) => !field.filled || !field.done);

type Walk = { ids: string[]; at: number; finished: boolean };
type Options = {
  parts?: Part[];
  asked: boolean;
  focus: (field: string) => void;
  draft: (field: string) => Promise<string | undefined>;
  stopped: () => void;
};

export function useAddonWalk({ parts, asked, focus, draft, stopped }: Options) {
  const fields = useMemo(() => parts ? walkFields(parts) : [], [parts]);
  const [walk, setWalk] = useState<Walk | null>(null);
  const [notice, setNotice] = useState<{ id: string; text: string }>();
  const [openRequest, setOpenRequest] = useState(0);
  const latest = useRef({ fields, focus, draft, stopped });
  latest.current = { fields, focus, draft, stopped };
  const autoStarted = useRef(false);
  const step = useRef(0);
  const say = useCallback((text: string) => setNotice({ id: crypto.randomUUID(), text }), []);

  const start = useCallback(() => {
    const all = latest.current.fields;
    const at = walkStart(all);
    setWalk({ ids: all.map((field) => field.id), at: at < 0 ? all.length : at, finished: at < 0 });
    setOpenRequest((count) => count + 1);
  }, []);
  const improve = useCallback((id: string) => setWalk({ ids: [id], at: 0, finished: false }), []);
  const advance = useCallback(() => setWalk((current) => current && { ...current, at: Math.min(current.at + 1, current.ids.length) }), []);
  const stop = useCallback(() => {
    step.current++;
    setWalk(null);
    latest.current.stopped();
  }, []);

  useEffect(() => {
    if (!asked || autoStarted.current || !fields.length) return;
    autoStarted.current = true;
    start();
  }, [asked, fields.length, start]);

  useEffect(() => { if (!parts && walk) setWalk(null); }, [parts, walk]);

  const currentId = walk && walk.at < walk.ids.length ? walk.ids[walk.at] : undefined;
  const at = walk?.at;
  useEffect(() => {
    if (currentId === undefined) return;
    const field = latest.current.fields.find((item) => item.id === currentId);
    // A field the add-on no longer shows is passed over.
    if (!field) { advance(); return; }
    const token = ++step.current;
    latest.current.focus(field.id);
    say([field.label + ".", field.guide, field.eligible ? "" : "Godspeed does not see this field, so type it yourself."].filter(Boolean).join(" "));
    if (field.eligible) void latest.current.draft(field.id).then((reply) => { if (reply && step.current === token) say(reply); });
  }, [currentId, at, advance, say]);

  const command = useCallback((text: string) => {
    if (!walk) return undefined;
    const words = text.trim();
    if (NEXT.test(words)) { advance(); return "Next field."; }
    if (SKIP.test(words)) { advance(); return "Skipped. That field stays as it is."; }
    if (STOP.test(words)) { stop(); return "Stopped. The page stays as it is."; }
    return undefined;
  }, [walk, advance, stop]);

  const field = currentId ? fields.find((item) => item.id === currentId) : undefined;
  const controls = !fields.length ? null : !walk
    ? <Button type="button" variant="outline" onClick={start}>Lead me through</Button>
    : <section aria-label="Lead me through" className="space-y-2 rounded border p-3">
      {field && walk ? <>
        <p className="font-medium">Field {walk.at + 1} of {walk.ids.length}: {field.label}</p>
        {field.guide && <p className="break-words text-sm text-muted-foreground">{field.guide}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={advance}>Next</Button>
          <Button type="button" variant="outline" onClick={advance}>Skip</Button>
          <Button type="button" variant="ghost" onClick={stop}>Stop</Button>
        </div>
      </> : <>
        <p>{walk.finished ? "Every field has something in it. Pick one to improve:" : "That was the last field."}</p>
        <div className="flex flex-wrap gap-2">
          {walk.finished && fields.map((item) => <Button key={item.id} type="button" variant="outline" onClick={() => improve(item.id)}>Improve {item.label}</Button>)}
          <Button type="button" variant="ghost" onClick={stop}>{walk.finished ? "Stop" : "Done"}</Button>
        </div>
      </>}
    </section>;

  return { controls, command, notice, openRequest: walk ? openRequest : 0 };
}
