// @vitest-environment jsdom
// 28 December 2026: Settings showed the browser's own words, "Failed to fetch" and "Unexpected token <",
// each screen with its own copy of the request.
import { afterEach, describe, expect, it, vi } from "vitest";
import { localRequest, NOT_DONE, UNREADABLE_ANSWER } from "./local-request";
import { isNetworkError, OFFLINE_MESSAGE } from "./function-error";
import { supabase } from "@/integrations/supabase/client";

afterEach(() => vi.unstubAllGlobals());
const answer = (body: string, status = 200) => vi.fn(async () => new Response(body, { status }));

describe("the Settings request", () => {
  it("says the offline sentence, not Failed to fetch, when nothing answers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const error = await localRequest("status").catch((e) => e as Error);
    expect(error.message).toBe(OFFLINE_MESSAGE);
    expect(isNetworkError(error)).toBe(true);
  });

  it("says a plain sentence when the answer is a page of text and not JSON", async () => {
    vi.stubGlobal("fetch", answer("<html>Bad gateway</html>", 502));
    expect((await localRequest("status").catch((e) => e as Error)).message).toBe(NOT_DONE);
    vi.stubGlobal("fetch", answer("<html>Login</html>", 200));
    expect((await localRequest("status").catch((e) => e as Error)).message).toBe(UNREADABLE_ANSWER);
    for (const text of [NOT_DONE, UNREADABLE_ANSWER]) expect(text).not.toMatch(/Unexpected token|JSON|<|—/);
  });

  it("keeps the sentence the notebook sent, or the screen's own fallback", async () => {
    vi.stubGlobal("fetch", answer(JSON.stringify({ error: "The routine is paused." }), 409));
    expect((await localRequest("jobs/run", {}).catch((e) => e as Error)).message).toBe("The routine is paused.");
    vi.stubGlobal("fetch", answer(JSON.stringify({}), 500));
    expect((await localRequest("x", undefined, { fallback: "Telegram did not answer as expected." }).catch((e) => e as Error)).message).toBe("Telegram did not answer as expected.");
    vi.stubGlobal("fetch", answer(JSON.stringify({ a: 1 })));
    expect(await localRequest("x")).toEqual({ a: 1 });
  });

  it("the record client says the same sentence for the same trouble", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const { error } = await (supabase.from("notes") as any).select("*");
    expect(error.message).toBe(OFFLINE_MESSAGE);
    expect(isNetworkError(error)).toBe(true);
  });
});
