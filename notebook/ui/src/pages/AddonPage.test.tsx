// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import AddonPage from "./AddonPage";
import type { Part } from "@/components/addons/AddonParts";
import { WAIT } from "@/test/wait-limits";
import { ADDON_REFRESH_MS } from "@/lib/addon-pages";

// #1182: each part kind drawn with the notebook's own components; a field that changed meanwhile keeps the typing.
const binding = "original-about-binding";
const page = {
  id: "profile", title: "Profile", intro: "Set up your profile.", parts: [
    { kind: "text", id: "about", title: "About", label: "About you", guide: "Use your own words.", value: "Old words.", binding },
    { kind: "list", id: "likes", title: "Likes", items: ["tea", "jam"], binding: "original-likes-binding" },
    { kind: "steps", id: "s", title: "Steps", steps: [{ title: "One", state: "done" }, { title: "Two", state: "current", page: "profile", part: "likes" }] },
    { kind: "people", id: "p", title: "Dates", people: [{ id: "c1", name: "Alex" }] },
    { kind: "note", id: "n", title: "Open the note", noteId: "n1" },
    { kind: "action", id: "go", title: "Go", label: "Go now", inputs: [] },
    { kind: "choice", id: "c", title: "Pick", text: "Which?", value: "a", choices: [{ id: "a", title: "Apple" }] },
    { kind: "blink", html: "<b>x</b>" },
  ],
};
type Call = { url: string; body?: any };
function stub(handler: (call: Call) => { status?: number; data: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = { url, body: init?.body ? JSON.parse(String(init.body)) : undefined }; calls.push(call);
    const r = handler(call); const status = r.status ?? 200;
    return { ok: status < 400, status, json: async () => r.data };
  });
  return calls;
}
const show = (hash = "") => render(<MemoryRouter initialEntries={[`/dashboard/addons/wingman/profile${hash}`]}><Routes><Route path="/dashboard/addons/:id/:page?" element={<AddonPage />} /></Routes></MemoryRouter>);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("An add-on's page", () => {
  it("scrolls once across polling, focus and save refreshes and once for a different part link", async () => {
    vi.useFakeTimers();
    let title = "Profile";
    stub((c) => c.url.endsWith("/field") ? { data: { value: c.body.value } }
      : c.url.includes("/pages/") ? { data: { ...page, title } } : { data: {} });
    const paint = () => act(() => vi.advanceTimersToNextFrame());
    await act(async () => { show("#addon-part-about"); });
    const about = vi.fn();
    const likes = vi.fn();
    document.getElementById("addon-part-about")!.scrollIntoView = about;
    document.getElementById("addon-part-likes")!.scrollIntoView = likes;
    paint();
    expect(about).toHaveBeenCalledTimes(1);
    for (const nextTitle of ["First poll", "Second poll"]) {
      title = nextTitle;
      await act(() => vi.advanceTimersByTimeAsync(ADDON_REFRESH_MS));
      paint();
      expect(screen.getByRole("heading", { name: title })).toBeVisible();
    }
    title = "Focus refresh";
    await act(async () => { fireEvent.focus(window); });
    paint();
    expect(screen.getByRole("heading", { name: title })).toBeVisible();
    title = "Save refresh";
    const box = screen.getByLabelText("About you");
    fireEvent.change(box, { target: { value: "New words." } });
    await act(async () => { fireEvent.blur(box); });
    paint();
    expect(screen.getByRole("heading", { name: title })).toBeVisible();
    expect(about).toHaveBeenCalledTimes(1);
    expect(likes).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Two" }));
    paint();
    expect(about).toHaveBeenCalledTimes(1);
    expect(likes).toHaveBeenCalledTimes(1);
    title = "Poll after navigation";
    await act(() => vi.advanceTimersByTimeAsync(ADDON_REFRESH_MS));
    paint();
    expect(screen.getByRole("heading", { name: title })).toBeVisible();
    expect(about).toHaveBeenCalledTimes(1);
    expect(likes).toHaveBeenCalledTimes(1);
  });

  it("draws every part kind, and an unknown kind as one plain line", async () => {
    stub((c) => ({ data: c.url.includes("/pages/") ? page : {} }));
    show();
    expect(await screen.findByRole("heading", { name: "Profile" }, WAIT)).toBeInTheDocument();
    expect(screen.getByLabelText("About you")).toHaveValue("Old words.");
    expect(screen.getByLabelText("Likes 2")).toHaveValue("jam");
    expect(screen.getByRole("link", { name: "Two" })).toHaveAttribute("href", "/dashboard/addons/wingman/profile#addon-part-likes");
    expect(screen.getByRole("link", { name: "Alex" })).toHaveAttribute("href", "/dashboard/people/c1");
    expect(screen.getByRole("link", { name: "Open the note" })).toHaveAttribute("href", "/dashboard/notes/n1");
    expect(screen.getByRole("button", { name: "Go now" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Apple" })).toBeChecked();
    expect(screen.getByText("Set up your profile.")).toBeVisible();
    expect(screen.getByLabelText("About you")).not.toHaveAccessibleDescription();
    expect(screen.queryByText("Use your own words.")).toBeNull();
    expect(screen.getByText(/not available in this version/)).toBeInTheDocument();
    expect(document.querySelector("b")).toBeNull();
  });

  it("saves typing after a pause with the text it started from, and list items can be added and removed", async () => {
    const calls = stub((c) => (c.url.endsWith("/field") ? { data: { state: "saved", value: c.body.value } } : { data: page }));
    show();
    fireEvent.change(await screen.findByLabelText("About you", undefined, WAIT), { target: { value: "New words." } });
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/field"))?.body).toMatchObject({ part: "about", value: "New words.", base: "Old words." }), WAIT);
    fireEvent.change(screen.getByPlaceholderText("Add one"), { target: { value: "wine" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove tea" }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/field")).some((c) => JSON.stringify(c.body.value) === JSON.stringify(["jam", "wine"]))).toBe(true), WAIT);
  });

  describe("typing that has not been saved yet", () => {
    it("is saved when the person leaves the page within the pause", async () => {
      const calls = stub((c) => (c.url.endsWith("/field") ? { data: { state: "saved", value: c.body.value } } : { data: page }));
      const view = show();
      fireEvent.change(await screen.findByLabelText("About you", undefined, WAIT), { target: { value: "Quick words." } });
      view.unmount();
      await waitFor(() => expect(calls.find((c) => c.url.endsWith("/field"))?.body).toMatchObject({ value: "Quick words.", base: "Old words." }), WAIT);
    });

    it("is saved when the tab is closed or hidden, in a request that outlives the page", async () => {
      const inits: (RequestInit | undefined)[] = [];
      const calls = stub((c) => (c.url.endsWith("/field") ? { data: { state: "saved", value: c.body.value } } : { data: page }));
      const inner = globalThis.fetch;
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => { if (String(url).endsWith("/field")) inits.push(init); return inner(url, init); });
      show();
      fireEvent.change(await screen.findByLabelText("About you", undefined, WAIT), { target: { value: "Closing words." } });
      fireEvent(window, new Event("pagehide"));
      await waitFor(() => expect(calls.find((c) => c.url.endsWith("/field"))?.body).toMatchObject({ value: "Closing words.", base: "Old words." }), { timeout: 400 });
      expect(inits[0]?.keepalive).toBe(true);
    });

    it("is saved with the first text as its base when one save failed and the person typed on", async () => {
      let failures = 1;
      const calls = stub((c) => {
        if (!c.url.endsWith("/field")) return { data: page };
        if (failures-- > 0) return { status: 503, data: { error: "The notebook is restarting." } };
        return { data: { state: "saved", value: c.body.value } };
      });
      show();
      const box = await screen.findByLabelText("About you", undefined, WAIT);
      fireEvent.change(box, { target: { value: "First try." } });
      expect(await screen.findByText("The notebook is restarting.", undefined, WAIT)).toBeVisible();
      fireEvent.change(box, { target: { value: "First try, and more." } });
      await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/field"))).toHaveLength(2), WAIT);
      expect(calls.filter((c) => c.url.endsWith("/field"))[1].body).toMatchObject({ value: "First try, and more.", base: "Old words." });
      await waitFor(() => expect(screen.queryByText("The notebook is restarting.")).toBeNull(), WAIT);
      expect(box).toHaveValue("First try, and more.");
    });
  });

  it("shows the hook warning and uses the saved text as the next base", async () => {
    const calls = stub((c) => (c.url.endsWith("/field") ? {
      data: { value: c.body.value, changed: false, message: "Saved. The add-on could not be told about it yet." },
    } : { data: page }));
    show();
    const box = await screen.findByLabelText("About you", undefined, WAIT);
    fireEvent.change(box, { target: { value: "New words." } });
    fireEvent.blur(box);
    expect(await screen.findByRole("status", undefined, WAIT)).toHaveTextContent("Saved. The add-on could not be told about it yet.");
    expect(box).toHaveValue("New words.");
    fireEvent.change(box, { target: { value: "More words." } });
    fireEvent.blur(box);
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/field")).at(-1)?.body.base).toBe("New words."), WAIT);
  });

  it("refreshes an open empty page on focus even when the menu revision stays the same", async () => {
    let title = "Waiting";
    stub(() => ({ data: { ...page, title, intro: "", parts: [] } }));
    show();
    expect(await screen.findByRole("heading", { name: "Waiting" }, WAIT)).toBeVisible();
    expect(screen.getByText("This add-on has nothing to show on this page yet.")).toBeVisible();
    title = "Updated";
    fireEvent.focus(window);
    expect(await screen.findByRole("heading", { name: "Updated" }, WAIT)).toBeVisible();
  });

  it("keeps a pending draft tied to its original binding after a page refresh", async () => {
    const message = "The add-on changed where this field is saved. Your draft is still here.";
    let current: Omit<typeof page, "parts"> & { parts: Part[] } = page;
    const calls = stub((c) => c.url.endsWith("/field")
      ? { status: 409, data: { state: "binding-changed", error: message } }
      : { data: current });
    show();
    const box = await screen.findByLabelText("About you", undefined, WAIT);
    fireEvent.change(box, { target: { value: "My draft." } });
    current = {
      ...page, title: "Refreshed profile",
      parts: page.parts.map((part) => part.id === "about" ? { ...part, binding: "updated-about-binding" } : part),
    };
    fireEvent.focus(window);
    await screen.findByRole("heading", { name: current.title }, WAIT);
    fireEvent.blur(box);
    expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent(message);
    expect(box).toHaveValue("My draft.");
    expect(calls.filter((c) => c.url.endsWith("/field")).at(-1)?.body).toMatchObject({
      binding, base: "Old words.", value: "My draft.",
    });
    expect(screen.queryByRole("button", { name: "Keep mine" })).toBeNull();
  });

  it("replaces an open page when a refresh confirms the add-on was removed", async () => {
    let addons = [{ id: "wingman", installed: true, pages: { title: "Dating", pages: [{ id: "profile", title: "Profile" }] } }];
    stub((c) => ({ data: c.url === "/api/addons" ? { addons } : page }));
    show();
    expect(await screen.findByRole("heading", { name: "Profile" }, WAIT)).toBeVisible();
    addons = [];
    fireEvent.focus(window);
    expect(await screen.findByText("This add-on is no longer available.", undefined, WAIT)).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to the notebook" })).toHaveAttribute("href", "/dashboard");
    expect(screen.queryByLabelText("About you")).toBeNull();
  });

  describe("a stopped draft and a fresh reading of the page", () => {
    async function conflicted() {
      let serverText = "Old words.";
      let serverBinding = binding;
      const calls = stub((c) => {
        if (!c.url.endsWith("/field")) {
          const fresh = structuredClone(page);
          fresh.parts[0].value = serverText;
          fresh.parts[0].binding = serverBinding;
          return { data: fresh };
        }
        if (c.body.base === "Old words." && serverText !== "Old words.") return { status: 409, data: { state: "conflict", current: serverText } };
        return { data: { state: "saved", value: c.body.value, changed: true } };
      });
      show();
      const box = await screen.findByLabelText("About you", undefined, WAIT);
      serverText = "Someone else.";
      fireEvent.change(box, { target: { value: "Mine." } });
      fireEvent.blur(box);
      expect(await screen.findByText("Someone else.", undefined, WAIT)).toBeInTheDocument();
      return { box, calls, setServer: (text: string) => { serverText = text; }, setBinding: (next: string) => { serverBinding = next; } };
    }

    it("is saved as an ordinary change when the section is back to what the draft started from", async () => {
      const { box, calls, setServer } = await conflicted();
      setServer("Old words.");
      fireEvent.focus(window);
      await waitFor(() => expect(screen.queryByText("Someone else.")).toBeNull(), WAIT);
      expect(box).toHaveValue("Mine.");
      await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/field"))).toHaveLength(2), WAIT);
      expect(calls.filter((c) => c.url.endsWith("/field"))[1].body).toMatchObject({ value: "Mine.", base: "Old words." });
    });

    it("is gone, with no save, when the section now holds the same words as the draft", async () => {
      const { box, calls, setServer } = await conflicted();
      setServer("Mine.");
      fireEvent.focus(window);
      await waitFor(() => expect(screen.queryByText("Someone else.")).toBeNull(), WAIT);
      expect(box).toHaveValue("Mine.");
      expect(calls.filter((c) => c.url.endsWith("/field"))).toHaveLength(1);
    });

    it("stays, with nothing saved, when the field now belongs to another note whose text is the draft's base", async () => {
      const { box, calls, setServer, setBinding } = await conflicted();
      setBinding("another-note-binding");
      setServer("Old words.");
      fireEvent.focus(window);
      await new Promise((r) => setTimeout(r, 400));
      expect(screen.getByRole("button", { name: "Keep mine" })).toBeVisible();
      expect(screen.getByText("Someone else.")).toBeVisible();
      expect(box).toHaveValue("Mine.");
      expect(calls.filter((c) => c.url.endsWith("/field"))).toHaveLength(1);
    });

    it("keeps the draft and the message when another note holds the draft's own words", async () => {
      const { box, calls, setServer, setBinding } = await conflicted();
      setBinding("another-note-binding");
      setServer("Mine.");
      fireEvent.focus(window);
      await new Promise((r) => setTimeout(r, 400));
      expect(screen.getByRole("button", { name: "Keep mine" })).toBeVisible();
      expect(box).toHaveValue("Mine.");
      expect(calls.filter((c) => c.url.endsWith("/field"))).toHaveLength(1);
    });

    it("lets a list come back from a conflict when the section is back to what the draft started from", async () => {
      let restored = false;
      const calls = stub((c) => {
        if (!c.url.endsWith("/field")) {
          const fresh = structuredClone(page);
          if (!restored) fresh.parts[1].items = ["tea", "jam"];
          return { data: fresh };
        }
        if (!restored) return { status: 409, data: { state: "conflict", current: ["tea", "honey"], base: "* tea\n* honey" } };
        return { data: { value: c.body.value } };
      });
      show();
      const box = await screen.findByLabelText("Likes 2", undefined, WAIT);
      fireEvent.change(box, { target: { value: "Mine" } });
      fireEvent.blur(box);
      await screen.findByRole("button", { name: "Keep mine" }, WAIT);
      restored = true;
      fireEvent.focus(window);
      await waitFor(() => expect(screen.queryByRole("button", { name: "Keep mine" })).toBeNull(), WAIT);
      await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/field"))).toHaveLength(2), WAIT);
      expect(calls.filter((c) => c.url.endsWith("/field"))[1].body.value).toEqual(["tea", "Mine"]);
      expect(box).toHaveValue("Mine");
    });

    it("stays when the section holds yet other words", async () => {
      const { box, setServer } = await conflicted();
      setServer("A third text.");
      fireEvent.focus(window);
      await new Promise((r) => setTimeout(r, 300));
      expect(screen.getByRole("button", { name: "Keep mine" })).toBeVisible();
      expect(box).toHaveValue("Mine.");
    });
  });

  it("keeps the person's typing beside the newer text when the section changed meanwhile", async () => {
    const warning = "Saved. The add-on could not be told about it yet.";
    let finishSave!: () => void;
    const hook = new Promise<void>((resolve) => { finishSave = resolve; });
    const calls = stub((c) => {
      if (!c.url.endsWith("/field")) return { data: page };
      if (c.body.base === "Old words.") return { status: 409, data: { state: "conflict", current: "Someone else." } };
      return { data: hook.then(() => ({ state: "saved", value: c.body.value, changed: false, message: warning })) };
    });
    show();
    const box = await screen.findByLabelText("About you", undefined, WAIT);
    fireEvent.change(box, { target: { value: "Mine." } });
    fireEvent.blur(box);
    expect(await screen.findByText("Someone else.", undefined, WAIT)).toBeInTheDocument();
    expect(box).toHaveValue("Mine.");
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Use newer" })).toBeDisabled();
    expect(screen.getByText("Someone else.")).toBeVisible();
    finishSave();
    expect(await screen.findByText(warning, undefined, WAIT)).toBeVisible();
    expect(screen.queryByText("Someone else.")).toBeNull();
    expect(box).toHaveValue("Mine.");
    const saves = calls.filter((c) => c.url.endsWith("/field"));
    expect(saves).toHaveLength(2);
    expect(saves[1].body).toMatchObject({ value: "Mine.", base: "Someone else.", binding });
  });

  it("does not retry a list conflict on blur and uses the exact newer section when keeping the edit", async () => {
    const calls = stub((c) => {
      if (!c.url.endsWith("/field")) return { data: page };
      if (c.body.base === "* tea\n* honey") return { data: { value: c.body.value } };
      return { status: 409, data: { state: "conflict", current: ["tea", "honey"], base: "* tea\n* honey" } };
    });
    show();
    const box = await screen.findByLabelText("Likes 2", undefined, WAIT);
    fireEvent.change(box, { target: { value: "Mine" } });
    fireEvent.blur(box);
    const keep = await screen.findByRole("button", { name: "Keep mine" }, WAIT);
    fireEvent.blur(box);
    expect(calls.filter((c) => c.url.endsWith("/field"))).toHaveLength(1);
    fireEvent.click(keep);
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith("/field")).at(-1)?.body).toMatchObject({
      value: ["tea", "Mine"], base: "* tea\n* honey",
    }), WAIT);
  });

  it("answers an add-on's question in place and reloads the changed page after the answer", async () => {
    let intro = page.intro;
    const long = "A long answer. ".repeat(90) + "This is the end.";
    const calls = stub((c) => {
      if (!c.url.endsWith("/action")) return { data: { ...page, intro } };
      if (!c.body.input.answer) return { data: { state: "ask", message: "Which day?" } };
      intro = "All set.";
      return { data: { state: "done", message: long } };
    });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Go now" }, WAIT));
    const answer = await screen.findByLabelText("Your answer", undefined, WAIT);
    expect(screen.getByText("Which day?")).toBeVisible();
    fireEvent.change(answer, { target: { value: "Monday" } });
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(await screen.findByText("All set.", undefined, WAIT)).toBeVisible();
    expect(screen.getByText("More").closest("details")).toHaveTextContent("This is the end.");
    expect(calls.filter((c) => c.url.endsWith("/action")).at(-1)?.body.input).toEqual({ answer: "Monday" });
  });

  it("says an add-on that was never added is not added and where to add it", async () => {
    stub((c) => ({ data: c.url === "/api/addons" ? { addons: [] } : page }));
    show();
    expect(await screen.findByText("This add-on is not added to your notebook. Add it in Settings, under Add-ons.", undefined, WAIT)).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Settings, Add-ons" })).toHaveAttribute("href", "/dashboard/settings#add-ons");
    expect(screen.queryByText("This add-on is no longer available.")).toBeNull();
  });

  it("shows the server's reason when saving a field finds nothing, and keeps the draft", async () => {
    const reason = "The note this page keeps its text in is not there.";
    stub((c) => c.url.endsWith("/field") ? { status: 404, data: { error: reason } } : { data: page });
    show();
    const box = await screen.findByLabelText("About you", undefined, WAIT);
    fireEvent.change(box, { target: { value: "My draft." } });
    fireEvent.blur(box);
    expect(await screen.findByText(reason + " Your draft is still here.", undefined, WAIT)).toBeVisible();
    expect(box).toHaveValue("My draft.");
  });
});
