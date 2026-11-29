// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AddonPart, type Api } from "./AddonParts";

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
    const button = await screen.findByRole("button", { name: title });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Edited" } });
    expect(screen.queryByLabelText("Your answer")).toBeNull();
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await screen.findByText("Saved.");
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][managed ? 1 : 2]).toEqual({ name: "Original", answer: id });
    cleanup();
  }
});

it("keeps the legacy free-text answer and edited input", async () => {
  const submit = showQuestion(false, []);
  fireEvent.change(await screen.findByLabelText("Your answer"), { target: { value: "Next week" } });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Edited" } });
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  await screen.findByText("Saved.");
  expect(submit.mock.calls[1][2]).toEqual({ name: "Edited", answer: "Next week" });
});
