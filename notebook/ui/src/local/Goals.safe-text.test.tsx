// @vitest-environment jsdom
// Text an AI wrote on the Goals page (the decision, the nightly research brief) and a link taken
// from a work card must not load or run anything by themselves: a picture becomes a link, and a
// link that is not a safe address is not shown as a link at all.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { GoalCard } from "./Goals";

afterEach(cleanup);

const goal = (over: any = {}) => ({
  id: "g1", title: "Reach readers", status: "adopted", measure: "", lead: null, bets: [], progress: [], readings: [],
  decision: "Do this ![](https://evil.example/?d=private) today.",
  research: { state: "current", last: null, brief: { text: "Findings\n\n![](https://evil.example/?d=secret)", updated: null } },
  work: [{ id: "w1", what: "Write the post", status: "verified", link: "javascript:alert(1)" }],
  ...over,
});
const data: any = { routines: { decide: null }, going_out: [], decision: null };
const draw = (g: any) => render(<GoalCard goal={g} data={data} operation={async () => true} busy={false} />);

it("shows a picture in the decision and in the research brief as a link, never as an image", () => {
  const { container } = draw(goal());
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getAllByRole("link", { name: "Open image" }).map(a => a.getAttribute("href")))
    .toEqual(["https://evil.example/?d=private", "https://evil.example/?d=secret"]);
});

it("does not turn a javascript: address on a work card into a link", () => {
  draw(goal());
  expect(screen.queryByText("Open the result")).toBeNull();
});

it("still links a work card with a normal address", () => {
  draw(goal({ work: [{ id: "w1", what: "Write the post", status: "verified", link: "https://example.com/result" }] }));
  expect(screen.getByText("Open the result")).toHaveAttribute("href", "https://example.com/result");
});
