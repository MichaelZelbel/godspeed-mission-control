// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
const action = (id: string, label = id, input?: Record<string, string>) => ({ kind: "action", id, action: id, label, input });
const page = (stage: number, parts: Part[], locked: Record<string, string> = {}, jobs: { part: string; job: string }[] = []) => ({
  id: "photos",
  title: "Photos",
  parts: [{ kind: "steps", id: "photo-guide", steps: [
    ["references", "Add photos"], ["scenes", "Choose scenes"], ["making", "Make photos"], ["results", "Your photos"],
  ].map(([id, title], index) => ({ id, title, state: index === stage ? "current" : "done", reason: locked[id] })) }, action("photos-stage"), ...parts],
  jobs,
});
const results = {
  kind: "files", id: "photos", title: "Your photos (1)", description: "Square, the shape Feeld uses, your main app.",
  files: [{
    id: "first", title: "1. First photo", shape: "1:1", preview: "/photo", download: "/photo?download=1",
    actions: [{ id: "drop", title: "Remove", confirm: true }, { id: "redo", title: "Make another like this", confirm: false }],
  }],
  uploads: [],
};
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("routes the same scoped action from the rail, Back, Next, and the make-more tile", async () => {
  const client = api();
  const view = render(<WingmanPhotos page={page(1, [], { making: "Choose scenes first" })} api={client} />);
  const rail = screen.getByRole("navigation", { name: "Photo steps" });
  expect(within(rail).getByRole("button", { name: /Choose scenes You are here/ })).toHaveAttribute("aria-current", "step");
  expect(within(rail).getByRole("button", { name: /Make photos Choose scenes first/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: /Next: Make photos/ })).toBeDisabled();
  const check = async (label: RegExp, target: string, index: number) => {
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(client.act).toHaveBeenNthCalledWith(index, { part: "photos-stage" }, { stage: target }, null, undefined, "photos-stage"), WAIT);
    await screen.findByText("Done.", undefined, WAIT);
  };
  await check(/Back: Add photos/, "references", 1);
  view.rerender(<WingmanPhotos page={page(0, [])} api={client} />);
  await check(/Next: Choose scenes/, "scenes", 2);
  view.rerender(<WingmanPhotos page={page(3, [results])} api={client} />);
  await check(/Make more photos/, "scenes", 3);
  await check(/^Add photos Ready/, "references", 4);
});

it("uploads from the add tile and uses the declared next reference slot", async () => {
  const client = api();
  render(<WingmanPhotos page={page(0, [{
    kind: "files", id: "photo-references", files: [], uploads: [{ kind: "front", title: "Add photo", url: "/upload/front" }],
  }])} api={client} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a photo" }));
  const photo = new File(["photo"], "me.jpg", { type: "image/jpeg" });
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [photo] } });
  await waitFor(() => expect(client.upload).toHaveBeenCalledWith("/upload/front", photo), WAIT);
  expect(await screen.findByText("Photo added.", undefined, WAIT)).toBeVisible();
});

it("shows the recorded shape and icon download, cancels cleanly, and removes with one confirmation", async () => {
  const client = api();
  render(<WingmanPhotos page={page(3, [results])} api={client} />);
  expect(screen.getByRole("img", { name: "1. First photo" })).toHaveClass("aspect-square");
  expect(screen.getByRole("link", { name: "Download 1. First photo" })).toHaveAttribute("href", "/photo?download=1");
  const bin = screen.getByRole("button", { name: "Remove 1. First photo" });
  fireEvent.click(bin);
  expect(screen.getByRole("button", { name: "Keep it" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
  expect(client.act).not.toHaveBeenCalled();
  expect(bin).toHaveFocus();
  fireEvent.click(bin);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(client.act).toHaveBeenCalledExactlyOnceWith(
    { part: "photos", file: "first", fileAction: "drop" }, {}, null, true, undefined,
  ), WAIT);
});

it("hands Download all off once to the refreshed archive listing and leaves the link available", async () => {
  const client = api();
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const download = action("photos-download-all", "Download all photos");
  const view = render(<WingmanPhotos page={page(3, [results, download])} api={client} />);
  fireEvent.click(screen.getByRole("button", { name: "Download all photos" }));
  await screen.findByText("Waiting for the download link…", undefined, WAIT);
  expect(click).not.toHaveBeenCalled();
  view.rerender(<WingmanPhotos page={page(3, [{ ...results, downloadAll: { title: "dating-photos.zip", url: "/archive" } }, download])} api={client} />);
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1), WAIT);
  expect(client.act).toHaveBeenCalledExactlyOnceWith({ part: "photos-download-all" }, {}, null, undefined, "photos-download-all");
  expect(screen.getByRole("link", { name: "dating-photos.zip" })).toHaveAttribute("href", "/archive");
});

it("keeps a failed scene in Your photos with no ready files and retries using the declared scene", async () => {
  const client = api();
  render(<WingmanPhotos page={page(3, [
    { ...results, title: "Your photos (0)", files: [] },
    action("photos-download-all", "Download all photos"),
    { kind: "steps", id: "photo-failures", steps: [{ id: "dressed-up", title: "Dressed up", state: "todo", status: "failed", reason: "Face check failed" }] },
    action("photos-redo-dressed-up", "Try again", { scene: "dressed-up" }),
    action("photos-forget-dressed-up", "Forget this scene", { scene: "dressed-up", round: "round" }),
  ])} api={client} />);
  expect(screen.getByRole("button", { name: "Download all photos" })).toBeDisabled();
  expect(screen.getByText("Face check failed")).toBeVisible();
  expect(screen.getByRole("button", { name: "Forget this scene" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(client.act).toHaveBeenCalledExactlyOnceWith(
    { part: "photos-redo-dressed-up" }, { scene: "dressed-up" }, null, undefined, "photos-redo-dressed-up",
  ), WAIT);
});

it("observes the making scope after navigating back and reloading", async () => {
  const client = api();
  render(<WingmanPhotos page={page(0, [action("photos-make", "Make 1 photo")], {}, [{ part: "photos-make", job: "round" }])} api={client} />);
  await waitFor(() => expect(client.observe).toHaveBeenCalledWith({ part: "photos-make" }, "round"), WAIT);
  expect(screen.queryByRole("button", { name: "Make 1 photo" })).not.toBeInTheDocument();
});
