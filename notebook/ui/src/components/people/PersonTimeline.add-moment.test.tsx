// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { createFakeSupabase } from "@/test/fake-supabase";
import { PersonTimeline } from "./PersonTimeline";
import { WAIT } from "@/test/wait-limits";

const { fake } = vi.hoisted(() => ({ fake: { current: null as any } }));
vi.mock("@/integrations/supabase/client", () => ({ get supabase() { return fake.current.client; } }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "owner" }, session: { access_token: "token", user: { id: "owner" } } }),
}));
const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/useAICreditsGate", () => ({
  useAICreditsGate: () => ({ checkCredits: () => true, providerConfigured: false }),
}));

class NoResize { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver ??= NoResize as any;
Element.prototype.scrollIntoView ??= () => {};

afterEach(cleanup);

describe("Add Moment on a person's Timeline tab", () => {
  it("starts with that person chosen, so the moment counts for them", async () => {
    fake.current = createFakeSupabase(() => ({ data: [] }));
    const people = [{ id: "person-ada", name: "Fictional Ada", relationship: "friend" }];
    render(<PersonTimeline personId="person-ada" personName="Fictional Ada" people={people} onAskMira={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /Add Moment/ }, WAIT));
    expect(await screen.findByRole("button", { name: "Remove Fictional Ada" }, WAIT)).toBeVisible();
  });
});
