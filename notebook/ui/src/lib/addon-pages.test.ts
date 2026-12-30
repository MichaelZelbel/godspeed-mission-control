// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WAIT } from "@/test/wait-limits";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function tabs() {
  const streams: Stream[] = [];
  const channels = new Set<Channel>();
  class Stream {
    static CLOSED = 2;
    readyState = 0;
    onerror?: () => void;
    onmessage?: (event: { data: string }) => void;
    close = vi.fn();
    constructor(readonly url: string) { streams.push(this); }
  }
  class Channel {
    onmessage?: (event: { data: string }) => void;
    constructor() { channels.add(this); }
    postMessage(data: string) {
      for (const channel of channels) {
        if (channel !== this) channel.onmessage?.({ data });
      }
    }
    close() { channels.delete(this); }
  }
  const queues = new Map<string, Promise<void>>();
  const request = vi.fn((name: string, { signal }: LockOptions, hold: () => Promise<void>) => {
    const next = (queues.get(name) ?? Promise.resolve()).then(() => signal?.aborted ? undefined : hold());
    queues.set(name, next);
    return next;
  });
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ addons: [] }) }));
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("navigator", { locks: { request } });
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("EventSource", Stream);
  vi.resetModules();
  const first = await import("./addon-pages");
  vi.resetModules();
  const second = await import("./addon-pages");
  return { first, second, streams, channels, request, fetch };
}

it("shares ownership across tabs, forwards invalidations, and hands off on pagehide", async () => {
  const { first, second, streams, channels, request } = await tabs();
  const sidebar = renderHook(() => first.useAddonCatalog());
  const palette = renderHook(() => first.useAddonCatalog());
  const follower = renderHook(() => second.useAddonCatalog());
  const changed = vi.fn();
  window.addEventListener(first.ADDONS_CHANGED, changed);
  try {
    await vi.waitFor(() => expect(follower.result.current).toEqual({ menus: [], links: [], installed: [] }), WAIT);
    expect(streams).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(channels.size).toBe(2);
    expect(streams[0].url).toBe("/api/addons/events");
    await act(async () => { streams[0].onmessage?.({ data: '["example"]' }); });
    expect(changed.mock.calls.map(([event]) => event.detail)).toEqual([undefined, ["example"]]);

    sidebar.unmount();
    expect(streams[0].close).not.toHaveBeenCalled();
    palette.unmount();
    expect(streams[0].close).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(streams).toHaveLength(2), WAIT);
    expect(channels.size).toBe(1);

    window.dispatchEvent(new Event("pagehide"));
    expect(channels.size).toBe(0);
    expect(streams[1].close).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pageshow"));
    await vi.waitFor(() => expect(streams).toHaveLength(3), WAIT);
    expect(channels.size).toBe(1);
  } finally {
    follower.unmount();
    window.removeEventListener(first.ADDONS_CHANGED, changed);
  }
});

it("leaves persistent connections closed when coordination is unavailable", async () => {
  const { first, streams, request, fetch } = await tabs();
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.useFakeTimers();
  renderHook(() => first.useAddonCatalog());
  await act(async () => {});
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await act(async () => { vi.advanceTimersByTime(first.ADDON_REFRESH_MS); });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(streams).toHaveLength(0);
  expect(request).not.toHaveBeenCalled();
});

it("hands off a closed stream while preserving native reconnection and reconciling on restore", async () => {
  const { first, second, streams, channels, fetch } = await tabs();
  renderHook(() => first.useAddonCatalog());
  renderHook(() => second.useAddonCatalog());
  await vi.waitFor(() => expect(streams).toHaveLength(1), WAIT);
  streams[0].onerror?.();
  expect(streams[0].close).not.toHaveBeenCalled();
  await act(async () => {
    streams[0].readyState = 2;
    streams[0].onerror?.();
  });
  expect(streams[0].close).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(streams).toHaveLength(2), WAIT);
  expect(channels.size).toBe(2);

  window.dispatchEvent(new Event("pagehide"));
  fetch.mockClear();
  await act(async () => { window.dispatchEvent(new Event("pageshow")); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(streams).toHaveLength(3);
  fetch.mockClear();
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("reconciles a default consumer on the timer when its only stream closes", async () => {
  const { first, streams, fetch } = await tabs();
  vi.useFakeTimers();
  renderHook(() => first.useAddonCatalog());
  await act(async () => {});
  expect(streams).toHaveLength(1);
  await act(async () => {
    streams[0].readyState = 2;
    streams[0].onerror?.();
  });
  fetch.mockClear();
  await act(async () => { vi.advanceTimersByTime(first.ADDON_REFRESH_MS); });
  expect(fetch).toHaveBeenCalledOnce();
  expect(streams).toHaveLength(1);
});
