// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { toast } from "sonner";
import { ADDON_REFRESH_MS } from "@/lib/addon-pages";
import AddonPage from "./AddonPage";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = "/api/addons/wingman";
const page = api + "/pages/photos";
const files = page + "/files/set";
const item = files + "/item/one";
const job = api + "/job/attempt-1";
const scope = "?page=photos&part=suggest";
const parts = [
  { kind: "files", id: "set", title: "Pictures", files: [
    { id: "one", title: "On the beach", state: "Kept", preview: item, download: item + "?download=1", actions: [
      { id: "keep", title: "Keep", confirm: false }, { id: "drop", title: "Drop", confirm: true },
    ] },
  ], uploads: [{ kind: "photo", title: "Add a photo", url: files + "/upload/photo" }],
  downloadAll: { title: "photos.zip", url: files + "/archive" } },
  { kind: "action", id: "suggest", label: "Suggest", inputs: [{ id: "theme", label: "Theme" }] },
  { kind: "action", id: "other", label: "Other action" },
];
type Call = { url: string; body?: unknown };
type Reply = { data: unknown; status?: number };
function stub(handle: (call: Call) => Reply | undefined | Promise<Reply | undefined>, listed: () => string | undefined = () => undefined) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    const call = { url, body };
    calls.push(call);
    const active = listed();
    const answer = await handle(call) ?? { data: url === page
      ? { id: "photos", title: "Your photos", parts, jobs: active ? [{ part: "suggest", job: active }] : [] }
      : {} };
    const status = answer.status ?? 200;
    return { ok: status < 400, status, json: async () => answer.data };
  });
  return calls;
}
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await tick();
};
async function show() {
  render(<MemoryRouter initialEntries={["/dashboard/addons/wingman/photos"]}>
    <Routes><Route path="/dashboard/addons/:id/:page" element={<AddonPage />} /></Routes>
  </MemoryRouter>);
  await tick();
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("uses listed pictures, confirms removal, and retains a failed upload selection for retry", async () => {
  vi.useFakeTimers();
  let uploads = 0;
  const calls = stub(({ url, body }) => {
    if (url === page && uploads >= 2) {
      const pictures = parts[0];
      return { data: { id: "photos", title: "Your photos", parts: [
        { ...pictures, files: [{ ...pictures.files![0], id: "new", title: "New portrait", state: "New" }, ...pictures.files!] },
        ...parts.slice(1),
      ] } };
    }
    if (url === files + "/upload/photo") return { data: ++uploads === 1
      ? { state: "failed", message: "Could not keep the photo." }
      : { state: "done", message: "Photo uploaded." } };
    if (url === api + "/action") return { data: { state: "done", message: (body as {fileAction: string}).fileAction === "keep" ? "Photo kept." : "Photo updated." } };
  });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  await show();
  expect(screen.getByRole("img", { name: "On the beach" })).toHaveAttribute("src", item);
  expect(screen.getByRole("heading", { name: "On the beach" })).toBeVisible();
  expect(screen.getByText("Kept")).toBeVisible();
  expect(screen.getByRole("link", { name: "Download On the beach" })).toHaveAttribute("href", item + "?download=1");
  expect(screen.getByRole("link", { name: /Download all/ })).toHaveAttribute("href", files + "/archive");
  await click("Drop On the beach");
  expect(calls.filter(c => c.url === api + "/action")).toHaveLength(0);
  await click("Keep On the beach");
  await click("Drop On the beach");
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(calls.filter(c => c.url === api + "/action").map(c => c.body)).toEqual([
    { page: "photos", part: "set", file: "one", fileAction: "keep", confirmed: false, input: {}, previous: null },
    { page: "photos", part: "set", file: "one", fileAction: "drop", confirmed: true, input: {}, previous: null },
  ]);
  expect(screen.getByText("Photo updated.")).toBeVisible();
  expect(toast.success).toHaveBeenCalledWith("Photo updated.");

  const file = new File(["picture"], "one.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("Add a photo"), { target: { files: [file] } });
  await click("Upload");
  expect(screen.getByText("Could not keep the photo.")).toBeVisible();
  expect(toast.error).toHaveBeenCalledWith("Could not keep the photo.");
  await tick(2000);
  expect(uploads).toBe(1);
  await click("Upload");
  expect(screen.getByText("Photo uploaded.")).toBeVisible();
  const oldCard = screen.getByRole("heading", { name: "On the beach" }).parentElement!.parentElement!;
  const newCard = screen.getByRole("heading", { name: "New portrait" }).parentElement!.parentElement!;
  expect(within(oldCard).getByText("Photo kept.")).toBeVisible();
  expect(within(newCard).queryByText("Photo kept.")).toBeNull();
  expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();
  const bodies = calls.filter(c => c.url === files + "/upload/photo").map(c => c.body);
  expect(bodies).toHaveLength(2);
  for (const body of bodies) {
    expect(body).toBeInstanceOf(FormData);
    if (body instanceof FormData) expect(body.get("file")).toBe(file);
  }
});

it.each([
  { jobs: undefined, failure: "The add-on did not answer." },
  { jobs: [], failure: "Could not suggest photos." },
  { jobs: [{ part: "other", job: "other-attempt" }], failure: "Could not suggest photos." },
])("shows '$failure' and retries an unlisted job with jobs $jobs", async ({ jobs, failure }) => {
  vi.useFakeTimers();
  let starts = 0;
  let current = { state: "working", message: "Looking at photos.", progress: 0.25 };
  const calls = stub(({ url }) => {
    if (url === page) return { data: { id: "photos", title: "Your photos", parts, jobs } };
    if (url === api + "/action") return { data: { state: "working", job: "attempt-" + ++starts, message: "" } };
    if (url === job + scope) return { data: current };
    if (url === api + "/job/attempt-2" + scope) return { data: { state: "done", message: "Suggestions ready." } };
    if (url === api + "/job/other-attempt?page=photos&part=other") return { data: { state: "working", message: "Other work in progress." } };
  });
  await show();
  await click("Suggest");
  expect(screen.getByText("Looking at photos.")).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
  expect(screen.getByRole("button", { name: "Suggest" })).toBeDisabled();
  expect(screen.queryAllByRole("button", { name: "Stop" })).toHaveLength(jobs?.length ?? 0);
  current = { state: "failed", message: failure, progress: 0.25 };
  await tick(2000);
  expect(screen.getByText(failure)).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeEnabled();
  await click("Suggest");
  expect(calls.filter(c => c.url === api + "/action").at(-1)?.body).toMatchObject({ previous: "attempt-1" });
  expect(screen.getByText("Suggestions ready.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeEnabled();
  expect(calls.filter(c => c.url === job + scope).length).toBeGreaterThanOrEqual(2);
});

it("shows the acknowledged job result while the page listing fails", async () => {
  vi.useFakeTimers();
  let started = false, done = false;
  const calls = stub(({ url }) => {
    if (url === page && started) return { status: 503, data: { error: "Page unavailable" } };
    if (url === api + "/action") {
      started = true;
      return { data: { state: "working", job: "attempt-1", message: "Looking at photos." } };
    }
    if (url === job + scope) return { data: done
      ? { state: "done", message: "Suggestions ready." }
      : { state: "working", message: "Still looking." } };
  });
  await show();
  await click("Suggest");
  expect(screen.getByText("Page unavailable")).toBeVisible();
  expect(screen.getByText("Still looking.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Other action" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  done = true;
  await tick(2000);
  expect(screen.getByText("Page unavailable")).toBeVisible();
  expect(screen.getByText("Suggestions ready.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeEnabled();
  expect(calls.filter(({ url }) => url === api + "/action")).toHaveLength(1);
});

it("shows progress immediately while the add-on is still starting the job", async () => {
  vi.useFakeTimers();
  let answer!: (value: Reply) => void;
  stub(({ url }) => {
    if (url === api + "/action") return new Promise(resolve => { answer = resolve; });
    if (url === job + scope) return { data: { state: "working", message: "Making your photos." } };
  });
  await show();
  fireEvent.click(screen.getByRole("button", { name: "Suggest" }));
  expect(screen.getByText("Working…")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeDisabled();
  answer({ data: { state: "working", job: "attempt-1", message: "Making your photos." } });
  await tick();
  expect(screen.getByText("Making your photos.")).toBeVisible();
});

it("re-enables a stalled unlisted job's button and retries with the same job ID", async () => {
  vi.useFakeTimers();
  let finished = false;
  let polls = 0;
  const calls = stub(({ url }) => {
    if (url === api + "/action") return { data: { state: "working", job: "attempt-1", message: "" } };
    if (url === job + scope) {
      polls++;
      return { data: finished
        ? { state: "done", message: "Suggestions ready." }
        : { state: "working", message: "Still processing." } };
    }
  });
  await show();
  await click("Suggest");
  await tick(10 * 60_000 - 1);
  expect(screen.getByRole("button", { name: "Suggest" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  await tick(1);
  expect(screen.getByText("The add-on is still working. Use the button again to check its latest state.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeEnabled();
  const pollsAtTimeout = polls;
  await tick(4000);
  expect(polls).toBe(pollsAtTimeout);

  finished = true;
  await click("Suggest");
  expect(calls.filter(({ url }) => url === api + "/action")).toHaveLength(1);
  expect(screen.getByText("Suggestions ready.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeEnabled();
});

it("shows a recovered job's result and releases its button during a listing outage", async () => {
  vi.useFakeTimers();
  let unavailable = false;
  const calls = stub(({ url }) => {
    if (url === page && unavailable) return { status: 404, data: { error: "Page unavailable" } };
    if (url === job + scope) return { data: unavailable
      ? { state: "done", message: "Suggestions ready." }
      : { state: "working", message: "Looking at photos." } };
  }, () => "attempt-1");
  await show();
  expect(screen.getByText("Looking at photos.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Stop" })).toBeEnabled();

  unavailable = true;
  fireEvent.focus(window);
  await tick();
  expect(screen.getByText("Page unavailable")).toBeVisible();
  await tick(2000);
  expect(screen.getByText("Suggestions ready.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(calls.some(({ url }) => url === api + "/action")).toBe(false);
});

it.each([false, true])("reconciles a lost job after restart (replacement listed: %s)", async (replacement) => {
  vi.useFakeTimers();
  let restarted = false;
  let refreshed = false;
  const replacementJob = api + "/job/attempt-2" + scope;
  const calls = stub(({ url }) => {
    if (url === page && restarted && !refreshed) return { status: 503, data: { error: "Notebook is restarting." } };
    if (url === api + "/action") return { data: { state: "working", job: refreshed ? "attempt-2" : "attempt-1", message: "" } };
    if (url === job + scope) return restarted
      ? { status: 404, data: { error: "That job is no longer listed." } }
      : { data: { state: "working", message: "Looking at photos." } };
    if (url === replacementJob) return { data: replacement
      ? { state: "working", message: "Following the new attempt." }
      : { state: "done", message: "Suggestions ready." } };
  }, () => refreshed && replacement ? "attempt-2" : undefined);
  await show();
  await click("Suggest");
  expect(screen.getByText("Looking at photos.")).toBeVisible();

  restarted = true;
  await tick(2000);
  expect(screen.getByText("The notebook can no longer follow this job.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeDisabled();

  refreshed = true;
  await tick(ADDON_REFRESH_MS);
  if (replacement) {
    expect(screen.getByText("Following the new attempt.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Suggest" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Stop" })).toBeEnabled();
    expect(calls.filter(c => c.url === api + "/action")).toHaveLength(1);
  } else {
    expect(screen.getByText("The notebook can no longer follow this job.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Suggest" })).toBeEnabled();
    await click("Suggest");
    expect(calls.filter(c => c.url === api + "/action").at(-1)?.body).toMatchObject({ previous: null });
    expect(screen.getByText("Suggestions ready.")).toBeVisible();
  }
});

it("recovers progress, retries transient observations, and stops and restarts beside the same button", async () => {
  vi.useFakeTimers();
  let listed = "attempt-1", polls = 0, stopRequests = 0;
  let current = { state: "working", message: "Looking at photos.", progress: 0.5 };
  const calls = stub(({ url, body }) => {
    if (url === job + scope) {
      if (++polls === 2) return { status: 503, data: {} };
      return { data: current };
    }
    if (url === job + "/stop") {
      expect(body).toEqual({ page: "photos", part: "suggest" });
      if (++stopRequests === 1) return { status: 503, data: {} };
      current = { state: "failed", message: "Stopped.", progress: 0.5 };
      return { data: current };
    }
    if (url === api + "/action") {
      if (body && typeof body === "object" && "part" in body && body.part === "other") return { data: { state: "done", message: "Other action done." } };
      expect(body).toMatchObject({ part: "suggest", previous: "attempt-1" });
      listed = "attempt-2";
      return { data: { state: "working", job: listed, message: "" } };
    }
    if (url === api + "/job/attempt-2" + scope) return { data: { state: "done", message: "Suggestions ready." } };
  }, () => listed);

  await show();
  expect(screen.getByText("Looking at photos.")).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
  expect(screen.getByRole("button", { name: "Suggest" })).toBeDisabled();
  expect(calls.filter(c => c.body !== undefined)).toEqual([]);
  await click("Other action");
  expect(screen.getByText("Other action done.")).toBeVisible();
  expect(polls).toBe(1);
  await tick(2000);
  expect(screen.getByText("Reconnecting to the add-on…")).toBeVisible();
  await click("Stop");
  expect(screen.getByRole("button", { name: "Stop" })).toBeEnabled();
  await tick(2000);
  expect(screen.getByText("Looking at photos.")).toBeVisible();
  await click("Stop");
  await tick(2000);
  expect(screen.getByText("Stopped.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeEnabled();
  const settled = polls;
  await tick(4000);
  expect(polls).toBe(settled);

  const suggest = screen.getByRole("button", { name: "Suggest" });
  act(() => { fireEvent.click(suggest); fireEvent.click(suggest); });
  await tick();
  expect(screen.getByText("Suggestions ready.")).toBeVisible();
  expect(calls.filter(c => c.url === api + "/action")).toHaveLength(2);
  expect(toast.success).toHaveBeenCalledTimes(1);
});

it("answers a managed question using its original inputs and predecessor", async () => {
  vi.useFakeTimers();
  let actions = 0;
  const calls = stub(({ url }) => {
    if (url === job + scope) return { data: { state: "done", message: "Previous result." } };
    if (url === api + "/action") return { data: ++actions === 1
      ? { state: "ask", message: "Which photo?" }
      : { state: "done", message: "Photo chosen." } };
  }, () => "attempt-1");
  await show();
  fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "Travel" } });
  await click("Suggest");
  expect(screen.getByText("Which photo?")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "Food" } });
  fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "Beach" } });
  await click("Answer");
  expect(calls.filter(c => c.url === api + "/action").at(-1)?.body).toMatchObject({
    previous: "attempt-1", input: { theme: "Travel", answer: "Beach" },
  });
  expect(screen.getByText("Photo chosen.")).toBeVisible();
});

it("answers a recovered waiting attempt and observes its new phase without changing job IDs", async () => {
  vi.useFakeTimers();
  const phase = "91e778c5-a8a3-4311-9c22-737d3d7e7343";
  const resumedPhase = "90409d3c-6b55-4766-88cb-4343398ef983";
  const waiting = { state: "ask", job: "attempt-1", phase, message: "Which photo?", choices: [{ id: "beach", title: "Keep <the beach>" }] };
  const working = { state: "working", job: "attempt-1", phase: resumedPhase, message: "Resumed." };
  let resumed = false, polls = 0;
  let finishOldPoll: ((reply: Reply) => void) | undefined;
  const calls = stub(({ url }) => {
    if (url === job + scope) {
      if (++polls === 2) return new Promise(resolve => { finishOldPoll = resolve; });
      return { data: resumed ? working : waiting };
    }
    if (url === job + "/answer") {
      resumed = true;
      return { data: working };
    }
    if (url === job + "/stop") return { data: { state: "failed", message: "Stopped." } };
  }, () => "attempt-1");
  await show();
  expect(screen.getByRole("button", { name: "Suggest" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Stop" })).toBeEnabled();
  await tick(2000);
  expect(finishOldPoll).toBeDefined();
  await click("Keep <the beach>");
  expect(calls.find(call => call.url === job + "/answer")?.body).toEqual({
    page: "photos", part: "suggest", phase, answer: "beach",
  });
  expect(calls.some(call => call.url === api + "/action")).toBe(false);
  expect(polls).toBe(3);
  await act(async () => finishOldPoll?.({ data: waiting }));
  expect(screen.queryByRole("button", { name: "Keep <the beach>" })).toBeNull();
  await click("Stop");
  expect(calls.find(call => call.url === job + "/stop")?.body).toEqual({ page: "photos", part: "suggest", phase: resumedPhase });
  expect(screen.getByText("Stopped.")).toBeVisible();
});

it("shows a replacement job's result after a previous immediate reply", async () => {
  vi.useFakeTimers();
  let listed: string | undefined;
  stub(({ url }) => {
    if (url === api + "/action") return { data: { state: "done", message: "Immediate reply." } };
    if (url === job + scope) return { data: { state: "done", message: "New job result." } };
  }, () => listed);
  await show();
  await click("Suggest");
  expect(screen.getByText("Immediate reply.")).toBeVisible();
  listed = "attempt-1";
  fireEvent.focus(window);
  await tick();
  expect(screen.getByText("New job result.")).toBeVisible();
  expect(screen.queryByText("Immediate reply.")).toBeNull();
});

it("keeps a per-file acknowledgement during a page outage and applies the terminal Stop reply", async () => {
  vi.useFakeTimers();
  let started = false, listingBack = false, stopped = false, actions = 0;
  const fileScope = { part: "set", file: "one", fileAction: "keep" };
  const calls = stub(({ url, body }) => {
    if (url === page && started) return listingBack
      ? { data: { id: "photos", title: "Your photos", parts, jobs: [{ ...fileScope, job: "attempt-1" }] } }
      : { status: 503, data: { error: "Page unavailable" } };
    if (url === api + "/action") {
      if (++actions === 1) return { data: { state: "ask", message: "Which reason?" } };
      expect(body).toMatchObject({ ...fileScope, input: { answer: "Good light" }, previous: null });
      started = true;
      return { data: { state: "working", job: "attempt-1", message: "Scanning photo." } };
    }
    if (url === job + "?" + new URLSearchParams({ page: "photos", ...fileScope })) {
      return stopped ? { status: 503, data: {} } : { data: { state: "working", message: "Half scanned.", progress: 0.5 } };
    }
    if (url === job + "/stop") {
      expect(body).toEqual({ page: "photos", ...fileScope });
      stopped = true;
      return { data: { state: "failed", message: "Scan stopped." } };
    }
  });

  await show();
  await click("Keep On the beach");
  expect(screen.getByText("Which reason?")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "Good light" } });
  await click("Answer");
  expect(screen.getByText("Page unavailable")).toBeVisible();
  expect(screen.getByText("Half scanned.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  listingBack = true;
  fireEvent.focus(window);
  await tick();
  await click("Stop");
  expect(screen.getByText("Scan stopped.")).toBeVisible();
  const observations = calls.filter(({ url }) => url.startsWith(job + "?")).length;
  await tick(4000);
  expect(screen.getByText("Scan stopped.")).toBeVisible();
  expect(calls.filter(({ url }) => url.startsWith(job + "?"))).toHaveLength(observations);
});
