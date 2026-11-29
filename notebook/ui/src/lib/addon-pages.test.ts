// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

async function tabs() {
  const streams: Stream[] = [];
  const channels = new Set<Channel>();
  class Stream {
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
  let tail = Promise.resolve();
  const request = vi.fn((_name: string, { signal }: LockOptions, hold: () => Promise<void>) => {
    const next = tail.then(() => signal?.aborted ? undefined : hold());
    tail = next;
    return next;
  });
  vi.stubGlobal("navigator", { locks: { request } });
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("EventSource", Stream);
  vi.resetModules();
  const first = await import("./addon-pages");
  vi.resetModules();
  const second = await import("./addon-pages");
  return { first, second, streams, channels, request };
}

it("shares ownership across tabs, forwards invalidations, and hands off on pagehide", async () => {
  const { first, second, streams, channels, request } = await tabs();
  const off = [first.subscribeToAddonChanges(), first.subscribeToAddonChanges(), second.subscribeToAddonChanges()];
  const changed = vi.fn();
  window.addEventListener(first.ADDONS_CHANGED, changed);
  try {
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(request).toHaveBeenCalledTimes(2);
    expect(channels.size).toBe(2);
    expect(streams[0].url).toBe("/api/addons/events");
    streams[0].onmessage?.({ data: '["example"]' });
    expect(changed.mock.calls.map(([event]) => event.detail)).toEqual([undefined, ["example"]]);

    off.shift()?.();
    expect(streams[0].close).not.toHaveBeenCalled();
    off.shift()?.();
    expect(streams[0].close).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    expect(channels.size).toBe(1);

    window.dispatchEvent(new Event("pagehide"));
    expect(channels.size).toBe(0);
    expect(streams[1].close).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pageshow"));
    await vi.waitFor(() => expect(streams).toHaveLength(3));
    expect(channels.size).toBe(1);
  } finally {
    off.forEach(unsubscribe => unsubscribe());
    window.removeEventListener(first.ADDONS_CHANGED, changed);
  }
});

it("leaves persistent connections closed when coordination is unavailable", async () => {
  const { first, streams, request } = await tabs();
  vi.stubGlobal("BroadcastChannel", undefined);
  const off = first.subscribeToAddonChanges();
  try {
    await Promise.resolve();
    expect(streams).toHaveLength(0);
    expect(request).not.toHaveBeenCalled();
  } finally {
    off();
  }
});
