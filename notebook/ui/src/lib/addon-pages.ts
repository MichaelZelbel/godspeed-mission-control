import { useEffect, useState } from "react";
import { BookHeart, Briefcase, Camera, Heart, Puzzle, Sparkles, Star, Video, type LucideIcon } from "lucide-react";

// An installed add-on's pages in the notebook (core/addon-notebook.mjs, #1182). The server says
// which add-ons have a menu entry; this is the one place the screen reads that, and the one list of
// icons an add-on may name (anything else is the puzzle piece).
export type AddonMenu = { id: string; name: string; title: string; icon: string; revision?: string; pages: { id: string; title: string }[] };

const ICONS: Record<string, LucideIcon> = { "book-heart": BookHeart, briefcase: Briefcase, camera: Camera, heart: Heart, sparkles: Sparkles, star: Star, video: Video };
export const addonIcon = (name: string): LucideIcon => Object.hasOwn(ICONS, name) ? ICONS[name] : Puzzle;

export const ADDON_PAGE_PREFIX = "/dashboard/addons/";
export const ADDON_PAGE_ROUTE = ADDON_PAGE_PREFIX + ":id/:page?";
export const addonPagePath = (id: string, page: string) => `${ADDON_PAGE_PREFIX}${id}/${page}`;

// Settings tells the menu when an add-on was added or removed.
export const ADDONS_CHANGED = "godspeed:addons-changed";

export function announceAddonChange() {
  window.dispatchEvent(new Event(ADDONS_CHANGED));
  try {
    // The storage event reaches other tabs on the same notebook address.
    localStorage.setItem(ADDONS_CHANGED, "changed");
    localStorage.removeItem(ADDONS_CHANGED);
  } catch { /* Same-tab refresh still works when storage is disabled. */ }
}

export function menusOf(addons: any[]): AddonMenu[] {
  return addons.filter((a) => a?.pages?.pages?.length).map((a) => ({ id: a.id, name: a.name, title: a.pages.title || a.name, icon: a.pages.icon || "", revision: a.pagesRevision, pages: a.pages.pages }));
}

export const ADDON_REFRESH_MS = 15_000;

let subscribers = 0;
let leaveUpdates: (() => void) | undefined;
let streamFailed = false;

function joinUpdates() {
  if (leaveUpdates || typeof BroadcastChannel === "undefined" ||
      typeof EventSource === "undefined" || !navigator.locks?.request) return;

  const controller = new AbortController();
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(ADDONS_CHANGED);
  } catch {
    return;
  }
  streamFailed = false;
  channel.onmessage = ({ data }) => {
    if (data === ADDONS_CHANGED) window.dispatchEvent(new Event(ADDONS_CHANGED));
  };
  let stream: EventSource | undefined;
  let release: (() => void) | undefined;
  const closeStream = () => {
    stream?.close();
    stream = undefined;
    release?.();
    release = undefined;
  };
  const leave = () => {
    leaveUpdates = undefined;
    controller.abort();
    closeStream();
    channel.close();
  };
  leaveUpdates = leave;

  void (async () => {
    try {
      await navigator.locks.request(ADDONS_CHANGED, { signal: controller.signal }, async () => {
        if (controller.signal.aborted) return;
        const source = stream = new EventSource("/api/addons/events");
        source.onmessage = (event) => {
          if (controller.signal.aborted) return;
          channel.postMessage(ADDONS_CHANGED);
          window.dispatchEvent(new CustomEvent(ADDONS_CHANGED, { detail: JSON.parse(event.data) }));
        };
        await new Promise<void>(resolve => {
          release = resolve;
          source.onerror = () => {
            if (stream === source && source.readyState === EventSource.CLOSED) {
              streamFailed = true;
              closeStream();
              window.dispatchEvent(new Event(ADDONS_CHANGED));
            }
          };
        });
      });
    } catch {
      if (leaveUpdates === leave) leave();
    }
  })();
}

const suspendUpdates = () => leaveUpdates?.();

function subscribeToAddonChanges() {
  if (++subscribers === 1) {
    window.addEventListener("pagehide", suspendUpdates);
    window.addEventListener("pageshow", joinUpdates);
    joinUpdates();
  }
  return () => {
    if (--subscribers === 0) {
      window.removeEventListener("pagehide", suspendUpdates);
      window.removeEventListener("pageshow", joinUpdates);
      suspendUpdates();
    }
  };
}

export function useAddonMenus(keepFresh = false): AddonMenu[] | null {
  return useAddonCatalog(keepFresh)?.menus ?? null;
}

export function useAddonCatalog(keepFresh = false) {
  const [catalog, setCatalog] = useState<{ menus: AddonMenu[] | null; installed: string[] } | null>(null);
  useEffect(() => {
    let live = true;
    let request = 0;
    const load = async () => {
      const current = ++request;
      try {
        const r = await fetch("/api/addons");
        if (!r.ok) return;
        const data = await r.json();
        if (live && current === request && Array.isArray(data.addons)) {
          setCatalog({
            menus: menusOf(data.addons),
            installed: data.addons.filter((addon: { installed: boolean }) => addon.installed).map((addon: { id: string }) => addon.id),
          });
        }
      } catch { /* Keep the last known menu when the notebook cannot be reached. */ }
    };
    void load();
    const onChange = (event: Event) => {
      const installed: unknown = (event as CustomEvent).detail;
      if (Array.isArray(installed)) {
        setCatalog((previous) => ({
          menus: previous?.menus?.filter((menu) => installed.includes(menu.id)) ?? null,
          installed,
        }));
      }
      void load();
    };
    window.addEventListener(ADDONS_CHANGED, onChange);
    const unsubscribe = subscribeToAddonChanges();
    const onStorage = (event: StorageEvent) => {
      if (event.key === ADDONS_CHANGED && event.newValue === "changed") void load();
    };
    window.addEventListener("storage", onStorage);
    const reconcile = () => { if (keepFresh || !leaveUpdates || streamFailed) void load(); };
    const interval = window.setInterval(reconcile, ADDON_REFRESH_MS);
    window.addEventListener("focus", load);
    window.addEventListener("pageshow", load);
    return () => {
      live = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", load);
      window.removeEventListener("pageshow", load);
      window.removeEventListener(ADDONS_CHANGED, onChange);
      unsubscribe();
      window.removeEventListener("storage", onStorage);
    };
  }, [keepFresh]);
  return catalog;
}
