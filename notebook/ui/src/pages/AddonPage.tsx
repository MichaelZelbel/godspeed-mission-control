import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { SEOHead } from "@/components/SEOHead";
import { Skeleton } from "@/components/ui/skeleton";
import { AddonPart, type Api, type Part } from "@/components/addons/AddonParts";
import { type PageDrafts, useAddonDrafts } from "@/components/addons/AddonDrafts";
import { ADDONS_CHANGED, ADDON_REFRESH_MS, addonPagePath, useAddonCatalog } from "@/lib/addon-pages";

// An add-on's page in the notebook (/dashboard/addons/<id>/<page>; core/addon-notebook.mjs, #1182).
// The add-on says what is on it as data; the notebook draws it with its own components.
type Page = { id: string; title: string; intro?: string; parts: Part[]; jobs?: { part: string; job: string }[] };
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
        const next: Page = r.data;
        setBoundParts((previous) => {
          const parts = new Map(previous);
          next.parts.forEach((part, index) => {
            if (isBound(part)) parts.set(partKey(part, index), part);
          });
          return parts;
        });
        setPage(next);
        setError("");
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
  }, [id, pageId, version, removed, revision, addonDrafts]);

  const api: Api = useMemo(() => ({
    save: async (part, value, base, binding, indices) => {
      const r = await send(`${toApi(id)}/field`, { page: pageId, part, value, base, binding, indices });
      if (r.status === 409 && r.data.state === "conflict") return { state: "conflict", current: r.data.current, base: r.data.base };
      if (r.status === 404) throw new Error("This could not be saved. Your draft is still here.");
      if (!r.ok) throw new Error(r.data.error || "This could not be saved.");
      refresh();
      return { state: "saved", value: r.data.value, base: r.data.base, warning: r.data.changed === false ? r.data.message : undefined };
    },
    act: async (part, input, previous) => {
      try {
        const r = await send(`${toApi(id)}/action`, { page: pageId, part, input, previous });
        if (!r.ok) throw new Error(r.data.error || "That did not work.");
        return r.data;
      } finally {
        refresh();
      }
    },
    job: async (job) => {
      const r = await send(`${toApi(id)}/job/${encodeURIComponent(job)}`);
      if (!r.ok) throw new Error(r.data.error || "That did not work.");
      if (r.data.state !== "working") refresh();
      return r.data;
    },
    observe: async (part, job) => {
      const scope = new URLSearchParams({ page: pageId!, part });
      const r = await send(`${toApi(id)}/job/${encodeURIComponent(job)}?${scope}`);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(r.data.error || "The job could not be read.");
      return r.data;
    },
    stop: async (part, job) => {
      const r = await send(`${toApi(id)}/job/${encodeURIComponent(job)}/stop`, { page: pageId, part });
      if (!r.ok) throw new Error(r.data.error || "The job could not be stopped.");
    },
    fileAction: async (part, file, fileAction, confirmed) => {
      const r = await send(`${toApi(id)}/action`, { page: pageId, part, file, fileAction, confirmed });
      if (!r.ok) throw new Error(r.data.error || "That did not work.");
      refresh();
      return r.data;
    },
    upload: async (url, file) => {
      const form = new FormData();
      form.set("file", file);
      const r = await send(url, form);
      if (!r.ok) throw new Error(r.data.error || "That upload did not work.");
      if (r.data.state === "done") refresh();
      return r.data;
    },
    refresh,
  }), [id, pageId, refresh]);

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
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <SEOHead title={page?.title || "Add-on"} />
      {error && <p role="alert" className="text-muted-foreground">{error}</p>}
      {!page ? !error && <Skeleton className="h-40 w-full" />
        : (<>
          <h1 className="break-words font-display text-2xl">{page.title}</h1>
          {!error && page.intro && <p className="break-words text-muted-foreground">{page.intro}</p>}
          {!error && page.parts.length === 0 && !page.intro && <p className="text-muted-foreground">This add-on has nothing to show on this page yet.</p>}
          {[...parts, ...omitted].map(([key, part]) => error && !isBound(part) && !part.jobBacked && part.kind !== "files" ? null
            : <AddonPart key={key} part={part} listedJob={page.jobs?.find((entry) => entry.part === part.id)?.job} api={api} hidden={omitted.has(key)} drafts={drafts} draftKey={key} />)}
        </>)}
    </div>
  );
}
