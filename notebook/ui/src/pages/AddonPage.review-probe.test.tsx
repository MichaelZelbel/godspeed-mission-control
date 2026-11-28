// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import AddonPage from "./AddonPage";
import { WAIT } from "@/test/wait-limits";

const binding = "original-about-binding";
const page = {
  id: "profile", title: "Profile", intro: "Set up your profile.", parts: [
    { kind: "text", id: "about", title: "About", label: "About you", guide: "Use your own words.", value: "Old words.", binding },
  ],
};
type Call = { url: string; body?: any };
function stub(handler: (call: Call) => { status?: number; data: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const call = { url, body: init?.body ? JSON.parse(String(init.body)) : undefined }; calls.push(call);
    const r = handler(call); const status = r.status ?? 200;
    return { ok: status < 400, status, json: async () => r.data };
  });
  return calls;
}
const show = () => render(<MemoryRouter initialEntries={["/dashboard/addons/wingman/profile"]}><Routes><Route path="/dashboard/addons/:id/:page?" element={<AddonPage />} /></Routes></MemoryRouter>);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("preserves a draft through a transient page declaration failure", async () => {
  let unavailable = false;
  let current = page;
  const calls = stub((c) => {
    if (c.url === "/api/addons") {
      const declaration = unavailable
        ? { pagesError: "The add-on could not describe its pages." }
        : { pages: { title: "Profile add-on", pages: [{ id: current.id, title: current.title }] } };
      return { data: { addons: [{ id: "wingman", installed: true, ...declaration }] } };
    }
    if (c.url.endsWith("/field")) {
      return unavailable
        ? { status: 404, data: { error: "That page is not there." } }
        : { status: 409, data: { error: "The add-on changed where this field is saved. Your draft is still here." } };
    }
    if (c.url.includes("/pages/") && unavailable) return { status: 404, data: { error: "That page is not there." } };
    return { data: current };
  });
  show();
  const box = await screen.findByLabelText("About you", undefined, WAIT);
  fireEvent.change(box, { target: { value: "An unsaved draft." } });
  unavailable = true;
  fireEvent.focus(window);
  expect(await screen.findByText("That page is not there.", undefined, WAIT)).toBeVisible();
  expect(await screen.findByText("This could not be saved. Your draft is still here.", undefined, WAIT)).toBeVisible();
  expect(screen.getByLabelText("About you")).toHaveValue("An unsaved draft.");

  unavailable = false;
  current = { ...page, title: "Recovered profile", parts: [{ ...page.parts[0], binding: "new-note-and-section" }] };
  fireEvent.focus(window);
  expect(await screen.findByRole("heading", { name: current.title }, WAIT)).toBeVisible();
  expect(screen.queryByText("That page is not there.")).toBeNull();
  expect(screen.getByLabelText("About you")).toHaveValue("An unsaved draft.");
  fireEvent.blur(screen.getByLabelText("About you"));
  expect(await screen.findByText("The add-on changed where this field is saved. Your draft is still here.", undefined, WAIT)).toBeVisible();

  const save = { page: "profile", part: "about", value: "An unsaved draft.", base: "Old words.", binding };
  expect(calls.filter((c) => c.url.endsWith("/field")).map((call) => call.body)).toEqual([save, save]);
});
