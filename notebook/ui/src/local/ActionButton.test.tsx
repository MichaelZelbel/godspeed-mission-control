// @vitest-environment jsdom
// 28 December 2026: a press says what happened beside its own button, and a second press while the
// first still works does nothing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ActionButton } from "./ActionButton";
import { WAIT } from "@/test/wait-limits";

afterEach(cleanup);

describe("ActionButton", () => {
  it("runs once for a double click, shows that it works, then says Done beside the button", async () => {
    let finish: () => void = () => {};
    const run = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<ActionButton run={run}>Save it</ActionButton>);
    const button = screen.getByRole("button", { name: "Save it" });
    fireEvent.click(button); fireEvent.click(button);
    expect(run).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Working...");
    finish();
    expect(await screen.findByText("Done.", undefined, WAIT)).toBe(button.nextElementSibling);
    expect(button).toBeEnabled();
  });

  it("says the error beside the button and lets the person try again", async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error("The server said no.")).mockResolvedValueOnce(undefined);
    render(<ActionButton run={run}>Save it</ActionButton>);
    const button = screen.getByRole("button", { name: "Save it" });
    fireEvent.click(button);
    const alert = await screen.findByRole("alert", undefined, WAIT);
    expect(alert).toHaveTextContent("The server said no.");
    expect(alert).toBe(button.nextElementSibling);
    fireEvent.click(button);
    expect(await screen.findByText("Done.", undefined, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
