import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";
import { SEOHead } from "@/components/SEOHead";
import { Skeleton } from "@/components/ui/skeleton";
import { AddonPart, fieldLabel, type AddonEditor, type Api, type Part } from "@/components/addons/AddonParts";
import { type PageDrafts, useAddonDrafts, useAddonPresentation, useAddonProposalState } from "@/components/addons/AddonDrafts";
import type { Draft } from "@/components/addons/AddonProposalState";
import type { AddonChatContext, AddonChatTarget } from "@/components/chat/GlobalAIChatFAB";
import { AddonChatDock, openAddonChat } from "@/components/addons/AddonChatDock";
import { Button } from "@/components/ui/button";
import { askAddon, fieldProposal, type AddonReply, type AddonFieldValue, type AddonProposal, type AddonTurnContext, type ProposalFailure } from "@/lib/addon-chat";
import { NOTE_AUTOSAVE_MS } from "@/lib/autosave";
import { ADDONS_CHANGED, ADDON_REFRESH_MS, addonPagePath, useAddonCatalog } from "@/lib/addon-pages";

import { answerUrl, jobUrl, stopUrl, JOB_SCOPE_FIELDS } from "../../../shared/addon-routes.mjs";
import { KEEP_CURRENT, PREPARE_AGAIN } from "../../../shared/addon-proposal.ts";
import { readActionReply } from "../../../shared/addon-wire.mjs";
import { readAddonPage, type AddonPageModel as Page } from "../../../shared/addon-page.mts";

const pageTopic = (label: string) => label.replace(/^Talk to Godspeed about\s+/i, "");
const isBound = (part: Part) => part.kind === "text" || part.kind === "list";
const partKey = (part: Part, index: number) => JSON.stringify([part.kind, part.id || index]);
const toApi = (id: string) => `/api/addons/${id}`;

async function send(route: string, body?: unknown) {
  const multipart = body instanceof FormData;
  const text = multipart || body === undefined ? undefined : JSON.stringify(body);
  const r = await fetch(route, {
    // A small field save may outlive a tab that is closing.
    keepalive: route.endsWith("/field") && text !== undefined && text.length < 30000 ? true : undefined,
    method: body === undefined ? "GET" : "POST",
    headers: multipart ? undefined : { "Content-Type": "application/json" },
    body: multipart ? body : text,
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok, data };
}

export default function AddonPage() {
  const { id = "", page } = useParams();
  return <AddonPageContent key={JSON.stringify([id, page])} id={id} pageId={page} />;
}

function AddonPageContent({ id, pageId }: { id: string; pageId?: string }) {
  const { key: navigationKey, hash } = useLocation();
  const anchorNavigation = useRef({ key: navigationKey, scrolled: false });
  const catalog = useAddonCatalog(true);
  const addonDrafts = useAddonDrafts(id);
  const { state: presentation, pages: presentations } = useAddonPresentation(id, pageId ?? "");
  const [drafts] = useState(() => {
    const existing = addonDrafts.get(pageId);
    if (existing) return existing;
    const pageDrafts: PageDrafts = new Map();
    addonDrafts.set(pageId, pageDrafts);
    return pageDrafts;
  });
  const [page, setPage] = useState<Page | null>(null);
  const [boundParts, setBoundParts] = useState<Map<string, Part>>(() => new Map());
  const [failure, setFailure] = useState<{ message: string; missing: boolean }>();
  const error = failure?.message;
  const missingPage = failure?.missing;
  const detailRequest = useRef(0);
  const conclusiveDetail = useRef(0);
  const temporaryDetail = useRef(0);
  const canReadDetail = useRef(false);
  const savedRefreshPending = useRef(false);
  const [refreshWarning, setRefreshWarning] = useState(false);
  const [version, setVersion] = useState(0);
  const menu = catalog?.menus?.find((m) => m.id === id);
  const first = menu?.pages[0]?.id;
  const removed = catalog !== null && !catalog.installed.includes(id);
  // An add-on this page showed and that then went is "no longer available"; one that was never added says where to add it.
  const wasInstalled = useRef(false);
  if ((catalog !== null && catalog.installed.includes(id)) || page !== null) wasInstalled.current = true;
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
    setFailure(undefined);
    setRefreshWarning(false);
    savedRefreshPending.current = false;
  }, []);

  useEffect(() => {
    canReadDetail.current = !removed;
    if (removed) {
      for (const pageDrafts of addonDrafts.values()) pageDrafts.clear();
      for (const { chats, actions } of presentations.values()) { chats.clear(); actions.clear(); }
      setPage(null);
      setBoundParts(new Map());
      setFailure(undefined);
    }
    return () => {
      canReadDetail.current = false;
      conclusiveDetail.current = ++detailRequest.current;
    };
  }, [removed, addonDrafts, presentations]);

  const readDetail = useCallback(async () => {
    if (!pageId || !canReadDetail.current) return;
    const request = ++detailRequest.current;
    const response = await send(`${toApi(id)}/pages/${pageId}`).catch(() => undefined);
    if (request <= conclusiveDetail.current) return;
    const missing = response?.status === 404 && response.data?.pageRemoved === true;
    let next: Page | undefined;
    if (response?.ok) {
      try { next = readAddonPage(response.data); } catch { /* Keep the last good declaration. */ }
    }
    if (next || missing) {
      conclusiveDetail.current = request;
      if (missing) {
        savedRefreshPending.current = false;
        setRefreshWarning(false);
        setFailure({ message: response.data.error || "That page is not there.", missing: true });
      } else if (next) {
        showPage(next);
      }
      return;
    }
    // A failed read cannot outrank a successful declaration or confirmed removal.
    if (request > temporaryDetail.current) {
      temporaryDetail.current = request;
      const message = response?.data?.error || "That page could not be loaded.";
      setFailure(previous => previous?.missing ? previous : { message, missing: false });
      if (savedRefreshPending.current) setRefreshWarning(true);
    }
    return "temporary";
  }, [id, pageId, showPage]);

  useEffect(() => {
    if (removed || !pageId) return;
    let live = true;
    let poll: number | undefined;
    const reload = () => setVersion((v) => v + 1);
    window.addEventListener("focus", reload);
    void readDetail().finally(() => { if (live) poll = window.setTimeout(reload, ADDON_REFRESH_MS); });
    return () => {
      live = false;
      window.clearTimeout(poll);
      window.removeEventListener("focus", reload);
    };
  }, [pageId, version, removed, revision, readDetail]);

  const api: Api = useMemo(() => ({
    save: async (part, value, base, binding, indices) => {
      const r = await send(`${toApi(id)}/field`, { page: pageId, part, value, base, binding, indices });
      if (r.status === 409 && r.data.state === "conflict") return { state: "conflict", current: r.data.current, base: r.data.base };
      // The server says why (the note is gone, the page is gone); the draft stays either way.
      if (r.status === 404) throw new Error(r.data?.error ? `${r.data.error} Your draft is still here.` : "This could not be saved. Your draft is still here.");
      if (!r.ok) throw new Error(r.data.error || "This could not be saved.");
      refresh();
      return { state: "saved", value: r.data.value, base: r.data.base, warning: r.data.changed === false ? r.data.message : undefined };
    },
    actLegacy: async (part, action, input) => {
      const r = await send(`${toApi(id)}/action`, { page: pageId, part, action, input });
      if (!r.ok) throw new Error(r.data.error || "That did not work.");
      refresh();
      return readActionReply(r.data);
    },
    act: async (scope, input, previous, confirmed, action) => {
      try {
        const r = await send(`${toApi(id)}/action`, { page: pageId, ...scope, input, previous, confirmed, action });
        if (!r.ok) throw new Error(r.data.error || "That did not work.");
        return readActionReply(r.data);
      } finally {
        refresh();
      }
    },
    job: async (job) => {
      const r = await send(jobUrl(id, job));
      if (!r.ok) throw new Error(r.data.error || "The job could not be read.");
      return readActionReply(r.data);
    },
    observe: async (jobScope, job) => {
      const scope = new URLSearchParams({ page: pageId! });
      for (const field of JOB_SCOPE_FIELDS) {
        const value = jobScope[field];
        if (value !== undefined) scope.set(field, value);
      }
      const r = await send(`${jobUrl(id, job)}?${scope}`);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(r.data.error || "The job could not be read.");
      return readActionReply(r.data, { observation: true });
    },
    answer: async (scope, job, phase, answer) => {
      const r = await send(answerUrl(id, job), { page: pageId, ...scope, phase, answer });
      if (!r.ok) throw new Error(r.data.error || "The answer could not be saved.");
      return readActionReply(r.data, { observation: true });
    },
    stop: async (scope, job, phase) => {
      const r = await send(stopUrl(id, job), { page: pageId, ...scope, phase });
      if (!r.ok) throw new Error(r.data.error || "The job could not be stopped.");
      return readActionReply(r.data, { observation: true });
    },
    upload: async (url, file, input) => {
      const form = new FormData();
      form.set("file", file);
      for (const [key, value] of Object.entries(input ?? {})) form.set(key, value);
      const r = await send(url, form);
      if (!r.ok) throw new Error(r.data.error || "That upload did not work.");
      const reply = readActionReply(r.data, { terminal: true });
      if (reply.state === "done") refresh();
      return reply;
    },
    refresh,
  }), [id, pageId, refresh]);

  const reloadSaved = useCallback(async () => {
    savedRefreshPending.current = true;
    if (await readDetail() === "temporary" && savedRefreshPending.current) await readDetail();
    window.dispatchEvent(new Event(ADDONS_CHANGED));
  }, [readDetail]);
  const [query] = useSearchParams();
  const wantsGuide = query.get("guide") === "1";
  const help = usePageHelp(id, pageId ?? "", removed || missingPage ? null : page, reloadSaved, wantsGuide, !!error);
  useEffect(() => {
    if (anchorNavigation.current.key !== navigationKey) {
      anchorNavigation.current = { key: navigationKey, scrolled: false };
    }
    const navigation = anchorNavigation.current;
    // A refresh can supply a missing anchor, but it cannot reopen a completed scroll.
    if (navigation.scrolled || !page || !hash.startsWith("#addon-part-")) return;
    let id: string;
    try {
      id = decodeURIComponent(hash.slice(1));
    } catch {
      return;
    }
    const target = document.getElementById(id);
    if (!target || target.hidden) return;
    const frame = requestAnimationFrame(() => {
      if (!target.isConnected || target.hidden) return;
      target.scrollIntoView({ block: "start" });
      navigation.scrolled = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [page, navigationKey, hash]);
  // ?guide=1 on the page address starts the walk once, when the page has shown.

  if (removed || (!pageId && catalog?.menus && !menu)) return (
    <div className="mx-auto max-w-3xl space-y-2 p-4 sm:p-6">
      <p role="status">{removed && !wasInstalled.current
        ? "This add-on is not added to your notebook. Add it in Settings, under Add-ons."
        : "This add-on is no longer available."}</p>
      {removed && !wasInstalled.current && <Link className="underline" to="/dashboard/settings#add-ons">Open Settings, Add-ons</Link>}
      {help.saveFeedback}
      <Link className="underline" to="/dashboard">Back to the notebook</Link>
    </div>
  );
  if (missingPage) return <div className="space-y-2 p-6">
    <p role="alert" className="text-muted-foreground">{error}</p>
    {help.saveFeedback}
  </div>;
  if (!pageId) return first ? <Navigate to={addonPagePath(id, first)} replace /> : <p className="p-6 text-muted-foreground">Looking for this add-on's pages…</p>;
  const parts = new Map(page?.parts.map((part, index) => [partKey(part, index), part]));
  // A declaration may omit a field during recovery. Keep its editor alive until
  // this page closes so its draft, original binding and save state can return.
  const omitted = new Map([...boundParts].filter(([key]) => !parts.has(key)));
  const content = (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <SEOHead title={page?.title || "Add-on"} />
      {error && <p role="alert" className="text-muted-foreground">{error}</p>}
      {refreshWarning && <p role="alert">Saved. Reload this page to see the new values.</p>}
      {!page ? !error && <Skeleton className="h-40 w-full" />
        : (<>
          <h1 className="break-words font-display text-2xl">{page.title}</h1>
          {!error && page.intro && <p className="break-words text-muted-foreground">{page.intro}</p>}
          {!error && page.chat && <Button type="button" variant="outline" onClick={() => openAddonChat(id, pageId!, {
            label: pageTopic(page.chat!.label), prompt: page.chat!.prompt,
          })}>{page.chat.label}</Button>}
          {!error && page.parts.length === 0 && !page.intro && <p className="text-muted-foreground">This add-on has nothing to show on this page yet.</p>}
          {!error && help.walk}
          {[...parts, ...omitted].map(([key, part]) => error && !isBound(part) && !["action", "choice", "files", "app-board"].includes(part.kind) ? null
            : <AddonPart key={key} part={part} listing={page} api={api} addon={id} page={page.id} hidden={omitted.has(key)} drafts={drafts} draftKey={key} actions={presentation.actions} help={isBound(part) && part.id && !omitted.has(key) ? help.field(part.id) : undefined} />)}
          {help.saveFeedback}
          {help.controls}
        </>)}
    </div>
  );
  return page
    ? <AddonChatDock chat={help.chat} transcripts={presentation.chats} title={page.title} visibility={help.visibility} openRequest={help.openRequest}>{content}</AddonChatDock>
    : content;
}

type TurnFeedback = { attempt: symbol; scope: string; waiting?: boolean; error?: string; visit?: object };

function usePageHelp(addon: string, pageId: string, page: Page | null, reloadSaved: () => Promise<void>, wantsGuide: boolean, suspended: boolean) {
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
  const walkEnabled = !!page && page.walk !== false && eligible.size > 0;
  const current = useRef({ eligible, visibility, bound, walkEnabled });
  current.current = { eligible, visibility, bound, walkEnabled };
  const allowed = (proposal: AddonProposal) => proposal.fields.every(field => current.current.eligible.has(field.id));
  const canReview = (proposal: AddonProposal) => page && proposal.fields.every(field =>
    !bound.has(field.id) || eligible.has(field.id),
  );
  const draft = snapshot.draft && canReview(snapshot.draft.proposal) ? snapshot.draft : undefined;
  const waiting = snapshot.waiting?.find(item => allowed(item.proposal));
  const editors = useRef(new Map<string, AddonEditor>());
  const registers = useRef(new Map<string, (editor: AddonEditor) => () => void>());
  const active = useRef<string>();
  const discussion = useRef<AddonChatTarget>();
  const [turnFeedback, setTurnFeedback] = useState<Record<string, TurnFeedback>>({});
  const [stepFeedback, setStepFeedback] = useState<Record<string, TurnFeedback>>({});
  const startTurn = (field?: string, automatic = false, visit?: object) => {
    const update = automatic ? setStepFeedback : setTurnFeedback;
    if (!field || !current.current.eligible.has(field)) return;
    const attempt = Symbol();
    const scope = current.current.visibility;
    update(previous => ({ ...previous, [field]: { attempt, scope, visit, waiting: true } }));
    setConfirmed(previous => previous?.field === field ? undefined : previous);
    let finished = false;
    return (error?: string) => {
      if (finished || !live.current) return;
      finished = true;
      update(previous => previous[field]?.attempt === attempt ? {
        ...previous, [field]: { attempt, scope, visit, error },
      } : previous);
    };
  };
  const live = useRef(false);
  const turn = useRef(0);
  const busy = !!snapshot.operation;
  const saving = snapshot.operation === "saving";
  const [requesting, setRequesting] = useState(false);
  const [openRequest, setOpenRequest] = useState(0);
  const [notice, setNotice] = useState<NonNullable<AddonChatContext["notice"]> & { visibility: string }>();
  const [activeQuestion, setActiveQuestion] = useState<string>();
  const walkStep = useRef<{ field: string; question?: string; proposals: Set<string>; edited: Set<string> }>();
  const say = (text: string, walkQuestion?: string) =>
    setNotice({ id: crypto.randomUUID(), message: { role: "assistant", content: text, walkQuestion }, visibility: current.current.visibility });
  const [status, setStatus] = useState("");
  const [saveWarning, setSaveWarning] = useState("");
  const [failure, setFailure] = useState<{ identity: symbol; message: string }>();
  const [confirmed, setConfirmed] = useState<{ field?: string; message: string }>();
  const expiry = !!draft?.expired;
  const ownerOf = (item: Draft) => {
    const explicit = item.proposal.fields.filter(field => field.explicit);
    return explicit.length === 1 && eligible.has(explicit[0].id) ? explicit[0].id : undefined;
  };
  const owner = draft && ownerOf(draft);
  const showProblem = useCallback((sent: Draft, error: unknown) => {
    const expired = error instanceof ProposalError && error.state === "expired";
    if (expired) proposals.expire(sent);
    if (!live.current || proposals.getSnapshot().draft?.identity !== sent.identity) return;
    setFailure({
      identity: sent.identity,
      message: expired ? "" : error instanceof Error ? error.message : "That did not work. Please try again.",
    });
  }, [proposals]);

  const discardStep = useCallback((step: NonNullable<typeof walkStep.current>) => {
    proposals.discard(new Set([...step.proposals].filter(id => !step.edited.has(id))));
  }, [proposals]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      // End the visit's walk while leaving its drafts in the page's proposal state.
      walkStep.current = undefined;
    };
  }, []);

  const check = useCallback((sent: Draft, recover = false) => {
    if (sent !== proposals.getSnapshot().draft || (sent.checked && !recover) ||
        !sent.proposal.fields.every(field => current.current.eligible.has(field.id))) return Promise.resolve();
    return proposals.runCheck(sent, async () => {
      if (!sent.proposal.fields.every(field => current.current.eligible.has(field.id))) return;
      setFailure(previous => previous?.identity === sent.identity ? undefined : previous);
      try {
        const result = await fieldProposal(addon, pageId, {
          operation: "prepare", id: sent.proposal.id, values: sent.values,
          ...(recover ? { previous: sent.proposal } : {}),
        });
        if (result.state !== "ready") throw new ProposalError(result.state, result.error);
        proposals.checked(sent, result.proposal);
        const step = walkStep.current;
        if (step?.proposals.has(sent.proposal.id)) {
          step.proposals.add(result.proposal.id);
          if (step.edited.has(sent.proposal.id)) step.edited.add(result.proposal.id);
        }
      } catch (error) {
        if (error instanceof ProposalError && error.state === "expired") proposals.expire(sent);
        else proposals.checkFailed(sent, error instanceof Error ? error.message : "That did not work. Please try again.");
        throw error;
      }
    });
  }, [addon, pageId, proposals]);

  useEffect(() => {
    if (!draft || draft.checked || draft.checkFailure || expiry) return;
    const timer = window.setTimeout(() => void check(draft).catch(() => {}), NOTE_AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, check, expiry]);

  const prepare = async (field: string | undefined, drafting: boolean, step: typeof walkStep.current, focused = false) => {
    if (suspended) throw new Error("Wait for this page to reload.");
    if (step) field = step.field;
    const scope = current.current.visibility;
    const inStep = () => live.current && current.current.visibility === scope && (!step || (current.current.walkEnabled && walkStep.current === step));
    if (proposals.getSnapshot().operation === "saving") throw new Error("Wait until the draft is saved.");
    const request = ++turn.current;
    const seen = [...editors.current].filter(([id]) => visible.has(id))
      .map(([, editor]) => ({ editor, version: editor.version() }));
    try {
      await Promise.all(seen.map(({ editor }) => editor.settle()));
    } catch (error) {
      if (!inStep()) throw new DOMException("The page or field changed.", "AbortError");
      throw error;
    }
    const matchesField = (proposal: AddonProposal) => {
      const fields = proposal.fields.filter(item => item.explicit);
      return fields.length === 1 && fields[0].id === field;
    };
    const candidate = proposals.getSnapshot().draft;
    const discussing = !drafting && candidate && allowed(candidate.proposal) &&
      (step ? step.proposals.has(candidate.proposal.id) : !focused || matchesField(candidate.proposal));
    if (discussing && inStep() && candidate.expired) {
      throw new Error("Prepare your current suggestion before discussing it.");
    }
    if (discussing && inStep()) await check(candidate).catch(error => {
      if (!inStep()) throw new DOMException("The page or field changed.", "AbortError");
      throw error;
    });
    const before = proposals.getSnapshot();
    const pending = before.draft;
    if (inStep() && discussing && (pending?.identity !== candidate.identity || !pending.checked || !allowed(pending.proposal))) {
      throw new Error("Prepare your current suggestion before discussing it.");
    }
    const source = discussing && pending?.identity === candidate.identity && pending.checked && allowed(pending.proposal)
      ? pending.proposal : undefined;
    const proposal_id = source?.id;
    const bound = field && current.current.bound.has(field) ? field : undefined;
    const context: AddonTurnContext = {
      field: bound,
      guided: step ? true : undefined, walk_question: drafting ? undefined : step?.question,
      // The page chat also carries the field last edited, but only the field's own conversation is
      // kept to that field.
      ...(focused && bound && !step && !drafting ? { field_chat: true as const } : {}),
    };
    return {
      request: source ? { ...context, proposal_id: source.id, proposal_token: source.token } : context,
      isCurrent: inStep,
      onReply: (result: AddonReply) => {
        if (!step || !inStep()) return;
        if (result.walkQuestion || result.walkQuestionClosed || result.proposal) {
          const previousQuestion = step.question;
          step.question = result.walkQuestion;
          setActiveQuestion(step.question);
          if (previousQuestion !== step.question) return previousQuestion;
        }
      },
      onDraftUnavailable: () => {
        if (pending && source) {
          showProblem(pending, new ProposalError("expired", ""));
        }
      },
      receive: (proposal: AddonProposal) => {
        if (current.current.visibility !== scope || (step && !inStep())) return;
        if (step) {
          if (proposal.fields.some(item => item.explicit && item.id !== step.field)) return;
          step.proposals.add(proposal.id);
          if (proposal_id && step.edited.has(proposal_id)) step.edited.add(proposal.id);
        }
        if (!allowed(proposal)) return;
        proposals.receive(proposal, (!focused || matchesField(proposal)) && live.current && proposals.getSnapshot().operation !== "saving" && turn.current === request &&
          (step ? proposals.getSnapshot().draft === before.draft : proposals.getSnapshot() === before) && seen.every(({ editor, version }) => editor.version() === version), proposal_id,
          !!step && !!before.draft && !step.proposals.has(before.draft.proposal.id));
      },
    };
  };

  const requestStepDraft = async (step: NonNullable<typeof walkStep.current>) => {
    const { field } = step;
    if (!current.current.eligible.has(field)) return;
    const scope = current.current.visibility;
    const stillHere = () => live.current && current.current.visibility === scope &&
      current.current.walkEnabled && walkStep.current === step;
    active.current = field;
    setRequesting(true);
    const finish = startTurn(field, true);
    try {
      const context = await prepare(field, true, step);
      if (!context.isCurrent()) return;
      const result = await askAddon({ addon, page: pageId, ...context.request, draft: true }, crypto.randomUUID());
      if (result.proposal) context.receive(result.proposal);
      if (!context.isCurrent()) return;
      context.onReply(result);
      say(result.reply, result.walkQuestion);
    } catch (error) {
      if (stillHere()) finish?.(error instanceof Error ? error.message : "Godspeed could not answer.");
    } finally {
      finish?.();
      if (live.current && walkStep.current === step) setRequesting(false);
    }
  };

  const save = async (shown: Draft): Promise<boolean> => {
    const currentDraft = proposals.getSnapshot().draft;
    if (suspended || currentDraft !== shown || !currentDraft.checked || !allowed(currentDraft.proposal) ||
        currentDraft.expired || !proposals.beginSave()) return false;
    setFailure(undefined);
    setStatus("");
    setConfirmed(undefined);
    try {
      const result = await fieldProposal(addon, pageId, { operation: "accept", token: currentDraft.proposal.token });
      if (result.state !== "saved") {
        if (result.state === "prepare") proposals.needsCheck();
        throw new ProposalError(result.state, result.error);
      }
      setSaveWarning(result.warnings.join(" "));
      setConfirmed({ field: ownerOf(currentDraft), message: "Suggestion saved." });
      proposals.undo();
      await reloadSaved();
      return true;
    } catch (error) {
      showProblem(currentDraft, error);
      return false;
    } finally {
      proposals.endSave();
    }
  };

  const [walk, setWalk] = useState<{ order: string[]; index: number; run: number } | null>(null);
  const walked = useRef("");
  const fieldParts = page?.parts.filter(part => isBound(part) && part.id && part.aiEligible) ?? [];
  const partOf = (id: string) => fieldParts.find(part => part.id === id);
  const startIndex = () => {
    const done = new Map(page?.parts.flatMap(part => part.kind === "steps"
      ? (part.steps ?? []).map((step: { title: string; state: string }) => [String(step.title).trim().toLowerCase(), step.state === "done"] as const) : []));
    const empty = (value: unknown) => Array.isArray(value) ? value.every(item => !String(item).trim()) : !String(value ?? "").trim();
    return fieldParts.findIndex(part => empty(part.value ?? part.items) || done.get(fieldLabel(part).trim().toLowerCase()) === false);
  };
  const startWalk = useCallback(() => {
    const ids = [...current.current.eligible.keys()];
    if (!current.current.walkEnabled) return;
    setWalk(previous => previous ?? { order: ids, index: -2, run: Date.now() });
    setOpenRequest(count => count + 1);
  }, []);
  const autoStarted = useRef(false);
  useEffect(() => {
    if (wantsGuide && walkEnabled && !autoStarted.current) {
      autoStarted.current = true;
      startWalk();
    }
  }, [wantsGuide, walkEnabled, startWalk]);
  // index -2 means "not placed yet": place it at the first field not done or empty.
  useEffect(() => {
    if (walk && walk.index === -2 && page) {
      const index = startIndex();
      setWalk({ ...walk, index: index < 0 ? -1 : index });
    }
  });
  const walkField = walk && walk.index >= 0 ? walk.order[walk.index] : undefined;
  useEffect(() => {
    const key = walk && walkField ? JSON.stringify([walk.run, walkField, visibility]) : "";
    if (!walkEnabled || suspended || !key || walked.current === key) return;
    walked.current = key;
    const part = partOf(walkField!);
    if (!part) return;
    if (walkStep.current) leaveStep();
    const step = { field: walkField!, proposals: new Set<string>(), edited: new Set<string>() };
    walkStep.current = step;
    say([fieldLabel(part) + ".", guideOf(part)].filter(Boolean).join(" "));
    void requestStepDraft(step);
  });
  const guideOf = (part?: Part) => String(part?.guide ?? "").split(/(?<=[.!?])\s+/).slice(0, 2).join(" ");
  const leaveStep = (transition: "move" | "stop" | "invalidate" = "invalidate") => {
    const step = walkStep.current;
    walkStep.current = undefined;
    setActiveQuestion(undefined);
    if (step) setStepFeedback(previous => {
      const next = { ...previous };
      delete next[step.field];
      return next;
    });
    if (step && transition !== "stop") {
      discardStep(step);
      if (transition === "move") proposals.park(step.edited);
    }
    setRequesting(false);
    setStatus("");

  };
  const stop = (transition: "stop" | "invalidate" | "move" = "stop") => {
    leaveStep(transition);
    walked.current = "";
    setWalk(null);
  };
  useEffect(() => {
    if (!walk) return;
    if (page?.walk === false) stop();
    else if (!walkEnabled || (walkField && !eligible.has(walkField))) stop("invalidate");
  });
  const moveWalk = (to: number) => {
    leaveStep("move");
    walked.current = "";
    setWalk(previous => previous ? { ...previous, index: to } : previous);
  };
  const advance = () => {
    if (!walk) return;
    if (walk.index + 1 >= walk.order.length) { stop("move"); setStatus("That was the last field. Your page is as you left it."); }
    else moveWalk(walk.index + 1);
  };
  const navigateWalk = (action: "next" | "skip" | "back" | "stop") => {
    if (!walk || !current.current.walkEnabled) return;
    if (suspended) return "Wait for this page to reload.";
    if (proposals.getSnapshot().operation === "saving") return "Wait until the draft is saved.";
    if (action === "stop") { stop(); return "Stopped."; }
    if (walk.index < 0) return "Pick a field to continue.";
    if (action === "back") {
      if (walk.index === 0) return "This is the first field.";
      moveWalk(walk.index - 1);
      return "Previous field.";
    }
    advance();
    return action === "skip" ? "Skipped." : "Next field.";
  };
  const walkPanel = walkEnabled && walk && walk.index !== -2 ? (() => {
    const part = walkField ? partOf(walkField) : undefined;
    const guide = guideOf(part);
    const stepDraft = draft && walkStep.current?.proposals.has(draft.proposal.id) ? draft : undefined;
    return <section aria-label="Guided walk" className="space-y-2 rounded border border-primary/40 p-3">
      {part ? <>
        <p className="font-medium">Step {walk.index + 1} of {walk.order.length}: {fieldLabel(part)}</p>
        <p>{guide || "Let's fill in " + fieldLabel(part) + "."}</p>
        <p className="text-sm text-muted-foreground">You can also type Next, Back, Skip or Stop in chat.</p>
        <div className="flex flex-wrap gap-2">
          {stepDraft?.checked && !expiry && <Button type="button" className="min-h-11 whitespace-normal" disabled={busy || requesting || !allowed(stepDraft.proposal)} onClick={() => {
            const step = walkStep.current;
            void save(stepDraft).then(saved => { if (saved && walkStep.current === step) advance(); });
          }}>{part.kind === "list" ? "Use this list and next" : "Use this text and next"}</Button>}
          <Button type="button" variant="outline" className="min-h-11 whitespace-normal" disabled={saving} onClick={() => navigateWalk("next")}>Next</Button>
          <Button type="button" variant="outline" className="min-h-11 whitespace-normal" disabled={saving || walk.index === 0} onClick={() => navigateWalk("back")}>Back</Button>
          <Button type="button" variant="outline" className="min-h-11 whitespace-normal" disabled={saving} onClick={() => navigateWalk("skip")}>Skip</Button>
          <Button type="button" variant="outline" className="min-h-11 whitespace-normal" disabled={saving} onClick={() => navigateWalk("stop")}>Stop</Button>
        </div></>
        : <>
          <p>Everything here is filled in. Pick a field to improve.</p>
          <div className="flex flex-wrap gap-2">
            {fieldParts.map(item => <Button key={item.id} type="button" variant="outline" className="min-h-11 whitespace-normal" disabled={saving} onClick={() => moveWalk(walk.order.indexOf(item.id!))}>{fieldLabel(item)}</Button>)}
            <Button type="button" variant="outline" className="min-h-11 whitespace-normal" disabled={saving} onClick={() => navigateWalk("stop")}>Stop</Button>
          </div></>}
    </section>;
  })() : null;

  const draftProblem = [
    expiry ? "This suggestion expired." : undefined,
    draft?.checkFailure,
    draft && failure?.identity === draft.identity ? failure.message : undefined,
  ].filter(Boolean).join(" ") || undefined;
  const draftStatus = draft && snapshot.operationOwner === draft.identity
    ? saving ? "Saving suggestion…" : "Checking suggestion…"
    : undefined;
  const review = (item: Draft, field?: string) => {
    const effects = item.proposal.fields.filter(part => part.id !== field);
    const part = field ? partOf(field) : undefined;
    const useLabel = part ? part.kind === "list" ? "Use this list" : "Use this text" : "Use these changes";
    return <section aria-label="Review Godspeed’s draft" className="space-y-2 text-sm">
      <p>{part ? `Godspeed suggests this for ${fieldLabel(part)}. Your page has not changed.`
        : "Godspeed suggests these changes. Your page has not changed."}</p>
      {effects.length > 0 && <>
        {item.proposal.fields.length > 1 && <p>Use saves these changes together.</p>}
        <dl className="space-y-2">{effects.map(effect => <div key={effect.id}>
          <dt className="font-medium">{effect.label}</dt>
          <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{eligible.has(effect.id)
            ? formatValue(effect.explicit && !item.checked ? item.values[effect.id] : effect.value)
            : "This field is no longer available."}</dd>
        </div>)}</dl>
      </>}
      <div className="flex flex-wrap gap-2">
        {expiry || item.checkFailure ? <Button type="button" className="min-h-11" disabled={busy || suspended || !allowed(item.proposal)}
          onClick={() => void check(item, true).catch(() => {})}>{PREPARE_AGAIN}</Button>
          : <Button type="button" className="min-h-11" disabled={busy || suspended || !item.checked || !allowed(item.proposal)}
            onClick={() => void save(item)}>{useLabel}</Button>}
        <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={() => {
          const currentDraft = proposals.getSnapshot().draft;
          if (currentDraft !== item || proposals.getSnapshot().operation === "saving") return;
          proposals.discard(new Set([item.proposal.id]));
        }}>{KEEP_CURRENT}</Button>
      </div>
    </section>;
  };

  const field = (id: string) => {
    if (!registers.current.has(id)) registers.current.set(id, editor => {
      editors.current.set(id, editor);
      return () => { if (editors.current.get(id) === editor) editors.current.delete(id); };
    });
    const part = eligible.has(id) ? draft?.proposal.fields.find(item => item.id === id) : undefined;
    const lastTurn = turnFeedback[id];
    const feedback = lastTurn?.scope === visibility && (!lastTurn.visit || lastTurn.visit === walkStep.current) ? lastTurn : undefined;
    const guideFeedback = stepFeedback[id]?.scope === visibility ? stepFeedback[id] : undefined;
    return {
      focus: () => { active.current = id; },
      register: registers.current.get(id)!,
      request: eligible.has(id) ? () => {
        active.current = id;
        const label = fieldLabel(partOf(id) ?? { kind: "text", id, label: id });
        // A question in the person's own voice, waiting in the chat box until they send it.
        openAddonChat(addon, pageId, { field: id, label, prompt: `Can you help me with ${label}?` });
      } : undefined,
      busy: saving || suspended,
      review: draft && owner === id ? review(draft, id) : undefined,
      status: (owner === id ? draftStatus : undefined) ??
        ((feedback?.waiting || guideFeedback?.waiting) ? "Waiting for Godspeed…" : owner !== id && confirmed?.field === id ? confirmed.message : undefined),
      problem: [owner === id ? draftProblem : undefined, feedback?.error, guideFeedback?.error].filter(Boolean).join(" ") || undefined,
      overlay: part && draft ? {
        value: part.explicit ? draft.values[id] : part.value,
        editable: part.explicit && !saving,
        edit: (value: AddonFieldValue) => {
          if (!part.explicit || saving) return;
          if (walkStep.current?.proposals.has(draft.proposal.id)) walkStep.current.edited.add(draft.proposal.id);
          proposals.edit(id, value);
        },
      } : undefined,
    };
  };

  return {
    field, visibility, openRequest, chat: {
      addon, page: pageId,
      target: (explicit?: { field?: string }): AddonChatTarget => {
        const selected = discussion.current?.visibility === visibility ? discussion.current : undefined;
        const field = explicit ? explicit.field : selected?.field;
        const step = explicit || field !== undefined ? undefined : walkStep.current;
        return {
          field: field ?? step?.field ?? (explicit ? undefined : active.current),
          focused: explicit ? field !== undefined : selected?.focused,
          visit: step,
          visibility,
        };
      },
      prepare: (target?: AddonChatTarget) => {
        const step = walkStep.current;
        if (!target || target.visibility !== current.current.visibility ||
            (target.visit && (target.visit !== step || !current.current.walkEnabled)) ||
            (target.focused && !current.current.eligible.has(target.field ?? ""))) {
          throw new Error("That discussion is no longer available. Open the field discussion again.");
        }
        return prepare(target.field, false, target.visit ? step : undefined, target.focused);
      },
      startTurn: (target?: AddonChatTarget) => target?.visibility === current.current.visibility
        ? startTurn(target?.field, false, target?.visit) : undefined,
      notice: notice?.visibility === visibility ? notice : undefined,
      focus: ({ field, focused }: Pick<AddonChatTarget, "field" | "focused"> = {}) => {
        discussion.current = { field, focused, visibility };
        if (!field) active.current = undefined;
        const part = field ? partOf(field) : undefined;
        return part ? fieldLabel(part) : (page?.chat ? pageTopic(page.chat.label) : undefined);
      },
      visit: walkStep.current,
      activeQuestion,
      isCommand: walkEnabled && walk ? (text: string) => walkCommand(text) !== undefined : undefined,
      command: (text: string) => {
        const action = walkCommand(text);
        return action && navigateWalk(action);
      },
    }, walk: <>
      {!walk && walkEnabled && <Button type="button" variant="outline" className="min-h-11 whitespace-normal" disabled={busy || requesting} onClick={startWalk}>Lead me through</Button>}
      {walkPanel}
    </>,
    saveFeedback: saveWarning && <p role="alert">{saveWarning}</p>,
    controls: <>
      {status && <p role="status">{status}</p>}
      {!owner && draftStatus && <p role="status">{draftStatus}</p>}
      {!owner && draftProblem && <p role="alert">{draftProblem}</p>}
      {confirmed && !confirmed.field && <p role="status">{confirmed.message}</p>}
      {waiting && draft && <p>{waiting.expired ? "Another suggestion expired."
        : waiting.checkFailure ? "Another suggestion could not be checked."
        : waiting.checked ? "Another suggestion is ready."
        : "Another suggestion is waiting to be checked."} Use or keep the current one to review it.</p>}
      {waiting && !draft && snapshot.draft && <Button type="button" variant="outline" className="min-h-11" disabled={busy}
        onClick={() => proposals.undo()}>Discard unavailable draft</Button>}
      {waiting && !snapshot.draft && <Button type="button" variant="outline" className="min-h-11" disabled={busy}
        onClick={() => proposals.reviewWaiting(waiting.proposal)}>Review later draft</Button>}
      {draft && !owner && review(draft)}
    </>,
  };
}

function walkCommand(text: string) {
  const words = text.trim();
  if (/^(?:stop|stopp|beenden)[.!]?$/i.test(words)) return "stop";
  if (/^(?:skip|überspringen)[.!]?$/i.test(words)) return "skip";
  if (/^(?:back|zurück)[.!]?$/i.test(words)) return "back";
  if (/^(?:next|fine|ok|okay|weiter|passt)[.!]?$/i.test(words)) return "next";
}

function formatValue(value: AddonFieldValue) {
  return Array.isArray(value) ? value.join("\n") : value;
}

class ProposalError extends Error {
  constructor(readonly state: ProposalFailure, message: string) { super(message); }
}
