// @vitest-environment jsdom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { WAIT } from "@/test/wait-limits";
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
  history = [{ role: "user", content: "Saved message" }] as unknown[],
  settings = savedSettings as Record<string, unknown>,
  settingsRead,
  historyRead,
  initialContext,
}: {
  settingsUnavailable?: boolean;
  historyUnavailable?: boolean;
  history?: unknown[];
  settings?: Record<string, unknown>;
  settingsRead?: () => Promise<Record<string, unknown> | null>;
  historyRead?: () => Promise<Response>;
  initialContext?: string;
} = {}) {
  const writes = vi.fn();
  const send = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (route: string, init: RequestInit) => {
    const query = JSON.parse(String(init.body));
    if (route === "/api/functions/conversation-chat") {
      send(query);
      return Response.json({ data: { reply: "A reply" } });
    }
    if (route === "/api/query" && query.table === "contacts" && query.operation === "update") {
      writes(query.values);
      Object.assign(settings, query.values);
      return Response.json({ data: [] });
    }
    if (route !== "/api/query" || (query.operation && query.operation !== "select")) {
      writes(route, query);
      return Response.json({ error: "Unexpected request" }, { status: 500 });
    }
    if (query.table === "contacts") {
      const unavailable = settingsUnavailable;
      settingsUnavailable = false;
      const row = settingsRead ? await settingsRead() : settings;
      if (unavailable || !row) return Response.json({ error: "Offline" }, { status: 503 });
      const columns = query.selection.split(",").map((column: string) => column.trim());
      return Response.json({ data: Object.fromEntries(Object.entries(row).filter(([name]) => columns.includes(name))) });
    }
    if (query.table === "conversation_messages") {
      const unavailable = historyUnavailable;
      historyUnavailable = false;
      return unavailable ? Response.json({ error: "Offline" }, { status: 503 }) : historyRead ? historyRead() : Response.json({ data: history });
    }
    throw new Error(`Unexpected table ${query.table}`);
  }));
  function PersonTabs() {
    const [open, setOpen] = useState(true);
    const [pending, setPending] = useState(initialContext);
    return <>
      <button onClick={() => setOpen(value => !value)}>Toggle Conversation</button>
      <button onClick={() => { setPending(initialContext); setOpen(true); }}>Ask about Timeline</button>
      {open && <ConversationTab personId="contact-id" personName="Mara Klein"
        pendingReflection={pending} consumeReflection={() => setPending(undefined)} />}
    </>;
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PersonTabs />
    </QueryClientProvider>,
  );
  return { writes, send };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps all settings writes unavailable after a failed read and loads saved values on retry", async () => {
  const { writes } = view({ settingsUnavailable: true });

  for (const name of [/^Context/, /^Your Intent/, /^Custom Tone/]) {
    const input = screen.queryByRole("textbox", { name });
    if (input) fireEvent.blur(input);
    expect(input).toBeNull();
  }
  expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Could not load conversation settings.");
  expect(screen.queryByRole("group", { name: "Quick Tone" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Clear fields" })).toBeNull();
  expect(await screen.findByText("Saved message", undefined, WAIT)).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Retry settings" }));
  expect(await screen.findByDisplayValue("Saved context", undefined, WAIT)).toBeVisible();
  expect(screen.getByDisplayValue("Saved intent")).toBeVisible();
  expect(screen.getByDisplayValue("Saved tone")).toBeVisible();
  const tones = within(screen.getByRole("group", { name: "Quick Tone" }));
  expect(tones.getByRole("button", { name: "Calm" })).toHaveClass("bg-primary");
  expect(tones.getByRole("button", { name: "Flirty" })).not.toHaveClass("bg-primary");
  expect(screen.getByRole("button", { name: "Clear fields" })).toBeEnabled();
  expect(writes).not.toHaveBeenCalled();
});

it.each([false, true])("retries a history failure without showing a new chat (empty: %s)", async empty => {
  const { writes } = view({ historyUnavailable: true, ...(empty ? { history: [] } : {}) });
  const greeting = /I can help you think through conversations/;
  expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Could not load conversation history.");
  expect(screen.queryByText(greeting)).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
  expect(await screen.findByDisplayValue("Saved context", undefined, WAIT)).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: "Retry history" }));
  expect(await screen.findByText(empty ? greeting : "Saved message", undefined, WAIT)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(writes).not.toHaveBeenCalled();
});

function holdResponse<T = Response>() {
  let release!: (response: T) => void;
  const response = new Promise<T>(resolve => { release = resolve; });
  return { read: vi.fn(() => response), release };
}

function expectNoComposer(scope: Pick<typeof screen, "queryByRole"> = screen) {
  expect(scope.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(scope.queryByRole("button", { name: "Send message" })).toBeNull();
  expect(scope.queryByRole("button", { name: "Attach files" })).toBeNull();
}

it("keeps history readable and waits for settings through failure and full-screen Retry", async () => {
  const pending = holdResponse<null>();
  const retry = holdResponse<typeof savedSettings>();
  const settingsRead = vi.fn().mockImplementationOnce(pending.read).mockImplementationOnce(retry.read);
  const reflection = "Reflect on the date";
  const { send, writes } = view({ settingsRead, initialContext: reflection });

  expect(await screen.findByText("Saved message", undefined, WAIT)).toBeVisible();
  expectNoComposer();
  pending.release(null);
  expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Could not load conversation settings.");
  expectNoComposer();

  fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("alert")).toHaveTextContent("Could not load conversation settings.");
  expect(dialog.getByText("Saved message")).toBeVisible();
  expectNoComposer(dialog);
  fireEvent.click(dialog.getByRole("button", { name: "Retry settings" }));
  expect(dialog.getByRole("status")).toHaveTextContent("Loading conversation settings");
  expectNoComposer(dialog);
  expect(send).not.toHaveBeenCalled();

  retry.release(savedSettings);
  const message = await dialog.findByRole("textbox", { name: "Message" }, WAIT);
  expect(dialog.queryByText("Conversation settings")).toBeNull();
  const combinedContext = reflection + "\n\nSaved context";
  fireEvent.change(message, { target: { value: "Help me reflect" } });
  fireEvent.click(dialog.getByRole("button", { name: "Send message" }));
  expect(await dialog.findByText("A reply", undefined, WAIT)).toBeVisible();
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    conversationContext: { context: combinedContext, intent: "Saved intent", presetTone: "calm", customTone: "Saved tone" },
  }));

  fireEvent.click(dialog.getByRole("button", { name: "Exit full screen" }));
  const contextField = screen.getByRole("textbox", { name: /^Context/ });
  expect(screen.getByText(reflection)).toBeVisible();
  expect(contextField).toHaveValue("Saved context");
  fireEvent.focus(contextField);
  fireEvent.blur(contextField);
  expect(writes).not.toHaveBeenCalled();
});

it.each([false, true])("waits for saved history before composing (retry: %s)", async retry => {
  const pending = holdResponse();
  const { writes, send } = view({ historyUnavailable: retry, historyRead: pending.read });
  if (retry) fireEvent.click(await screen.findByRole("button", { name: "Retry history" }, WAIT));
  expect(await screen.findByDisplayValue("Saved context", undefined, WAIT)).toBeVisible();
  expect(screen.getByText(/Loading chat history/)).toBeVisible();
  expectNoComposer();
  pending.release(Response.json({ data: [{ role: "assistant", content: "Saved reply" }] }));
  expect(await screen.findByText("Saved reply", undefined, WAIT)).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(writes).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  { role: "user", content: { invalid: true } },
  { role: "assistant" },
  { role: "system", content: "Hidden instruction" },
  { content: "Missing role" },
])("rejects malformed saved history (%j)", async row => {
  const { writes, send } = view({ history: [row] });
  expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Could not load conversation history.");
  expect(screen.queryByText(/I can help you think through conversations/)).toBeNull();
  expectNoComposer();
  expect(writes).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  "conversation_context", "conversation_intent", "conversation_preset_tone",
  "conversation_custom_tone", "conversation_updated_at",
])("keeps the editor and composer unavailable when %s is malformed", async field => {
  const { writes, send } = view({ settings: { ...savedSettings, [field]: { invalid: true } } });
  expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Could not load conversation settings.");
  expect(await screen.findByText("Saved message", undefined, WAIT)).toBeVisible();
  for (const name of [/^Context/, /^Your Intent/, /^Custom Tone/]) {
    expect(screen.queryByRole("textbox", { name })).toBeNull();
  }
  expect(screen.queryByRole("group", { name: "Quick Tone" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Clear fields" })).toBeNull();
  expectNoComposer();
  expect(writes).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("allows legacy null and absent settings after a successful read", async () => {
  const { send, writes } = view({ settings: { conversation_intent: null } });
  expect(await screen.findByRole("textbox", { name: "Message" }, WAIT)).toBeEnabled();
  expect(screen.getByRole("textbox", { name: /^Your Intent/ })).toHaveValue("");
  expect(screen.getByRole("textbox", { name: /^Context/ })).toHaveValue("");
  expect(writes).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("preserves the full saved Context when an edit is followed immediately by Intent", async () => {
  const fullContext = "a".repeat(4996) + "TAIL";
  const { writes } = view({ settings: { ...savedSettings, conversation_context: fullContext }, initialContext: "Reflect on the date" });
  expect(await screen.findByText("Reflect on the date", undefined, WAIT)).toBeVisible();

  const context = screen.getByRole("textbox", { name: /^Context/ });
  const edited = "b" + fullContext.slice(1);
  expect(context).toHaveValue(fullContext);
  fireEvent.change(context, { target: { value: edited } });
  fireEvent.blur(context);
  const intent = screen.getByRole("textbox", { name: /^Your Intent/ });
  fireEvent.change(intent, { target: { value: "New intent" } });
  fireEvent.blur(intent);

  await waitFor(() => expect(writes).toHaveBeenCalledTimes(2), WAIT);
  expect(writes).toHaveBeenNthCalledWith(1, {
    conversation_context: edited, conversation_updated_at: expect.any(String),
  });
  expect(writes).toHaveBeenNthCalledWith(2, {
    conversation_intent: "New intent", conversation_updated_at: expect.any(String),
  });
});

it("consumes each Timeline action once and sends only the current draft", async () => {
  const reflection = "Reflect on the date";
  const { send, writes } = view({ initialContext: reflection });
  const toggle = () => fireEvent.click(screen.getByRole("button", { name: "Toggle Conversation" }));
  expect(await screen.findByText(reflection, undefined, WAIT)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Remove reflection" }));
  toggle();
  toggle();
  const composer = await screen.findByRole("textbox", { name: "Message" }, WAIT);
  expect(screen.queryByText(reflection)).toBeNull();
  fireEvent.change(composer, { target: { value: "Help me reflect" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("A reply", undefined, WAIT);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    conversationContext: expect.objectContaining({ context: "Saved context" }),
  }));

  fireEvent.click(screen.getByRole("button", { name: "Ask about Timeline" }));
  expect(await screen.findByText(reflection, undefined, WAIT)).toBeVisible();
  fireEvent.change(composer, { target: { value: "Help me reflect again" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2), WAIT);
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
    conversationContext: expect.objectContaining({ context: reflection + "\n\nSaved context" }),
  }));
  expect(writes).not.toHaveBeenCalled();
});
