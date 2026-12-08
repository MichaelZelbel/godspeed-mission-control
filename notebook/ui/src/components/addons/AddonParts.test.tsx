// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AddonPart, type Api } from "./AddonParts";
import { MemoryRouter } from "react-router-dom";
import { WAIT } from "@/test/wait-limits";

afterEach(cleanup);

const choices = [
  { id: "keep", title: "Keep" },
  { id: "edit", title: "<b>Edit</b>" },
  { id: "skip", title: "Skip" },
];

function showQuestion(managed: boolean, options?: typeof choices) {
  const reply = { state: "ask", message: "What next?", choices: options };
  const submit = vi.fn().mockResolvedValueOnce(reply).mockResolvedValue({ state: "done", message: "Saved." });
  const api: Api = {
    actLegacy: submit,
    act: submit,
    job: vi.fn(),
    observe: vi.fn(),
    stop: vi.fn(),
    answer: vi.fn(),
    upload: vi.fn(),
    save: vi.fn(),
    refresh: vi.fn(),
  };
  render(<AddonPart addon="wingman" part={{
    kind: "action", id: "lookup", title: "Look up", action: "lookup", inputs: [{ id: "name", label: "Name" }],
  }} api={api} listing={managed ? { jobs: [] } : {}} />);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Original" } });
  fireEvent.click(screen.getByRole("button", { name: "Look up" }));
  return submit;
}

it.each(choices)("submits the exact $id choice with the question's original inputs", async ({ id, title }) => {
  for (const managed of [false, true]) {
    const submit = showQuestion(managed, choices);
    const button = await screen.findByRole("button", { name: title }, WAIT);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Edited" } });
    expect(screen.queryByLabelText("Your answer")).toBeNull();
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await screen.findByText("Saved.", {}, WAIT);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][managed ? 1 : 2]).toEqual({ name: "Original", answer: id });
    cleanup();
  }
});

it("keeps the legacy free-text answer and edited input", async () => {
  const submit = showQuestion(false, []);
  fireEvent.change(await screen.findByLabelText("Your answer", {}, WAIT), { target: { value: "Next week" } });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Edited" } });
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  await screen.findByText("Saved.", {}, WAIT);
  expect(submit.mock.calls[1][2]).toEqual({ name: "Edited", answer: "Next week" });
});

it("answers a managed question from the start reply before its first poll finishes", async () => {
  const phase = "9be9daa9-45dd-4662-afe7-f2fc9bab0646";
  const api: Api = {
    actLegacy: vi.fn(),
    act: vi.fn().mockResolvedValue({ state: "ask", message: "Keep this?", job: "attempt-1", phase,
      choices: [{ id: "keep", title: "Keep" }] }),
    job: vi.fn(),
    observe: vi.fn(() => new Promise(() => {})),
    stop: vi.fn(),
    answer: vi.fn().mockResolvedValue({ state: "done", message: "Kept." }),
    upload: vi.fn(),
    save: vi.fn(),
    refresh: vi.fn(),
  };
  const lookup = (jobs: { part: string; job: string }[]) => <AddonPart addon="wingman" part={{
    kind: "action", id: "lookup", title: "Look up", action: "lookup", continuable: true, inputs: [{ id: "name", label: "Name" }],
  }} api={api} listing={{ jobs }} />;
  const { rerender } = render(lookup([]));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Original" } });
  fireEvent.click(screen.getByRole("button", { name: "Look up" }));
  await screen.findByRole("button", { name: "Keep" }, WAIT);
  rerender(lookup([{ part: "lookup", job: "attempt-1" }]));
  fireEvent.click(screen.getByRole("button", { name: "Keep" }));
  await waitFor(() => expect(api.answer).toHaveBeenCalledExactlyOnceWith(
    { part: "lookup", file: undefined, fileAction: undefined }, "attempt-1", phase, "keep"), WAIT);
  expect(await screen.findByText("Kept.", {}, WAIT)).toBeDefined();
});

function makeApi() {
  const act = vi.fn().mockResolvedValue({ state: "done", message: "Made." });
  const actLegacy = vi.fn().mockResolvedValue({ state: "done", message: "Made." });
  const api: Api = { actLegacy, act, job: vi.fn(), observe: vi.fn(), stop: vi.fn(), answer: vi.fn(), upload: vi.fn(), save: vi.fn(), refresh: vi.fn() };
  return { api, act, actLegacy };
}
const railPart = {
  kind: "steps", id: "way", title: "Photos",
  steps: [
    { title: "Choose", state: "done", action: "choose", sub: "Scenes picked" },
    { title: "Make", state: "current", action: "make" },
    { title: "Review", state: "todo", sub: "Choose scenes first" },
    { title: "Share", state: "todo", action: "share" },
  ],
};

it("draws a rail when a step has an action and runs only enabled steps with no inputs", async () => {
  const { api, act } = makeApi();
  render(<AddonPart addon="wingman" part={railPart} api={api} listing={{ jobs: [] }} />);
  expect(screen.getByText("Scenes picked")).toBeTruthy();
  const current = screen.getByRole("button", { name: /Make/ });
  expect(current.getAttribute("aria-current")).toBe("step");
  fireEvent.click(current);
  const review = screen.getByRole("button", { name: /Review/ }) as HTMLButtonElement;
  expect(review.disabled).toBe(true);
  fireEvent.click(review);
  expect(act).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Share/ }));
  await waitFor(() => expect(act).toHaveBeenCalledTimes(1), WAIT);
  expect(act.mock.calls[0][0]).toEqual({ part: "way" });
  expect(act.mock.calls[0][1]).toEqual({});
  expect(act.mock.calls[0][4]).toBe("share");
  await screen.findByText("Made.", {}, WAIT);
});

it("uses the legacy action protocol for a rail on a page without job listings", async () => {
  const { api, actLegacy } = makeApi();
  render(<AddonPart addon="wingman" part={railPart} api={api} listing={{}} />);
  fireEvent.click(screen.getByRole("button", { name: /^Choose/ }));
  await waitFor(() => expect(actLegacy).toHaveBeenCalledWith("way", "choose", {}), WAIT);
});

it("keeps the plain list when no step has an action", () => {
  const { api } = makeApi();
  render(<MemoryRouter><AddonPart addon="wingman" part={{ kind: "steps", id: "way", steps: [{ title: "One", state: "current" }, { title: "Two", state: "todo" }] }}
    api={api} listing={{}} /></MemoryRouter>);
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(screen.getByText("Now")).toBeTruthy();
});

const fileParts = (actions: unknown[]) => ({
  kind: "files", id: "set", title: "Pictures", uploads: [],
  files: [{ id: "one", title: "Beach", state: "", download: "/d", actions }],
  downloadAll: { title: "Download all photos", url: "/all" },
});

it("draws download as an icon link, a remove action as a confirmed bin button, and the download-all title", async () => {
  const { api, act } = makeApi();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<AddonPart addon="wingman" part={fileParts([
    { id: "drop", title: "Remove", confirm: true, icon: "remove" }, { id: "keep", title: "Keep", confirm: false },
  ])} api={api} listing={{ jobs: [] }} />);
  const download = screen.getByRole("link", { name: "Download Beach" });
  expect(download.getAttribute("title")).toBe("Download");
  expect(download.textContent).toBe("");
  expect(screen.getByRole("link", { name: "Download all photos" }).textContent).toBe("Download all photos");
  expect(screen.getByRole("button", { name: "Keep Beach" }).textContent).toBe("Keep");
  const bin = screen.getByRole("button", { name: "Remove Beach" });
  expect(bin.getAttribute("title")).toBe("Remove");
  expect(bin.textContent).toBe("");
  fireEvent.click(bin);
  expect(act).not.toHaveBeenCalled();
  fireEvent.click(bin);
  await waitFor(() => expect(act).toHaveBeenCalledTimes(1), WAIT);
  expect(confirm).toHaveBeenCalledTimes(2);
});
