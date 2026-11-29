import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import { SEOHead } from "@/components/SEOHead";
import { Skeleton } from "@/components/ui/skeleton";
import { AddonPart, type AddonEditor, type Api, type Part } from "@/components/addons/AddonParts";
import { type PageDrafts, useAddonDrafts, useAddonProposalState } from "@/components/addons/AddonDrafts";
import { AddonChatDock } from "@/components/addons/AddonChatDock";
import { useAddonWalk } from "@/components/addons/AddonWalk";
import { Button } from "@/components/ui/button";
import { askAddon, fieldProposal, type AddonFieldValue, type AddonProposal, type ProposalFailure } from "@/lib/addon-chat";
import { NOTE_AUTOSAVE_MS } from "@/lib/autosave";
import { ADDONS_CHANGED, ADDON_REFRESH_MS, addonPagePath, useAddonCatalog } from "@/lib/addon-pages";

// An add-on's page in the notebook (/dashboard/addons/<id>/<page>; core/addon-notebook.mjs, #1182).
// The add-on says what is on it as data; the notebook draws it with its own components.
type Page = { id: string; title: string; intro?: string; parts: Part[] };
const isBound = (part: Part) => part.kind === "text" || part.kind === "list";
const partKey = (part: Part, index: number) => JSON.stringify([part.kind, part.id || index]);
const toApi = (id: string) => `/api/addons/${id}`;

async function send(route: string, body?: unknown) {
  const r = await fetch(route, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok, data };
}

export default function AddonPage() {
  const { id = "", page } = useParams();
  return <AddonPageContent key={JSON.stringify([id, page])} id={id} pageId={page} />;
}

function AddonPageContent({ id, pageId }: { id: string; pageId?: string }) {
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
        showPage(r.data);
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
    act: async (part, input) => {
      const r = await send(`${toApi(id)}/action`, { page: pageId, part, input });
      if (!r.ok) throw new Error(r.data.error || "That did not work.");
      refresh();
      return r.data;
    },
    job: async (job) => { const r = await send(`${toApi(id)}/job/${encodeURIComponent(job)}`); if (!r.ok) throw new Error(r.data.error || "That did not work."); if (r.data.state !== "working") refresh(); return r.data; },
  }), [id, pageId, refresh]);

  const reloadSaved = useCallback(async () => {
    const response = await send(`${toApi(id)}/pages/${pageId}`);
    if (!response.ok) throw new Error("Saved. Reload this page to see the new values.");
    showPage(response.data);
    refresh();
  }, [id, pageId, refresh, showPage]);
  const help = usePageHelp(id, pageId ?? "", !removed && !error ? page : null, reloadSaved);
  const [search, setSearch] = useSearchParams();
  const walk = useAddonWalk({
    parts: !removed && !error ? page?.parts : undefined,
    asked: search.get("guide") === "1",
    focus: (field) => help.field(field).focus(),
    draft: help.draft,
    stopped: () => { if (search.has("guide")) setSearch((params) => { params.delete("guide"); return params; }, { replace: true }); },
  });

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
          {!error && walk.controls}
          {!error && page.parts.length === 0 && !page.intro && <p className="text-muted-foreground">This add-on has nothing to show on this page yet.</p>}
          {[...parts, ...omitted].map(([key, part]) => error && !isBound(part) ? null
            : <AddonPart key={key} part={part} api={api} hidden={omitted.has(key)} drafts={drafts} draftKey={key} help={isBound(part) && part.id && !omitted.has(key) ? help.field(part.id) : undefined} />)}
          {help.controls}
        </>)}
    </div>
  );
  return page
    ? <AddonChatDock chat={{ ...help.chat, command: walk.command, notice: walk.notice }} title={page.title} visibility={help.visibility} openRequest={walk.openRequest}>{content}</AddonChatDock>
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

  const requestDraft = async (field: string): Promise<string | undefined> => {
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
      return result.reply;
    } catch (error) {
      showProblem(error);
    } finally {
      setRequesting(false);
    }
  };

  const save = async () => {
    if (!draft?.checked || !proposals.beginSave()) return;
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
    } catch (error) {
      showProblem(error);
    } finally {
      proposals.endSave();
    }
  };

  const field = (id: string) => {
    if (!registers.current.has(id)) registers.current.set(id, editor => {
      editors.current.set(id, editor);
      return () => { if (editors.current.get(id) === editor) editors.current.delete(id); };
    });
    const part = eligible.has(id) ? draft?.proposal.fields.find(item => item.id === id) : undefined;
    return {
      focus: () => { active.current = id; },
      register: registers.current.get(id)!,
      request: eligible.has(id) ? () => void requestDraft(id) : undefined,
      busy: busy || requesting,
      overlay: part && draft ? {
        value: part.explicit ? draft.values[id] : part.value,
        editable: part.explicit && !saving,
        edit: (value: AddonFieldValue) => { if (part.explicit && !saving) proposals.edit(id, value); },
      } : undefined,
    };
  };

  return {
    field, visibility, chat: { addon, page: pageId, prepare },
    draft: (id: string) => eligible.has(id) ? requestDraft(id) : Promise.resolve(undefined),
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
