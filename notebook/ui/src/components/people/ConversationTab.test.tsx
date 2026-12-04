// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { ConversationTab } from "./ConversationTab";
vi.mock("@/components/ui/scroll-area", async () => {
  const { forwardRef } = await import("react");
  return { ScrollArea: forwardRef<HTMLDivElement, { children: React.ReactNode }>(
    ({ children }, ref) => <div ref={ref}>{children}</div>,
  ) };
});

const savedSettings = {
  conversation_context: "Saved context",
  conversation_intent: "Saved intent",
  conversation_preset_tone: "calm",
  conversation_custom_tone: "Saved tone",
};

function view({
  settingsUnavailable = false,
  historyUnavailable = false,
  history = [{ role: "user", content: "Saved message" }],
} = {}) {
  const unexpectedRequests = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (route: string, init: RequestInit) => {
    const query = JSON.parse(String(init.body));
    if (route !== "/api/query" || (query.operation && query.operation !== "select")) {
      unexpectedRequests(route, query);
      return Response.json({ error: "Unexpected request" }, { status: 500 });
    }
    if (query.table === "contacts") {
      const unavailable = settingsUnavailable;
      settingsUnavailable = false;
      return unavailable ? Response.json({ error: "Offline" }, { status: 503 }) : Response.json({ data: savedSettings });
    }
    if (query.table === "conversation_messages") {
      const unavailable = historyUnavailable;
      historyUnavailable = false;
      return unavailable ? Response.json({ error: "Offline" }, { status: 503 }) : Response.json({ data: history });
    }
    throw new Error(`Unexpected table ${query.table}`);
  }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ConversationTab personId="contact-id" personName="Mara Klein" />
    </QueryClientProvider>,
  );
  return unexpectedRequests;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps all settings writes unavailable after a failed read and loads saved values on retry", async () => {
  const writes = view({ settingsUnavailable: true });

  for (const name of [/^Context/, /^Your Intent/, /^Custom Tone/]) {
    const input = screen.queryByRole("textbox", { name });
    if (input) fireEvent.blur(input);
    expect(input).toBeNull();
  }
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load conversation settings.");
  expect(screen.queryByRole("group", { name: "Quick Tone" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Clear fields" })).toBeNull();
  expect(await screen.findByText("Saved message")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Retry settings" }));
  expect(await screen.findByDisplayValue("Saved context")).toBeVisible();
  expect(screen.getByDisplayValue("Saved intent")).toBeVisible();
  expect(screen.getByDisplayValue("Saved tone")).toBeVisible();
  const tones = within(screen.getByRole("group", { name: "Quick Tone" }));
  expect(tones.getByRole("button", { name: "Calm" })).toHaveClass("bg-primary");
  expect(tones.getByRole("button", { name: "Flirty" })).not.toHaveClass("bg-primary");
  expect(screen.getByRole("button", { name: "Clear fields" })).toBeEnabled();
  expect(writes).not.toHaveBeenCalled();
});

it.each([false, true])("retries a history failure without showing a new chat (empty: %s)", async empty => {
  const writes = view({ historyUnavailable: true, ...(empty ? { history: [] } : {}) });
  const greeting = /I can help you think through conversations/;
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load conversation history.");
  expect(screen.queryByText(greeting)).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
  expect(await screen.findByDisplayValue("Saved context")).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Retry history" }));
  expect(await screen.findByText(empty ? greeting : "Saved message")).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(writes).not.toHaveBeenCalled();
});
