// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { WAIT } from "../../test/wait-limits";
import { WingmanPhotos } from "./WingmanPhotos";
import type { Api, Part } from "./AddonParts";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const done = { state: "done" as const, message: "Done." };
const api = (): Api => ({
  save: vi.fn(),
  actLegacy: vi.fn(async () => done),
  job: vi.fn(async () => done),
  act: vi.fn(async () => done),
  observe: vi.fn(async () => null),
  answer: vi.fn(async () => done),
  stop: vi.fn(async () => done),
  upload: vi.fn(async () => ({ state: "done", message: "Photo added." })),
  refresh: vi.fn(),
});
const guide = { kind: "steps", id: "photo-guide", steps: [
  { title: "1. Add photos", state: "current" },
  { title: "2. Choose scenes", state: "todo" },
  { title: "3. Make photos", state: "todo" },
  { title: "4. Pick favorites", state: "todo" },
] };
const page = (parts: Part[], jobs: { part: string; job: string }[] = []) => ({ id: "photos", title: "Photos", parts, jobs });

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("shows five visual reference slots and uploads directly from an empty slot", async () => {
  const client = api();
  render(<WingmanPhotos page={page([guide, {
    kind: "files", id: "photo-references", files: [{
      id: "ref-1", title: "Reference photo 1", preview: "/one.jpg", download: "/download/ref-1", actions: [{ id: "remove", title: "Remove", confirm: true }],
    }], uploads: [{ kind: "reference", title: "Add photo", url: "/upload" }],
  }, { kind: "action", id: "photos-stage", action: "photos-stage", label: "Choose scenes" }])} api={client} />);

  expect(screen.getByRole("heading", { name: "Make dating photos" })).toBeVisible();
  expect(screen.getByText(/One is enough\. More angles can help\./)).toBeVisible();
  expect(screen.getAllByRole("button", { name: /Add reference photo/ })).toHaveLength(4);
  expect(screen.getByRole("link", { name: "Download Reference photo 1" })).toHaveAttribute("href", "/download/ref-1");
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Choose scenes" }));
  await waitFor(() => expect(client.act).toHaveBeenCalledWith(
    { part: "photos-stage" }, { stage: "scenes" }, null, undefined, "photos-stage",
  ), WAIT);

  const photo = new File(["photo"], "me.jpg", { type: "image/jpeg" });
  fireEvent.click(screen.getByRole("button", { name: "Add reference photo 2" }));
  const picker = document.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(picker, { target: { files: [photo] } });
  await waitFor(() => expect(client.upload).toHaveBeenCalledWith("/upload", photo), WAIT);
  expect(await screen.findByText("Photo added.", undefined, WAIT)).toBeVisible();
});

it("keeps a refused reference removal and its reason beside the photo after refresh", async () => {
  const client = api();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.mocked(client.act).mockResolvedValue({ state: "failed", message: "Wingman could not remove this photo." });
  const referencePage = () => page([{
    kind: "files", id: "photo-references", files: [{
      id: "ref-1", title: "Reference photo 1", preview: "/one.jpg", download: "/download/ref-1",
      actions: [{ id: "remove", title: "Remove", confirm: true }],
    }],
  }]);
  const { rerender } = render(<WingmanPhotos page={referencePage()} api={client} />);

  fireEvent.click(screen.getByRole("button", { name: "Remove Reference photo 1" }));
  expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Wingman could not remove this photo.");
  expect(client.act).toHaveBeenCalledExactlyOnceWith(
    { part: "photo-references", file: "ref-1", fileAction: "remove" }, {}, null, true, undefined,
  );
  rerender(<WingmanPhotos page={referencePage()} api={client} />);
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("img", { name: "Reference photo 1" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Download Reference photo 1" })).toHaveAttribute("href", "/download/ref-1");
});

it("shows named scene cards, accepts only a stated activity, and makes the selected count", async () => {
  const client = api();
  render(<WingmanPhotos page={page([guide,
    { kind: "text", id: "photo-scene-help" },
    { kind: "choice", id: "photo-idea-lead", action: "photo-answer", value: "yes", title: "Lead" },
    { kind: "choice", id: "photo-idea-full-length", action: "photo-answer", value: "yes", title: "Full length" },
    { kind: "choice", id: "photo-idea-dressed-up", action: "photo-answer", value: "yes", title: "Dressed up" },
    { kind: "action", id: "photos-own", action: "photos-own", inputs: [{ id: "scene", label: "Scene" }] },
    { kind: "action", id: "photos-stage", action: "photos-stage", label: "Back" },
    { kind: "action", id: "photos-make", action: "photos-make", label: "Make", input: { scenes: "lead,full-length,dressed-up" } },
  ])} api={client} />);

  expect(screen.getByRole("heading", { name: "Choose the photos you want" })).toBeVisible();
  expect(screen.getByRole("button", { name: /First photo/ })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Make 3 photos" })).toBeVisible();
  expect(screen.queryByText(/laptop|headset|golf/i)).not.toBeInTheDocument();
  expect(screen.queryByRole("radio")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Back to photos" }));
  await waitFor(() => expect(client.act).toHaveBeenCalledWith(
    { part: "photos-stage" }, { stage: "references" }, null, undefined, "photos-stage",
  ), WAIT);

  fireEvent.click(screen.getByRole("button", { name: "First photo Close-up, looking at the camera, in natural light." }));
  await waitFor(() => expect(client.act).toHaveBeenCalledWith(
    { part: "photo-idea-lead" }, { choice: "no" }, null, undefined, "photo-answer",
  ), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "Make 3 photos" }));
  await waitFor(() => expect(client.act).toHaveBeenCalledWith(
    { part: "photos-make" }, { scenes: "lead,full-length,dressed-up" }, null, undefined, "photos-make",
  ), WAIT);

  fireEvent.change(screen.getByLabelText("Add a real activity"), { target: { value: "Cooking dinner" } });
  fireEvent.click(screen.getByRole("button", { name: "Choose activity" }));
  await waitFor(() => expect(client.act).toHaveBeenCalledWith(
    { part: "photos-own" }, { scene: "Cooking dinner" }, null, undefined, "photos-own",
  ), WAIT);
});

it("does not offer generation when no scene is selected", () => {
  render(<WingmanPhotos page={page([guide,
    { kind: "text", id: "photo-scene-help" },
    { kind: "choice", id: "photo-idea-lead", action: "photo-answer", value: "no", title: "Lead" },
    { kind: "action", id: "photos-make", action: "photos-make", label: "Make" },
  ])} api={api()} />);
  expect(screen.getByRole("button", { name: "Choose at least one" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /Make \d+ photos?/ })).not.toBeInTheDocument();
});

it("shows same-page progress, every item state, and inline review actions", async () => {
  const client = api();
  render(<WingmanPhotos page={page([
    { kind: "steps", id: "photo-progress", steps: [
      { id: "lead", fileId: "photo-1", title: "First photo: Ready", status: "done", state: "done" },
      { id: "full-length", title: "Full-length: Making", status: "making", state: "current" },
      { id: "dressed-up", title: "Dressed up: Waiting", status: "waiting", state: "todo" },
    ] },
    { kind: "action", id: "photos-make", action: "photos-make", continuable: true },
    { kind: "files", id: "photos", files: [
      { id: "old-kept", title: "Older kept portrait", preview: "/old.jpg", state: "kept" },
      {
        id: "photo-1", title: "1. First photo", preview: "/result.jpg", state: "Ready",
        actions: [{ id: "keep", title: "Keep", confirm: false }, { id: "remove", title: "Remove", confirm: true }],
      },
    ] },
  ], [{ part: "photos-make", job: "job-1" }])} api={client} />);

  expect(screen.getByRole("heading", { name: "Making your dating photos" })).toBeVisible();
  expect(screen.getByText("Making photo 2 of 3")).toBeVisible();
  expect(screen.getAllByText("Ready").length).toBeGreaterThan(0);
  expect(screen.getByText("making", { selector: "span.capitalize" })).toBeVisible();
  expect(screen.getByText("waiting", { selector: "span.capitalize" })).toBeVisible();
  expect(screen.getByRole("img", { name: "New first photo" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Keep 1. First photo" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Remove 1. First photo" })).toBeVisible();
  expect(screen.queryByText("Older kept portrait")).not.toBeInTheDocument();
  expect(screen.getByText("You can leave this page. Your photos will stay here when they are ready.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Keep 1. First photo" }));
  await waitFor(() => expect(client.act).toHaveBeenCalledWith(
    { part: "photos", file: "photo-1", fileAction: "keep" }, {}, null, false, undefined,
  ), WAIT);
});

it("shows every current-set result slot, the failure reason and its exact retry", async () => {
  const client = api();
  render(<WingmanPhotos page={page([
    guide,
    { kind: "steps", id: "photo-progress", steps: [
      { id: "lead", fileId: "photo-1", title: "First photo: Ready", status: "done", state: "done" },
      { id: "full-length", fileId: "photo-2", title: "Full-length: Ready", status: "done", state: "done" },
      {
        id: "dressed-up", title: "Dressed up: Could not make (The face did not match.)",
        status: "failed", failure: "checks", reason: "The face did not match.", state: "todo",
      },
    ] },
    { kind: "files", id: "photos", files: [
      { id: "old-kept", title: "Older kept beach photo", preview: "/old.jpg", state: "kept" },
      { id: "photo-1", title: "1. First photo", preview: "/first.jpg", state: "new" },
      { id: "photo-2", title: "2. Full-length", preview: "/full.jpg", state: "new" },
    ] },
    {
      kind: "action", id: "photos-redo-dressed-up", action: "photos-redo-dressed-up",
      label: "Retry Dressed up", input: { scene: "dressed-up", app: "" }, jobBacked: true,
    },
  ])} api={client} />);

  expect(screen.getByRole("heading", { name: "Pick your favorites" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "New first photo" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Full-length" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Dressed up" })).toBeVisible();
  expect(screen.getByText("The face did not match.")).toBeVisible();
  expect(screen.queryByText("Older kept beach photo")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Retry Dressed up" }));
  await waitFor(() => expect(client.act).toHaveBeenCalledWith(
    { part: "photos-redo-dressed-up" }, { scene: "dressed-up", app: "" }, null, undefined, "photos-redo-dressed-up",
  ), WAIT);
});


it.each([
  { status: "making", heading: "Making your dating photos" },
  { status: "waiting", heading: "Making your dating photos" },
  { status: "failed", heading: "Pick your favorites" },
] as const)("shows a failed scene and its scoped retry when another scene is $status and there are no result files", async ({ status, heading }) => {
  const client = api();
  render(<WingmanPhotos page={page([
    { kind: "steps", id: "photo-progress", steps: [
      { id: "lead", title: "First photo", status, state: status === "making" ? "current" : "todo" },
      { id: "dressed-up", title: "Dressed up", status: "failed", reason: "The face did not match.", state: "todo" },
    ] },
    { kind: "action", id: "photos-redo-lead", label: "Retry First photo", action: "photos-redo-lead" },
    {
      kind: "action", id: "photos-redo-dressed-up", action: "photos-redo-dressed-up",
      label: "Retry Dressed up", input: { scene: "dressed-up", app: "" },
    },
  ])} api={client} />);

  expect(screen.getByRole("heading", { name: heading })).toBeVisible();
  expect(screen.getByText("The face did not match.")).toBeVisible();
  expect(Boolean(screen.queryByRole("button", { name: "Retry First photo" }))).toBe(status === "failed");
  fireEvent.click(screen.getByRole("button", { name: "Retry Dressed up" }));
  await waitFor(() => expect(client.act).toHaveBeenCalledExactlyOnceWith(
    { part: "photos-redo-dressed-up" }, { scene: "dressed-up", app: "" }, null, undefined, "photos-redo-dressed-up",
  ), WAIT);
});

it.each(["making", "favorites"] as const)("binds the %s preview, Download and Remove to the declared generation", async (view) => {
  const client = api();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const title = "1. First photo";
  const files = ["previous", "current"].map(id => ({
    id, title, preview: `/${id}.jpg`, download: `/download/${id}`, state: "kept",
    actions: [{ id: "remove", title: "Remove", confirm: true }],
  }));
  const generation = (fileId: string, both: boolean) => page([
    { kind: "steps", id: "photo-progress", steps: [
      { id: "lead", fileId, title: "First photo: Ready", status: "done", state: "done" },
      ...(view === "making" ? [{ id: "full-length", title: "Full-length: Waiting", state: "todo" }] : []),
    ] },
    { kind: "files", id: "photos", files: both ? files : [files[0]] },
  ]);
  const { rerender } = render(<WingmanPhotos page={generation("previous", false)} api={client} />);

  for (const id of ["previous", "current"]) {
    rerender(<WingmanPhotos page={generation(id, id === "current")} api={client} />);
    expect(screen.getByRole("img", { name: "New first photo" })).toHaveAttribute("src", `/${id}.jpg`);
    expect(screen.getByRole("link", { name: `Download ${title}` })).toHaveAttribute("href", `/download/${id}`);
    fireEvent.click(screen.getByRole("button", { name: `Remove ${title}` }));
    await waitFor(() => expect(client.act).toHaveBeenLastCalledWith(
      { part: "photos", file: id, fileAction: "remove" }, {}, null, true, undefined,
    ), WAIT);
    await waitFor(() => expect(screen.getByRole("button", { name: `Remove ${title}` })).toBeEnabled(), WAIT);
  }

  rerender(<WingmanPhotos page={generation("current", false)} api={client} />);
  expect(screen.getByText("unavailable")).toBeVisible();
  if (view === "making") expect(screen.getByText("0 ready")).toBeVisible();
  expect(screen.queryByRole("img", { name: "New first photo" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: `Remove ${title}` })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: `Download ${title}` })).not.toBeInTheDocument();
});

it.each(["making", "favorites"] as const)("hides older photos when the %s run has no file IDs", (view) => {
  render(<WingmanPhotos page={page([
    { kind: "steps", id: "photo-progress", steps: [
      { id: "lead", title: "First photo: Ready", status: "done", state: "done" },
      ...(view === "making" ? [{ id: "full-length", title: "Full-length: Waiting", state: "todo" }] : []),
    ] },
    { kind: "files", id: "photos", files: [
      { id: "previous", title: "1. First photo", preview: "/previous.jpg", download: "/download/previous" },
    ] },
  ])} api={api()} />);

  expect(screen.getByText("unavailable")).toBeVisible();
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Download/ })).not.toBeInTheDocument();
  if (view === "making") expect(screen.getByText("0 ready")).toBeVisible();
});

it("lists standalone legacy files with their individual actions", async () => {
  const client = api();
  render(<WingmanPhotos page={page([
    { kind: "files", id: "photos", files: ["previous", "current"].map(id => ({
      id, title: "1. First photo", preview: `/${id}.jpg`,
      actions: [{ id: "remove", title: "Remove", confirm: false }],
    })) },
  ])} api={client} />);

  expect(screen.queryByRole("img", { name: "New first photo" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("img", { name: "1. First photo" }).map(img => img.getAttribute("src")))
    .toEqual(["/previous.jpg", "/current.jpg"]);
  fireEvent.click(screen.getAllByRole("button", { name: "Remove 1. First photo" })[1]);
  await waitFor(() => expect(client.act).toHaveBeenCalledExactlyOnceWith(
    { part: "photos", file: "current", fileAction: "remove" }, {}, null, false, undefined,
  ), WAIT);
});
