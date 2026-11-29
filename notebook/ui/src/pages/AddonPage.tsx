import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";
import { SEOHead } from "@/components/SEOHead";
import { Skeleton } from "@/components/ui/skeleton";
import { AddonPart, type AddonEditor, type Api, type ListedJob, type Part } from "@/components/addons/AddonParts";
import { type PageDrafts, useAddonDrafts, useAddonProposalState } from "@/components/addons/AddonDrafts";
import { AddonChatDock, openAddonChat } from "@/components/addons/AddonChatDock";
import { Button } from "@/components/ui/button";
import { askAddon, fieldProposal, type AddonFieldValue, type AddonProposal, type ProposalFailure } from "@/lib/addon-chat";
import { NOTE_AUTOSAVE_MS } from "@/lib/autosave";
import { ADDONS_CHANGED, ADDON_REFRESH_MS, addonPagePath, useAddonCatalog } from "@/lib/addon-pages";

import { jobUrl, stopUrl } from "../../../shared/addon-routes.mjs";
import { readActionReply, readAddonPage } from "../../../shared/addon-wire.mjs";

// The add-on declares the page as data. The notebook draws it with its own components.
type Page = { id: string; title: string; intro?: string; chat?: { label: string; prompt?: string }; parts: Part[]; jobs?: ListedJob[] };
const isBound = (part: Part) => part.kind === "text" || part.kind === "list";
const partKey = (part: Part, index: number) => JSON.stringify([part.kind, part.id || index]);
const toApi = (id: string) => `/api/addons/${id}`;

async function send(route: string, body?: unknown) {
  const multipart = body instanceof FormData;
  const r = await fetch(route, {
    method: body === undefined ? "GET" : "POST",
    headers: multipart ? undefined : { "Content-Type": "application/json" },
    body: multipart ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok, data };
}

export default function AddonPage() {
  const { id = "", page } = useParams();
  return <AddonPageContent key={JSON.stringify([id, page])} id={id} pageId={page} />;
}

function AddonPageContent({ id, pageId }: { id: string; pageId?: string }) {
  const location = useLocation();
  const catalog = useAddonCatalog(true);
  const addonDrafts = useAddonDrafts(id);
  const [drafts] = useState(() => {
    const existing = addonDrafts.get(pageId);
    if (existing) return existing;
    const pageDrafts: PageDrafts = new Map();
    addonDrafts.set(pageId, pageDrafts);
    return pageDrafts;
  });
  const [page, setPage] = useState<Page | null>(null);
  const [boundParts, setBoundParts] = useState<Map<string, Part>>(() => new Map());
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const menu = catalog?.menus?.find((m) => m.id === id);
  const first = menu?.pages[0]?.id;
  const removed = catalog !== null && !catalog.installed.includes(id);
  const revision = menu?.revision;
  const refresh = useCallback(() => {
    window.dispatchEvent(new Event(ADDONS_CHANGED));
    setVersion((v) => v + 1);
  }, []);

  const showPage = useCallback((next: Page) => {
    setBoundParts((previous) => {
      const parts = new Map(previous);
      next.parts.forEach((part, index) => {
        if (isBound(part)) parts.set(partKey(part, index), part);
      });
      return parts;
    });
    setPage(next);
    setError("");
  }, []);

  useEffect(() => {
    if (removed) {
      for (const pageDrafts of addonDrafts.values()) pageDrafts.clear();
      setPage(null);
      setBoundParts(new Map());
      setError("");
      return;
    }
    if (!pageId) return;
    let live = true;
    let poll: number | undefined;
    const reload = () => setVersion((v) => v + 1);
    window.addEventListener("focus", reload);
    void send(`${toApi(id)}/pages/${pageId}`).then((r) => {
      if (!live) return;
      if (r.ok) {
        showPage(readAddonPage(r.data));
      } else {
        // The last declaration keeps bound editors and their pending saves mounted.
        setError(r.data.error || "That page is not there.");
      }
    }).catch(() => { if (live) setError("That page could not be loaded."); })
      .finally(() => { if (live) poll = window.setTimeout(reload, ADDON_REFRESH_MS); });
    return () => {
      live = false;
      window.clearTimeout(poll);
      window.removeEventListener("focus", reload);
    };
  }, [id, pageId, version, removed, revision, addonDrafts, showPage]);

  const api: Api = useMemo(() => ({
    save: async (part, value, base, binding, indices) => {
      const r = await send(`${toApi(id)}/field`, { page: pageId, part, value, base, binding, indices });
      if (r.status === 409 && r.data.state === "conflict") return { state: "conflict", current: r.data.current, base: r.data.base };
      if (r.status === 404) throw new Error("This could not be saved. Your draft is still here.");
      if (!r.ok) throw new Error(r.data.error || "This could not be saved.");
      refresh();
      return { state: "saved", value: r.data.value, base: r.data.base, warning: r.data.changed === false ? r.data.message : undefined };
    },
    act: async (scope, input, previous, confirmed) => {
      try {
        const r = await send(`${toApi(id)}/action`, { page: pageId, ...scope, input, previous, confirmed });
        if (!r.ok) throw new Error(r.data.error || "That did not work.");
        return readActionReply(r.data);
      } finally {
        refresh();
      }
    },
    observe: async ({ part, file, fileAction }, job) => {
      const scope = new URLSearchParams({ page: pageId!, part });
      if (file !== undefined) scope.set("file", file);
      if (fileAction !== undefined) scope.set("fileAction", fileAction);
      const r = await send(`${jobUrl(id, job)}?${scope}`);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(r.data.error || "The job could not be read.");
      return readActionReply(r.data, { observation: true });
    },
    stop: async (scope, job) => {
      const r = await send(stopUrl(id, job), { page: pageId, ...scope });
      if (!r.ok) throw new Error(r.data.error || "The job could not be stopped.");
      return readActionReply(r.data, { observation: true });
    },
    upload: async (url, file) => {
      const form = new FormData();
      form.set("file", file);
      const r = await send(url, form);
      if (!r.ok) throw new Error(r.data.error || "That upload did not work.");
      const reply = readActionReply(r.data, { terminal: true });
      if (reply.state === "done") refresh();
      return reply;
    },
    refresh,
  }), [id, pageId, refresh]);

  const reloadSaved = useCallback(async () => {
    const response = await send(`${toApi(id)}/pages/${pageId}`);
    if (!response.ok) throw new Error("Saved. Reload this page to see the new values.");
    showPage(readAddonPage(response.data));
    refresh();
  }, [id, pageId, refresh, showPage]);
  const help = usePageHelp(id, pageId ?? "", !removed && !error ? page : null, reloadSaved);
  useEffect(() => {
    if (!page || !location.hash.startsWith("#addon-part-")) return;
    const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (target) requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
  }, [page, location.hash]);
  // ?guide=1 on the page address starts the walk once, when the page has shown.
  const [query] = useSearchParams();
  const wantsGuide = query.get("guide") === "1";
  const autoStarted = useRef(false);
  const startWalk = help.startWalk;
  useEffect(() => {
    if (wantsGuide && page && !removed && !error && !autoStarted.current) {
      autoStarted.current = true;
      startWalk();
    }
  }, [wantsGuide, page, removed, error, startWalk]);

  if (removed || (!pageId && catalog?.menus && !menu)) return (
    <div className="mx-auto max-w-3xl space-y-2 p-4 sm:p-6">
      <p role="status">This add-on is no longer available.</p>
      <Link className="underline" to="/dashboard">Back to the notebook</Link>
    </div>
  );
  if (!pageId) return first ? <Navigate to={addonPagePath(id, first)} replace /> : <p className="p-6 text-muted-foreground">Looking for this add-on's pages…</p>;
  const parts = new Map(page?.parts.map((part, index) => [partKey(part, index), part]));
  // A declaration may omit a field during recovery. Keep its editor alive until
  // this page closes so its draft, original binding and save state can return.
  const omitted = new Map([...boundParts].filter(([key]) => !parts.has(key)));
  const content = (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <SEOHead title={page?.title || "Add-on"} />
      {error && <p role="alert" className="text-muted-foreground">{error}</p>}
      {!page ? !error && <Skeleton className="h-40 w-full" />
        : (<>
          <h1 className="break-words font-display text-2xl">{page.title}</h1>
          {!error && page.intro && <p className="break-words text-muted-foreground">{page.intro}</p>}
          {!error && page.chat && <Button type="button" variant="outline" onClick={() => openAddonChat(id, pageId!, {
            label: page.chat!.label.replace(/^Talk to Godspeed about\s+/i, ""), prompt: page.chat!.prompt,
          })}>{page.chat.label}</Button>}
          {!error && page.parts.length === 0 && !page.intro && <p className="text-muted-foreground">This add-on has nothing to show on this page yet.</p>}
          {!error && help.walk}
          {[...parts, ...omitted].map(([key, part]) => error && !isBound(part) && !["action", "choice", "files"].includes(part.kind) ? null
            : <AddonPart key={key} part={part} listing={page} api={api} addon={id} hidden={omitted.has(key)} drafts={drafts} draftKey={key} help={isBound(part) && part.id && !omitted.has(key) ? help.field(part.id) : undefined} />)}
          {help.controls}
        </>)}
    </div>
  );
  return page
    ? <AddonChatDock chat={help.chat} title={page.title} visibility={help.visibility}>{content}</AddonChatDock>
    : content;
}

function usePageHelp(addon: string, pageId: string, page: Page | null, reloadSaved: () => Promise<void>) {
  const proposals = useAddonProposalState(addon, pageId);
  const snapshot = useSyncExternalStore(proposals.subscribe, proposals.getSnapshot);
  const eligible = new Map(page?.parts.flatMap(part =>
    isBound(part) && part.id && part.aiEligible ? [[part.id, part.binding] as const] : [],
  ));
  const bound = new Set(page?.parts.filter(isBound).map(part => part.id));
  const visible = new Map(page?.parts.flatMap(part =>
    isBound(part) && part.id && (part.aiVisible ?? part.aiEligible) ? [[part.id, part.binding] as const] : [],
  ));
  const visibility = JSON.stringify([...visible].sort(([a], [b]) => a.localeCompare(b)));
  const current = useRef({ eligible, visibility, bound });
  current.current = { eligible, visibility, bound };
  const allowed = (proposal: AddonProposal) => proposal.fields.every(field => current.current.eligible.has(field.id));
  const canReview = (proposal: AddonProposal) => page && proposal.fields.every(field =>
    !bound.has(field.id) || eligible.has(field.id),
  );
  const draft = snapshot.draft && canReview(snapshot.draft.proposal) ? snapshot.draft : undefined;
  const waiting = snapshot.waiting?.find(allowed);
  const editors = useRef(new Map<string, AddonEditor>());
  const registers = useRef(new Map<string, (editor: AddonEditor) => () => void>());
  const active = useRef<string>(undefined);
  const live = useRef(false);
  const turn = useRef(0);
  const busy = !!snapshot.operation;
  const saving = snapshot.operation === "saving";
  const [requesting, setRequesting] = useState(false);
  const [status, setStatus] = useState("");
  const [problem, setProblem] = useState("");
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const check = useCallback((recover = false) => {
    const sent = proposals.getSnapshot().draft;
    if (!sent || (sent.checked && !recover) ||
        !sent.proposal.fields.every(field => current.current.eligible.has(field.id))) return Promise.resolve();
    return proposals.runCheck(async () => {
      setProblem("");
      setExpired(false);
      const result = await fieldProposal(addon, pageId, {
        operation: "prepare", id: sent.proposal.id, values: sent.values,
        ...(recover ? { previous: sent.proposal } : {}),
      });
      if (result.state === "ready") proposals.checked(sent, result.proposal);
      else throw new ProposalError(result.state, result.error);
    });
  }, [addon, pageId, proposals]);

  const showProblem = useCallback((error: unknown) => {
    setProblem(error instanceof Error ? error.message : "That did not work. Please try again.");
    setExpired(error instanceof ProposalError && error.state === "expired");
  }, []);

  useEffect(() => {
    if (!draft || draft.checked) return;
    const timer = window.setTimeout(() => void check().catch(showProblem), NOTE_AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, check, showProblem]);

  const prepare = async (field = active.current, drafting = false) => {
    if (proposals.getSnapshot().operation === "saving") throw new Error("Wait until the draft is saved.");
    const request = ++turn.current;
    const scope = current.current.visibility;
    const seen = [...editors.current].filter(([id]) => visible.has(id))
      .map(([, editor]) => ({ editor, version: editor.version() }));
    await Promise.all(seen.map(({ editor }) => editor.settle()));
    if (!drafting && draft) await check().catch(error => {
      showProblem(error);
      throw error;
    });
    const before = proposals.getSnapshot();
    const pending = before.draft;
    if (!drafting && draft && (!pending?.checked || !allowed(pending.proposal))) {
      throw new Error("Prepare your current draft before discussing it.");
    }
    const proposal_id = !drafting && pending?.checked && allowed(pending.proposal) ? pending.proposal.id : undefined;
    if (!live.current || current.current.visibility !== scope) throw new Error("The page changed. Please try again.");
    return {
      field: current.current.bound.has(field) ? field : undefined, proposal_id,
      onDraftUnavailable: () => {
        if (live.current && proposal_id && proposals.getSnapshot().draft?.proposal.id === proposal_id) setExpired(true);
      },
      receive: (proposal: AddonProposal) => {
        if (live.current && (current.current.visibility !== scope || !allowed(proposal))) return;
        proposals.receive(proposal, live.current && proposals.getSnapshot().operation !== "saving" && turn.current === request &&
          proposals.getSnapshot() === before && seen.every(({ editor, version }) => editor.version() === version), proposal_id);
      },
    };
  };

  const requestDraft = async (field: string) => {
    if (!current.current.eligible.has(field)) return;
    active.current = field;
    setRequesting(true);
    setProblem("");
    setStatus("");
    try {
      const context = await prepare(field, true);
      const result = await askAddon({ addon, page: pageId, field, draft: true }, crypto.randomUUID());
      if (result.proposal) context.receive(result.proposal);
      setStatus(result.reply);
    } catch (error) {
      showProblem(error);
    } finally {
      setRequesting(false);
    }
  };

  const save = async (): Promise<boolean> => {
    if (!draft?.checked || !proposals.beginSave()) return false;
    setProblem("");
    setStatus("");
    try {
      const result = await fieldProposal(addon, pageId, { operation: "accept", token: draft.proposal.token });
      if (result.state !== "saved") {
        if (result.state === "prepare") proposals.needsCheck();
        throw new ProposalError(result.state, result.error);
      }
      setStatus(result.warnings.join(" ") || "Draft saved.");
      try { await reloadSaved(); } finally { proposals.undo(); }
      return true;
    } catch (error) {
      showProblem(error);
      return false;
    } finally {
      proposals.endSave();
    }
  };

  // The guided walk: one field at a time, in page order. Nothing here writes a field;
  // a draft is saved only by "Save draft and next" or "Save draft", which the person presses.
  const [walk, setWalk] = useState<{ order: string[]; index: number; run: number } | null>(null);
  const walked = useRef("");
  const fieldParts = page?.parts.filter(part => isBound(part) && part.id && part.aiEligible) ?? [];
  const labelOf = (part: Part) => String(part.label ?? part.title ?? "");
  const partOf = (id: string) => fieldParts.find(part => part.id === id);
  const startIndex = () => {
    const done = new Map(page?.parts.flatMap(part => part.kind === "steps"
      ? (part.steps ?? []).map((step: { title: string; state: string }) => [String(step.title).trim().toLowerCase(), step.state === "done"] as const) : []));
    const empty = (value: unknown) => Array.isArray(value) ? value.every(item => !String(item).trim()) : !String(value ?? "").trim();
    return fieldParts.findIndex(part => empty(part.value ?? part.items) || done.get(labelOf(part).trim().toLowerCase()) === false);
  };
  const startWalk = useCallback(() => {
    const ids = [...current.current.eligible.keys()];
    if (!ids.length) return;
    setWalk(previous => previous ?? { order: ids, index: -2, run: Date.now() });
  }, []);
  // index -2 means "not placed yet": place it at the first field not done or empty.
  useEffect(() => {
    if (walk && walk.index === -2 && page) {
      const index = startIndex();
      setWalk({ ...walk, index: index < 0 ? -1 : index });
    }
  });
  const walkField = walk && walk.index >= 0 ? walk.order[walk.index] : undefined;
  useEffect(() => {
    const key = walk && walkField ? walk.run + ":" + walkField : "";
    if (!key || walked.current === key) return;
    walked.current = key;
    void requestDraft(walkField!);
  });
  const moveWalk = (to: number) => {
    walked.current = "";
    setWalk(previous => previous ? { ...previous, index: to } : previous);
  };
  const advance = () => {
    if (!walk) return;
    if (walk.index + 1 >= walk.order.length) { setWalk(null); setStatus("That was the last field. Your page is as you left it."); }
    else moveWalk(walk.index + 1);
  };
  const walkPanel = walk && walk.index !== -2 ? (() => {
    const part = walkField ? partOf(walkField) : undefined;
    const guide = String(part?.guide ?? "").split(/(?<=[.!?])\s+/).slice(0, 2).join(" ");
    return <section aria-label="Guided walk" className="space-y-2 rounded border border-primary/40 p-3">
      {part ? <>
        <p className="font-medium">Step {walk.index + 1} of {walk.order.length}: {labelOf(part)}</p>
        <p>{guide || "Let's fill in " + labelOf(part) + "."}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy || requesting || (!!draft && !draft.checked)} onClick={() => {
            if (draft?.checked) void save().then(saved => { if (saved) advance(); });
            else advance();
          }}>{draft?.checked ? "Save draft and next" : "Next"}</Button>
          <Button type="button" variant="outline" disabled={busy || requesting || saving} onClick={() => { if (draft) proposals.undo(); setProblem(""); advance(); }}>Skip</Button>
          <Button type="button" variant="outline" onClick={() => { walked.current = ""; setWalk(null); }}>Stop</Button>
        </div></>
        : <>
          <p>Everything here is filled in. Pick a field to improve.</p>
          <div className="flex flex-wrap gap-2">
            {fieldParts.map(item => <Button key={item.id} type="button" variant="outline" onClick={() => moveWalk(walk.order.indexOf(item.id!))}>{labelOf(item)}</Button>)}
            <Button type="button" variant="outline" onClick={() => setWalk(null)}>Stop</Button>
          </div></>}
    </section>;
  })() : null;

  const field = (id: string) => {
    if (!registers.current.has(id)) registers.current.set(id, editor => {
      editors.current.set(id, editor);
      return () => { if (editors.current.get(id) === editor) editors.current.delete(id); };
    });
    const part = eligible.has(id) ? draft?.proposal.fields.find(item => item.id === id) : undefined;
    return {
      focus: () => { active.current = id; },
      register: registers.current.get(id)!,
      request: eligible.has(id) ? () => {
        active.current = id;
        const label = labelOf(partOf(id) ?? { kind: "text", id, label: id });
        openAddonChat(addon, pageId, {
          field: id, label,
          prompt: `Draft ${label} with me. Ask me what you need, then show one result I can save here.`,
        });
      } : undefined,
      busy: busy || requesting,
      overlay: part && draft ? {
        value: part.explicit ? draft.values[id] : part.value,
        editable: part.explicit && !saving,
        edit: (value: AddonFieldValue) => { if (part.explicit && !saving) proposals.edit(id, value); },
      } : undefined,
    };
  };

  return {
    field, visibility, chat: { addon, page: pageId, prepare, focus: (field?: string) => { active.current = field; } }, startWalk, walk: <>
      {!walk && fieldParts.length > 0 && <Button type="button" variant="outline" disabled={busy || requesting} onClick={startWalk}>Lead me through</Button>}
      {walkPanel}
    </>,
    controls: <>
      {status && <p role="status">{status}</p>}
      {problem && <p role="alert">{problem}</p>}
      {waiting && draft && <p>Another draft is ready. Save or undo the current draft to review it.</p>}
      {waiting && !draft && snapshot.draft && <Button type="button" variant="outline" disabled={busy}
        onClick={() => proposals.undo()}>Discard unavailable draft</Button>}
      {waiting && !snapshot.draft && <Button type="button" variant="outline" disabled={busy} onClick={() => {
        proposals.reviewWaiting(waiting); setProblem(""); setExpired(false);
      }}>Review later draft</Button>}
      {draft && <section aria-label="Review Godspeed’s draft" className="space-y-2 rounded border p-3">
        <p>{draft.proposal.fields.length === 1
          ? `Godspeed’s result for ${draft.proposal.fields[0].label}. It is not saved yet.`
          : "Godspeed’s result is not saved yet."}</p>
        {draft.proposal.fields.length > 1 && <><p>Saving changes these fields together.</p>
          <dl className="space-y-2">{draft.proposal.fields.map(part => <div key={part.id}>
            <dt className="font-medium">{part.label}</dt>
            <dd className="whitespace-pre-wrap">{eligible.has(part.id)
              ? formatValue(part.explicit && !draft.checked ? draft.values[part.id] : part.value)
              : "This field is no longer available."}</dd>
          </div>)}</dl></>}
        {busy && <p role="status">{saving ? "Saving draft…" : "Checking draft…"}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={saving} onClick={() => {
            proposals.undo(); setProblem(""); setStatus(""); setExpired(false);
          }}>Undo</Button>
          {expired ? <Button type="button" disabled={busy} onClick={() => void check(true).catch(showProblem)}>Prepare again</Button>
            : <Button type="button" disabled={busy || !draft.checked} onClick={() => void save()}>Save draft</Button>}
        </div>
      </section>}
    </>,
  };
}

function formatValue(value: AddonFieldValue) {
  return Array.isArray(value) ? value.join("\n") : value;
}

class ProposalError extends Error {
  constructor(readonly state: ProposalFailure, message: string) { super(message); }
}
