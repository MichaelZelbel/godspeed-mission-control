// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { PersonDetail } from "./PersonDetail";
import { WAIT } from "@/test/wait-limits";

vi.mock("@/components/ui/scroll-area", async () => {
  const { forwardRef } = await import("react");
  return { ScrollArea: forwardRef<HTMLDivElement, { children: React.ReactNode }>(
    ({ children }, ref) => <div ref={ref}>{children}</div>,
  ) };
});
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/hooks/usePeople", async (importOriginal) => {
  const people = await importOriginal<typeof import("@/hooks/usePeople")>();
  return { ...people, useTouchPersonViewed: () => ({ mutate: vi.fn() }) };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("consumes the real Timeline action once and preserves saved Context", async () => {
  const person = { id: "timeline-contact", name: "Mara Klein", aliases: [] } as Parameters<typeof PersonDetail>[0]["person"];
  const moment = {
    id: "one-moment", person_id: person.id, title: "Coffee after work",
    happened_at: "2026-10-01T12:00:00Z", description: "Timeline detail",
  };
  vi.stubGlobal("fetch", vi.fn(async (_route: string, init?: RequestInit) => {
    const query = init?.body ? JSON.parse(String(init.body)) : {};
    if (query.table === "moments") return Response.json({ data: [moment] });
    if (query.table === "contacts" && query.single) {
      return Response.json({ data: { id: person.id, conversation_context: "Saved Context" } });
    }
    return Response.json({ data: [] });
  }));
  render(<QueryClientProvider client={new QueryClient()}>
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <PersonDetail person={person} people={[person]} onClose={vi.fn()} />
    </MemoryRouter>
  </QueryClientProvider>);

  // The tabs use Radix's pointer-down selection.
  const selectTab = (name: string) => fireEvent.mouseDown(screen.getByRole("tab", { name }), {
    button: 0, ctrlKey: false,
  });
  selectTab("Timeline");
  fireEvent.click(await screen.findByRole("button", { name: "Reflect on this moment" }, WAIT));
  expect(await screen.findByText(/I want to reflect on "Coffee after work"/, undefined, WAIT)).toBeVisible();
  expect(screen.getByRole("tab", { name: "Conversation", selected: true })).toBeVisible();
  expect(screen.getByRole("textbox", { name: /^Context/ })).toHaveValue("Saved Context");

  fireEvent.click(screen.getByRole("button", { name: "Remove reflection" }));
  selectTab("Timeline");
  await screen.findByRole("button", { name: "Reflect on this moment" }, WAIT);
  selectTab("Conversation");
  expect(await screen.findByDisplayValue("Saved Context", undefined, WAIT)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Remove reflection" })).toBeNull();
});
