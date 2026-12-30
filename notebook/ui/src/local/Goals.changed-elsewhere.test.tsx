// @vitest-environment jsdom
// A change to a goal from the Goals page names the version of the goal the page is showing, so a
// goal changed on another computer in the meantime is refused instead of being written over.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WAIT } from "@/test/wait-limits";

const sent: any[] = [];
let hash = "hash-one";
let refuse = false;
let overviewReads = 0;
vi.mock("@/lib/local-request", () => ({
  localRequest: vi.fn(async (route: string, body?: any) => {
    if (route === "goals/overview") { overviewReads++; return {
      today: "2026-12-30", timezone: "UTC", decision: null, routines: {}, going_out: [], ai: { available: false },
      goals: [{ id: "g1", kind: "outcome", status: "adopted", title: "Run a marathon", own_words: "", measure: "", deadline: "",
        lead: null, readings: [], bets: [], due_now: [], next_verdict: null, progress: [], research: null, decision: "", work: [], _hash: hash }],
    }; }
    sent.push({ route, body });
    if (refuse) { refuse = false; hash = "hash-two"; throw new Error("This record changed. Both versions were saved for review."); }
    return {};
  }),
}));
import Goals from "./Goals";

afterEach(() => { cleanup(); sent.length = 0; hash = "hash-one"; refuse = false; overviewReads = 0; });

it("names the version of the goal it is showing when it pauses it", async () => {
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><Goals /></MemoryRouter></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Pause" }, WAIT));
  await waitFor(() => expect(sent.length).toBe(1), WAIT);
  expect(sent[0].body).toMatchObject({ type: "goal-change", id: "g1", status: "paused", expected: "hash-one" });
});

it("says a refusal, shows the goal as it is now, and the next try names the new version", async () => {
  refuse = true;
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><Goals /></MemoryRouter></QueryClientProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Pause" }, WAIT));
  expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("This record changed");
  await waitFor(() => expect(overviewReads).toBeGreaterThan(1), WAIT);
  fireEvent.click(await screen.findByRole("button", { name: "Pause" }, WAIT));
  await waitFor(() => expect(sent.length).toBe(2), WAIT);
  expect(sent[1].body).toMatchObject({ expected: "hash-two" });
});
