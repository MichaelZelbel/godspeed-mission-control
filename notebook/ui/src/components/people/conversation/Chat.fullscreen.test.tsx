// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WAIT } from "@/test/wait-limits";
import { Chat } from "./Chat";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "reader" } } }),
      getSession: async () => ({ data: { session: { access_token: "test-token" } } }),
    },
    functions: { invoke },
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            order: async () => ({
              data: Array.from({ length: 50 }, (_, index) => ({
                role: "user",
                content: `Saved message ${index + 1}`,
              })),
            }),
          }),
        }),
      }),
    }),
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("restores the inline history position after reading in full screen", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Chat personId="contact-id" personName="Mara Klein" settings={{ status: "loading" }} retrySettings={vi.fn()} />
    </QueryClientProvider>,
  );

  const lastMessage = await screen.findByText("Saved message 50", undefined, WAIT);
  const inlineViewport = lastMessage.closest<HTMLElement>("[data-radix-scroll-area-viewport]")!;
  inlineViewport.scrollTop = 500;

  fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
  const dialog = screen.getByRole("dialog");
  const fullscreenMessage = within(dialog).getByText("Saved message 50");
  const fullscreenViewport = fullscreenMessage.closest<HTMLElement>("[data-radix-scroll-area-viewport]")!;
  fullscreenViewport.scrollTop = 900;
  fireEvent.click(within(dialog).getByRole("button", { name: "Exit full screen" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  const restoredMessage = screen.getByText("Saved message 50");
  expect(restoredMessage.closest("[data-radix-scroll-area-viewport]")).toHaveProperty("scrollTop", 500);
});


it("keeps the restored inline position after a full-screen reply schedules a scroll", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Chat personId="contact-id" personName="Mara Klein"
        settings={{ status: "ready", context: { context: "", intent: "", presetTone: "", customTone: "" } }}
        retrySettings={vi.fn()} />
    </QueryClientProvider>,
  );
  const viewportFor = (message: HTMLElement) =>
    message.closest<HTMLElement>("[data-radix-scroll-area-viewport]")!;
  const lastMessage = await screen.findByText("Saved message 50", undefined, WAIT);
  viewportFor(lastMessage).scrollTop = 500;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  fireEvent.click(screen.getByRole("button", { name: "Full screen" }));

  const fullscreen = within(screen.getByRole("dialog"));
  const dialogViewport = viewportFor(fullscreen.getByText("Saved message 50"));
  const dialogScroll = vi.fn();
  dialogViewport.scrollTo = dialogScroll;
  let reply!: (result: { data: { reply: string } }) => void;
  invoke.mockReturnValueOnce(new Promise(resolve => { reply = resolve; }));
  fireEvent.change(fullscreen.getByRole("textbox", { name: "Message" }), { target: { value: "Hello" } });
  fireEvent.click(fullscreen.getByRole("button", { name: "Send message" }));
  act(() => vi.advanceTimersByTime(51));
  expect(dialogScroll).toHaveBeenCalledOnce();
  dialogScroll.mockClear();

  await act(async () => { reply({ data: { reply: "Incoming reply" } }); });
  fireEvent.click(fullscreen.getByRole("button", { name: "Exit full screen" }));
  const restored = viewportFor(screen.getByText("Incoming reply"));
  const inlineScroll = vi.fn();
  restored.scrollTo = inlineScroll;
  act(() => vi.advanceTimersByTime(51));
  expect(restored.scrollTop).toBe(500);
  expect(inlineScroll).not.toHaveBeenCalled();
  expect(dialogScroll).not.toHaveBeenCalled();
});

it("returns focus to the inline Full screen button when full screen closes", async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Chat personId="contact-id" personName="Mara Klein" settings={{ status: "loading" }} retrySettings={vi.fn()} />
    </QueryClientProvider>,
  );
  await screen.findByText("Saved message 50", undefined, WAIT);
  const button = screen.getByRole("button", { name: "Full screen" });
  button.focus();
  fireEvent.click(button);
  const dialog = screen.getByRole("dialog");
  fireEvent.keyDown(dialog, { key: "Escape" });

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Full screen" })), WAIT);
});
