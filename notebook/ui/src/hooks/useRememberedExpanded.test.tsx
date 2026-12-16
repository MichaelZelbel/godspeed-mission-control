// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useRememberedExpanded, useRevealSelected } from "./useRememberedExpanded";

// The trees in the notebook (notes, people, a collection's items) used to forget which
// sections were open as soon as the page was left or the app reloaded. This hook keeps them.

const KEY = "godspeed:tree-open:test";
const defaults = () => ["__all__"];
const open = (key: string | null = KEY) => renderHook(({ k }) => useRememberedExpanded(k, defaults), { initialProps: { k: key } });
const toggle = (set: (fn: (s: Set<string>) => Set<string>) => void, key: string) =>
  act(() => set((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("a tree's open sections", () => {
  it("are the tree's defaults the first time", () => {
    const { result } = open();
    expect([...result.current[0]]).toEqual(["__all__"]);
  });

  it("stay open after the tree is left and opened again", () => {
    const first = open();
    toggle(first.result.current[1], "__favorites__");
    expect(first.result.current[0].has("__favorites__")).toBe(true);
    first.unmount();

    const again = open();
    expect([...again.result.current[0]].sort()).toEqual(["__all__", "__favorites__"]);
  });

  it("stay closed when everything was closed", () => {
    const first = open();
    toggle(first.result.current[1], "__all__");
    first.unmount();
    expect(window.localStorage.getItem(KEY)).toBe("[]");

    const again = open();
    expect(again.result.current[0].size).toBe(0);
  });

  it("fall back to the defaults when what is stored cannot be read", () => {
    for (const garbage of ["{not json", '{"a":1}', "42", "null"]) {
      window.localStorage.setItem(KEY, garbage);
      const { result, unmount } = open();
      expect([...result.current[0]]).toEqual(["__all__"]);
      unmount();
    }
  });

  it("keeps only the names from a stored list", () => {
    window.localStorage.setItem(KEY, JSON.stringify(["__recent__", 7, null, "folder:a"]));
    const { result } = open();
    expect([...result.current[0]]).toEqual(["__recent__", "folder:a"]);
  });

  it("store nothing while the tree is untouched, so new defaults still reach it", () => {
    open();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("are kept apart per key, and the new key's set is read when the key changes", () => {
    window.localStorage.setItem("godspeed:tree-open:collection:b", JSON.stringify(["folder:b1"]));
    const tree = open("godspeed:tree-open:collection:a");
    toggle(tree.result.current[1], "folder:a1");

    tree.rerender({ k: "godspeed:tree-open:collection:b" });
    expect([...tree.result.current[0]]).toEqual(["folder:b1"]);
    toggle(tree.result.current[1], "folder:b2");

    expect(JSON.parse(window.localStorage.getItem("godspeed:tree-open:collection:a")!).sort()).toEqual(["__all__", "folder:a1"]);
    expect(JSON.parse(window.localStorage.getItem("godspeed:tree-open:collection:b")!).sort()).toEqual(["folder:b1", "folder:b2"]);
  });

  it("are not remembered without a key", () => {
    const tree = open(null);
    toggle(tree.result.current[1], "__favorites__");
    expect(tree.result.current[0].has("__favorites__")).toBe(true);
    expect(window.localStorage.length).toBe(0);
  });

  it("still open and close when the browser refuses storage", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    const { result } = open();
    expect([...result.current[0]]).toEqual(["__all__"]);
    toggle(result.current[1], "__favorites__");
    expect(result.current[0].has("__favorites__")).toBe(true);
  });

  it("still open and close when even reaching storage throws", () => {
    const own = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("blocked", "SecurityError"); } });
    try {
      const { result } = open();
      expect([...result.current[0]]).toEqual(["__all__"]);
      toggle(result.current[1], "__favorites__");
      expect(result.current[0].has("__favorites__")).toBe(true);
    } finally {
      if (own) Object.defineProperty(window, "localStorage", own);
      else delete (window as { localStorage?: Storage }).localStorage;
    }
  });
});

describe("opening the way to the selected item", () => {
  const tree = () => renderHook(() => {
    const [open, setOpen] = useRememberedExpanded(KEY, defaults);
    return { open, setOpen, reveal: useRevealSelected(setOpen) };
  });

  it("opens each section once per selection, so one closed afterwards stays closed", () => {
    const { result } = tree();
    act(() => result.current.reveal("item-1", ["__all__", "folder:a"]));
    expect(result.current.open.has("folder:a")).toBe(true);
    toggle(result.current.setOpen, "folder:a");
    act(() => result.current.reveal("item-1", ["__all__", "folder:a"]));
    expect(result.current.open.has("folder:a")).toBe(false);
    act(() => result.current.reveal("item-1", ["__all__", "folder:a", "folder:b"]));
    expect(result.current.open.has("folder:b")).toBe(true);
    expect(result.current.open.has("folder:a")).toBe(false);
  });

  it("opens them again when another item, or the same one later, is selected", () => {
    const { result } = tree();
    act(() => result.current.reveal("item-1", ["folder:a"]));
    toggle(result.current.setOpen, "folder:a");
    act(() => result.current.reveal(null, []));
    act(() => result.current.reveal("item-1", ["folder:a"]));
    expect(result.current.open.has("folder:a")).toBe(true);
  });
});
