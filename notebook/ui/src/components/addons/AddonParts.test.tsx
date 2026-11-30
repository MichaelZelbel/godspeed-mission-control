// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AddonPart, type Api } from "./AddonParts";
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
