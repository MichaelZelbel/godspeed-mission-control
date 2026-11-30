// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import AddonPage from "./AddonPage";
import { AddonDraftsProvider } from "@/components/addons/AddonDrafts";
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
const addonPath = "/dashboard/addons/wingman/profile";
const show = () => render(
  <MemoryRouter initialEntries={[addonPath]}>
    <Link to="/dashboard/notes">Open Notes</Link>
    <Link to={addonPath}>Open Profile</Link>
    <AddonDraftsProvider>
      <Routes>
        <Route path="/dashboard/addons/:id/:page?" element={<AddonPage />} />
        <Route path="/dashboard/notes" element={<h1>Notes</h1>} />
      </Routes>
    </AddonDraftsProvider>
  </MemoryRouter>,
);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it.each([503, 404])("preserves a draft through an unconfirmed detail %s", async status => {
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
    if (c.url.includes("/pages/") && unavailable) return { status, data: { error: "That page is not there." } };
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

it.each([
  { name: "while on the page", navigate: false },
  { name: "after a same-tab trip to Notes", navigate: true },
])("restores a rejected draft when a refresh omits its field $name", async ({ navigate }) => {
  let status = 200;
  let current = page;
  const calls = stub((c) => {
    if (c.url === "/api/addons") return { data: { addons: [{ id: "wingman", installed: true }] } };
    if (c.url.endsWith("/field")) return { status: status === 503 ? 404 : 409, data: { error: "Binding changed." } };
    return { status, data: status === 503 ? { error: "Page unavailable." } : current };
  });
  show();
  const box = await screen.findByRole("textbox", { name: "About you" }, WAIT);
  fireEvent.change(box, { target: { value: "My pending draft" } });
  status = 503;
  fireEvent.focus(window);
  expect(await screen.findByText("Page unavailable.", undefined, WAIT)).toBeVisible();
  expect(await screen.findByText("This could not be saved. Your draft is still here.", undefined, WAIT)).toBeVisible();

  status = 200;
  current = { ...page, title: "Partial recovery", parts: [] };
  fireEvent.focus(window);
  expect(await screen.findByRole("heading", { name: current.title }, WAIT)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "About you" })).toBeNull();

  if (navigate) {
    fireEvent.click(screen.getByRole("link", { name: "Open Notes" }));
    expect(await screen.findByRole("heading", { name: "Notes" }, WAIT)).toBeVisible();
  }

  current = { ...page, title: "Recovered", parts: [{ ...page.parts[0], binding: "different-binding" }] };
  fireEvent.focus(window);
  if (navigate) fireEvent.click(screen.getByRole("link", { name: "Open Profile" }));
  const restored = await screen.findByRole("textbox", { name: "About you" }, WAIT);
  expect(restored).toHaveValue("My pending draft");
  expect(screen.getByText("This could not be saved. Your draft is still here.")).toBeVisible();
  fireEvent.blur(restored);
  expect(await screen.findByText("Binding changed.", undefined, WAIT)).toBeVisible();
  const save = { page: "profile", part: "about", value: "My pending draft", base: "Old words.", binding };
  expect(calls.filter((c) => c.url.endsWith("/field")).map((c) => c.body)).toEqual([save, save]);
});

it("keeps the focused list input when refreshed values are unchanged", async () => {
  let title = "Profile";
  stub((c) => c.url === "/api/addons"
    ? { data: { addons: [{ id: "wingman", installed: true }] } }
    : { data: { ...page, title, parts: [{ kind: "list", id: "tags", label: "Tags", items: ["First", "Second"] }] } });
  show();
  const item = await screen.findByRole("textbox", { name: "Tags 2" }, WAIT);
  item.focus();
  expect(item).toHaveFocus();

  title = "Refreshed profile";
  fireEvent.focus(window);
  expect(await screen.findByRole("heading", { name: title }, WAIT)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Tags 2" })).toBe(item);
  expect(item).toHaveFocus();
});
