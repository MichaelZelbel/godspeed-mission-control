// @vitest-environment jsdom
// 28 December 2026: the add form emptied itself whenever the list of suggested labels changed, also
// while the person was writing an answer.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { EntryForm } from "./EntryForm";
import { WAIT } from "@/test/wait-limits";

vi.mock("./NoteSearchInput", () => ({ NoteSearchInput: () => null }));
afterEach(cleanup);

const props = { categorySlug: null, existingLabels: [], onSave: vi.fn(), onCancel: vi.fn() };

describe("the add form of a profile", () => {
  it("keeps the answer being typed when the suggestions change", () => {
    const { rerender } = render(<EntryForm {...props} suggestedLabels={["Favourite book", "Favourite food"]} />);
    fireEvent.change(screen.getByPlaceholderText("Your answer..."), { target: { value: "A long answer I am still writing" } });
    rerender(<EntryForm {...props} suggestedLabels={["Favourite food"]} />);
    expect(screen.getByPlaceholderText("Your answer...")).toHaveValue("A long answer I am still writing");
  });

  it("starts empty again after a save", async () => {
    const onSave = vi.fn(async () => {});
    render(<EntryForm {...props} onSave={onSave} suggestedLabels={["Favourite book"]} />);
    fireEvent.change(screen.getByPlaceholderText("Your answer..."), { target: { value: "Dune" } });
    fireEvent.click(screen.getByRole("button", { name: /save|add/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1), WAIT);
    await waitFor(() => expect(screen.getByPlaceholderText("Your answer...")).toHaveValue(""), WAIT);
  });
});
