// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import { Stickers } from "./Stickers";
import { WAIT } from "@/test/wait-limits";

// Stickers in Settings (2.0.0-beta.45.3, ticket 03): Speedy, Bit, Mochi or Off, saved at once, shown
// only where Telegram is connected. Every name here is made up.
const sets = [
  { id: "speedy", label: "Speedy", words: "Speedy is Godspeed's own character, and the set you get unless you choose another." },
  { id: "bit", label: "Bit", words: "Bit is the second Godspeed sticker set." },
  { id: "mochi", label: "Mochi", words: "Mochi is the third Godspeed sticker set." },
  { id: "off", label: "Off", words: "No stickers are sent; the assistant's answers, your morning brief and its questions come as words only." },
];
const status = (choice: string, extra: Record<string, unknown> = {}) => ({ available: true, choice, set: choice, sets, ...extra });

function serve(routes: Record<string, (body?: any) => [number, unknown]>) {
  const calls: { route: string; method: string; body?: any }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const route = String(url).replace(/^\/api\//, ""), body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ route, method: init?.method || "GET", body });
    const [code, data] = (routes[route] || (() => [404, { error: "unknown" }]))(body);
    return new Response(JSON.stringify(data), { status: code, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Stickers /></QueryClientProvider>);

describe("Stickers in Settings", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("offers Speedy, Bit, Mochi and Off, each in plain words, with the saved one chosen", async () => {
    serve({ stickers: () => [200, status("bit")] });
    show();
    const group = await screen.findByRole("radiogroup", { name: "Stickers" }, WAIT);
    expect(group).toBeInTheDocument();
    const radios = screen.getAllByRole("radio");
    expect(radios.map(r => (r as HTMLInputElement).value)).toEqual(["speedy", "bit", "mochi", "off"]);
    expect(radios.map(r => (r as HTMLInputElement).checked)).toEqual([false, true, false, false]);
    for (const set of sets) expect(screen.getByText(set.words)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /^Speedy/ })).toBeInTheDocument();
  });

  it("shows the saved choice after a reload", async () => {
    serve({ stickers: () => [200, status("off")] });
    show();
    expect(await screen.findByRole("radio", { name: /^Off/ }, WAIT)).toBeChecked();
    expect(screen.getByRole("radio", { name: /^Speedy/ })).not.toBeChecked();
  });

  it("saves a choice at once, says so, and keeps the saved choice after the answer", async () => {
    const calls = serve({ stickers: body => body ? [200, status(body.choice)] : [200, status("speedy")] });
    show();
    expect(await screen.findByRole("radio", { name: /^Speedy/ }, WAIT)).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: /^Mochi/ }));
    expect(await screen.findByText(/Saved\./, undefined, WAIT)).toBeInTheDocument();
    expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([{ choice: "mochi" }]);
    expect(screen.getByRole("radio", { name: /^Mochi/ })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: /^Off/ }));
    expect(await screen.findByText(/Stickers are off/, undefined, WAIT)).toBeInTheDocument();
    expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([{ choice: "mochi" }, { choice: "off" }]);
  });

  it("is not shown where Telegram is not connected, or where nothing answers", async () => {
    serve({ stickers: () => [200, { available: false }] });
    const { container } = show();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("says a set the owner chose in Hermes is their own and leaves every choice unmarked", async () => {
    serve({ stickers: () => [200, status("own", { set: "my_own_set" })] });
    show();
    expect(await screen.findByText(/my_own_set/, undefined, WAIT)).toBeInTheDocument();
    for (const radio of screen.getAllByRole("radio")) expect(radio).not.toBeChecked();
  });

  it("shows the reason when a choice could not be saved, and keeps the choice that was saved", async () => {
    serve({ stickers: body => body ? [400, { error: "config.yaml is read-only." }] : [200, status("speedy")] });
    show();
    expect(await screen.findByRole("radio", { name: /^Speedy/ }, WAIT)).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: /^Bit/ }));
    expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("config.yaml is read-only.");
    expect(screen.getByRole("radio", { name: /^Speedy/ })).toBeChecked();
  });
});
