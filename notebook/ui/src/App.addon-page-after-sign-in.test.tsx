// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";

// An add-on's own page (/addons/<id>/) comes from the server; the app has no screen for it. After a
// sign-in the app moved on to that address by itself and said "This page is unavailable." (found on
// 2026-12-29 with the first add-on that has a page). It has to ask the server for the page instead.
const auth = vi.hoisted(() => ({ signIn: vi.fn(async () => {}), refreshSession: vi.fn(async () => {}), user: null as null | { id: string } }));
vi.mock("@/contexts/AuthContext", () => ({
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({ user: auth.user, loading: false, local: false, expired: false, signIn: auth.signIn, refreshSession: auth.refreshSession }),
  authRequest: async () => ({ configured: true, local: false }),
}));
vi.mock("@/components/chat/GlobalAIChatFAB", () => ({ GlobalAIChatFAB: () => null }));
vi.mock("@/components/layout/DashboardLayout", () => ({ DashboardLayout: () => <p>The notebook</p> }));
vi.mock("@/hooks/useUnsavedNotes", () => ({ KeepUnsavedNotes: () => null }));
import { WAIT } from "@/test/wait-limits";
import { AppRoutes, serverPage } from "./App";

const load = vi.spyOn(serverPage, "load").mockImplementation(() => {});
beforeEach(() => { load.mockClear(); auth.user = null; auth.signIn.mockImplementation(async () => { auth.user = { id: "owner" }; }); });
afterEach(cleanup);

async function signInFrom(address: string) {
  render(<MemoryRouter initialEntries={[address]}><AppRoutes /></MemoryRouter>);
  fireEvent.change(await screen.findByLabelText("Username", undefined, WAIT), { target: { value: "owner" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a long enough one" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

it("asks the server for an add-on's page after the sign-in", async () => {
  await signInFrom("/setup?next=" + encodeURIComponent("/addons/example/months/2027-01?x=1"));
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1), WAIT);
  expect(screen.queryByText("This page is unavailable.")).toBeNull();
});

it("still opens the notebook's own pages without asking the server for them", async () => {
  await signInFrom("/setup?next=" + encodeURIComponent("/dashboard/goals"));
  expect(await screen.findByText("The notebook", undefined, WAIT)).toBeInTheDocument();
  expect(load).not.toHaveBeenCalled();
});
