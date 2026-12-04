// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WAIT } from "@/test/wait-limits";
import { Chat } from "./Chat";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "reader" } } }) },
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

afterEach(cleanup);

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
