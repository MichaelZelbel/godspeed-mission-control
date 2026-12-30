// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { BackupAI, ConnectAI, PlanSignIn, RoutineAIState, SpendGuardSettings, spendGuardResponse } from "./ConnectAI";
import { WAIT } from "@/test/wait-limits";

// A backup AI (22 October 2026, discussion #20): a second AI the person connects themselves, used
// only when the main one fails. Settings shows it, what it did, a form like the main one, and Remove.
const none = { hermes: true, configured: false, backup: null, more: 0, usage: { answers: 0, last_answer_at: null, main_failing_since: null, last_main_error: null } };
const connected = { ...none, configured: true, backup: { provider: "openrouter", model: "fictional/backup-model", base_url: "https://openrouter.ai/api/v1", via: "settings", at: "2026-10-22T08:00:00Z" } };

function serve(routes: Record<string, (body?: any) => [number, unknown]>) {
  const calls: { route: string; body?: any }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const route = String(url).replace(/^\/api\//, ""), body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ route, body });
    const fallback = route === "provider" ? (() => [200, { configured: false, key: false }] as [number, unknown]) : (() => [404, { error: "unknown" }] as [number, unknown]);
    const [status, data] = (routes[route] || fallback)(body);
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  }));
  return calls;
}
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><BackupAI /></QueryClientProvider>);

describe("OpenRouter spending protection", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const showGuard = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SpendGuardSettings /></QueryClientProvider>);
  it("waits for saved values and posts the person's exact changes", async () => {
    let release:(value:Response)=>void=()=>{};
    const first=new Promise<Response>(resolve=>{release=resolve;});
    const fetcher=vi.fn((url:string,init?:RequestInit)=>init?.method==='POST'?Promise.resolve(new Response(JSON.stringify({enabled:false,daily_limit:7,low_balance:9,openrouter_connected:false,provider_message:'Spending is not checked for the connected provider yet.'}),{status:200,headers:{'content-type':'application/json'}})):first);
    vi.stubGlobal('fetch',fetcher);showGuard();expect(screen.getByRole('button',{name:'Save spending protection'})).toBeDisabled();
    release(new Response(JSON.stringify({enabled:true,daily_limit:7,low_balance:9,openrouter_connected:false,provider_message:'Spending is not checked for the connected provider yet.'}),{status:200,headers:{'content-type':'application/json'}}));
    expect(await screen.findByDisplayValue('7', undefined, WAIT)).toBeEnabled();expect(screen.getByText(/not checked for the connected provider yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox',{name:'Check OpenRouter spending'}));fireEvent.change(screen.getByLabelText(/remaining credit/),{target:{value:'11'}});fireEvent.click(screen.getByRole('button',{name:'Save spending protection'}));
    await waitFor(()=>expect(fetcher).toHaveBeenCalledTimes(2), WAIT);expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({enabled:false,daily_limit:7,low_balance:11});
  });
  it("binds the five-field server response",()=>{expect(()=>spendGuardResponse({enabled:true,daily_limit:2,low_balance:5,openrouter_connected:true})).toThrow(/could not be read/);});
});

describe("the saved main AI in Settings", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const settings = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ConnectAI /></QueryClientProvider>);
  const supportingRoutes = {
    "routine-ai": () => [200, { available: false }] as [number, unknown],
    "backup-ai": () => [200, { ...none, hermes: false }] as [number, unknown],
    "spend-guard": () => [200, { enabled: true, daily_limit: 2, low_balance: 5, openrouter_connected: false, provider_message: "" }] as [number, unknown],
  };

  it("says a model list that cannot load in the same words as the Dashboard and the chats (#1124)", async () => {
    serve({ ...supportingRoutes, "chat/options": () => [500, { error: "no" }] });
    settings();
    expect(await screen.findByText("The list of AI models could not be loaded. It will try again shortly.", undefined, WAIT)).toBeInTheDocument();
  });

  it("explains that an installation without an assistant program has no routines choice", async () => {
    serve(supportingRoutes);
    settings();
    expect(await screen.findByText("No assistant program is installed here. The notebook still runs its own routines, such as reminders and domain watch. Connect your AI below to add the chat and the routines that need an AI.", undefined, WAIT)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("This installation runs no daily routines and no assistant chat");
    expect(screen.queryByRole("checkbox", { name: /daily routines and the chat/ })).toBeNull();
  });

  // #763: with an AI connected here, the chat and the routines that need an AI use it (#590).
  it("does not call the chat or the routines unavailable once an AI is connected without an assistant program", async () => {
    serve({ ...supportingRoutes, provider: () => [200, { configured: true, url: "https://openrouter.ai/api/v1/chat/completions", model: "fictional/model", key: true }] });
    settings();
    const notice = await screen.findByText(/No assistant program is installed here/, undefined, WAIT);
    expect(notice).toHaveTextContent("The notebook runs its own routines, such as reminders and domain watch, and the AI you connected below answers the chat and the routines that need an AI.");
    expect(document.body).not.toHaveTextContent(/runs no daily routines|no assistant chat|cannot run|unavailable|not available/i);
  });

  // #779: the saved main AI can be removed, after a confirmation that can be declined.
  it("removes the saved AI connection only after the person confirms", async () => {
    let saved: unknown = { configured: true, url: "https://openrouter.ai/api/v1/chat/completions", model: "fictional/model", key: true };
    const calls = serve({ ...supportingRoutes, provider: () => [200, saved], "provider/remove": () => { saved = { configured: false, key: false };return [200, { removed: true, provider: saved, routines: { available: false } }]; } });
    settings();
    fireEvent.click(await screen.findByRole("button", { name: "Remove this AI connection" }, WAIT));
    const confirmation = await screen.findByRole("alertdialog", { name: "Remove your AI connection?" }, WAIT);
    expect(confirmation).toHaveTextContent("Godspeed forgets its key and stops using this AI. The notebook, the chat and the routines that used it have no AI until you connect one again.");
    expect(confirmation).not.toHaveTextContent(/can't be read|deletes it/);
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull(), WAIT);
    expect(calls.some(c => c.route === "provider/remove")).toBe(false);
    expect(screen.getByLabelText("Key (leave it empty to keep the saved one)")).not.toBeRequired();
    fireEvent.click(screen.getByRole("button", { name: "Remove this AI connection" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }, WAIT));
    expect(await screen.findByText("Removed. No AI is connected now. Connect one here whenever you like.", undefined, WAIT)).toBeInTheDocument();
    expect(calls.filter(c => c.route === "provider/remove")).toEqual([{ route: "provider/remove", body: {} }]);
    expect(screen.getByLabelText("Key")).toBeRequired();
    expect(screen.queryByRole("button", { name: "Remove this AI connection" })).toBeNull();
  });

  it("offers no removal when no AI connection is saved", async () => {
    serve(supportingRoutes);
    settings();
    expect(await screen.findByRole("button", { name: "Test and connect" }, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove this AI connection" })).toBeNull();
  });

  // #763: "Test and connect" against a real notebook server and a stand-in AI on 127.0.0.1. A refused
  // key, an address where nothing answers and a server error each say in plain words what happened.
  it("says plainly that the key was refused, that nothing answered, or that the service failed", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "godspeed-connect-ai-errors-"));
    let answer = 401;
    const endpoint = http.createServer((req, res) => { res.statusCode = answer;res.setHeader("content-type", "application/json");res.end(JSON.stringify({ error: { message: "Forbidden: raw provider text for fictional-secret-key" } })); });
    await new Promise<void>(resolve => endpoint.listen(0, "127.0.0.1", resolve));
    const closed = http.createServer();await new Promise<void>(resolve => closed.listen(0, "127.0.0.1", resolve));
    const closedPort = (closed.address() as any).port;await new Promise<void>(resolve => closed.close(() => resolve()));
    const server = await new Promise<{base:string;close:()=>Promise<void>}>((resolve, reject) => {
      const script = `import('./server/main.mjs').then(async({createService})=>{const service=await createService({root:process.argv[1],port:0,device:'pc'});console.log(service.address.port);process.on('SIGTERM',async()=>{await service.close();process.exit(0);});})`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, root], { cwd: path.resolve(process.cwd(), ".."), stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";child.stderr.on("data", data => stderr += data);child.once("error", reject);child.stdout.once("data", data => { const port = Number(String(data).trim());if(!port)return reject(new Error(stderr || "server did not start"));resolve({ base: `http://127.0.0.1:${port}`, close: () => new Promise(done => { child.once("exit", () => done());child.kill("SIGTERM"); }) }); });
    });
    try {
      const nativeFetch = fetch;
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => nativeFetch(String(url).startsWith("/api/") ? server.base + url : url, init));
      settings();
      await waitFor(() => expect(screen.getByLabelText("Your AI service")).toBeInTheDocument(), WAIT);
      fireEvent.change(screen.getByLabelText("Your AI service"), { target: { value: "other" } });
      fireEvent.change(screen.getByLabelText(/Model, written/), { target: { value: "fictional-model" } });
      const attempt = async (address: string) => {
        fireEvent.change(screen.getByLabelText(/Its address/), { target: { value: address } });
        fireEvent.change(screen.getByLabelText("Key"), { target: { value: "fictional-secret-key" } });
        fireEvent.click(screen.getByRole("button", { name: "Test and connect" }));
        await waitFor(() => expect(screen.getByRole("button", { name: "Test and connect" })).toBeEnabled(), { timeout: 20000 });
        const message = screen.getByText((_, element) => element?.getAttribute("role") === "alert" && element.tagName === "P").textContent || "";
        for (const raw of ["HTTP", "401", "403", "500", "Forbidden", "raw provider text", "fictional-secret-key"]) expect(message).not.toContain(raw);
        return message;
      };
      const stand = `http://127.0.0.1:${(endpoint.address() as any).port}/v1`;
      answer = 401;const refused401 = await attempt(stand);
      answer = 403;const refused403 = await attempt(stand);
      answer = 500;const failed = await attempt(stand);
      const unreachable = await attempt(`http://127.0.0.1:${closedPort}/v1`);
      expect(refused401).toBe("Your AI key or sign-in was refused. The service did not accept this key. Check it, or replace it with a new key from your AI service, then try again.");
      // A 403 with no word about the key says the key may not do this (28 December 2026); a refused key is a 401.
      expect(refused403).toBe("Your AI key is not allowed to do this. Check what the key may use with your AI service, or replace it in Settings, Your AI, then try again.");
      expect(unreachable.startsWith("Your AI could not be reached. ")).toBe(true);
      expect(failed).toMatch(/had a problem on its side/);
      expect(new Set([refused401, refused403, unreachable, failed]).size).toBe(4);
      for (const message of [unreachable, failed]) expect(message).not.toMatch(/\b[45]\d\d\b/);
    } finally {
      await server.close();await new Promise<void>(resolve => endpoint.close(() => resolve()));fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60000);

  it("keeps the routines and chat choice and saves it when assistant routines are available", async () => {
    const calls = serve({
      "routine-ai": () => [200, { available: true, provider: "openrouter", model: "x/y", source: "settings", key: true, check: { at: new Date().toISOString(), ok: true } }],
      "backup-ai": () => [200, none],
      provider: body => [200, body ? { connected: true, provider: { configured: true, url: body.url, model: body.model, key: true }, routines: { available: true, check: { at: new Date().toISOString(), ok: true } } } : { configured: false, key: false }],
    });
    settings();
    const choice = await screen.findByRole("checkbox", { name: /Use it for the daily routines and the chat too/ }, WAIT);
    expect(choice).toBeChecked();
    fireEvent.click(choice);
    fireEvent.change(screen.getByLabelText(/Model, written/), { target: { value: "fictional/model" } });
    fireEvent.change(screen.getByLabelText("Key"), { target: { value: "fictional-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Test and connect" }));
    await screen.findByText("Connected. The notebook uses it.", undefined, WAIT);
    expect(calls.find(c => c.route === "provider" && c.body)?.body).toMatchObject({ routines: false });
  });

  it("reopens an Another service connection without exposing its saved key", async () => {
    const saved = { configured: true, url: "https://ai.example.test/v1", model: "fictional/model", key: true };
    const calls = serve({ ...supportingRoutes, provider: body => [200, body ? { connected: true, provider: saved, routines: { available: false } } : saved] });
    const first = settings();
    await waitFor(() => expect(screen.getByLabelText("Your AI service")).toHaveValue("other"), WAIT);
    expect(screen.getByLabelText(/Its address/)).toHaveValue(saved.url);
    expect(screen.getByLabelText(/Model, written/)).toHaveValue(saved.model);
    const key = screen.getByLabelText("Key (leave it empty to keep the saved one)") as HTMLInputElement;
    expect(key).not.toBeRequired();expect(key).toHaveValue("");expect(document.body).not.toHaveTextContent("fictional-secret");
    first.unmount();settings();
    await waitFor(() => expect(screen.getByLabelText("Your AI service")).toHaveValue("other"), WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Test and connect" }));
    await screen.findByText("Connected. The notebook uses it.", undefined, WAIT);
    expect(calls.find(c => c.body && c.route === "provider")?.body).toEqual({ url: saved.url, key: "", model: saved.model, routines: true });
  });

  it("keeps a new form on OpenRouter and requires a key", async () => {
    serve({ ...supportingRoutes, provider: () => [200, { configured: false, key: false }] });
    settings();
    expect(await screen.findByLabelText("Your AI service", undefined, WAIT)).toHaveValue("openrouter");
    expect(screen.getByLabelText("Key")).toBeRequired();
  });

  it.each([
    ["https://edge.openrouter.ai/v1", "openrouter", "OpenRouter"],
    ["https://api.openai.com/v1", "openai", "OpenAI"],
    ["https://ai.example.test/v1", "other", "Another service"],
  ])("classifies the saved URL %s as %s", async (url, service, label) => {
    serve({ ...supportingRoutes, provider: () => [200, { configured: true, url, model: "fictional/model", key: true }] });
    settings();
    const select = await screen.findByLabelText("Your AI service", undefined, WAIT) as HTMLSelectElement;
    expect(select).toHaveValue(service);
    expect(select.selectedOptions[0]).toHaveTextContent(label);
  });

  it("withholds the form when a successful saved-provider response is malformed", async () => {
    serve({ ...supportingRoutes, provider: () => [200, { configured: true, url: "https://ai.example.test/v1", key: true }] });
    settings();
    expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent(/form is unavailable/);
    expect(screen.queryByRole("button", { name: "Test and connect" })).toBeNull();
  });

  it("requires a new key when the saved endpoint changes", async () => {
    const saved = { configured: true, url: "https://ai.example.test/v1", model: "fictional/model", key: true };
    serve({ ...supportingRoutes, provider: () => [200, saved] });settings();
    await screen.findByLabelText("Key (leave it empty to keep the saved one)", undefined, WAIT);
    fireEvent.change(screen.getByLabelText(/Its address/), { target: { value: "https://other.example.test/v1" } });
    expect(screen.getByLabelText("Key")).toBeRequired();
  });

  it("does not present an unconfigured form when the saved connection cannot be read", async () => {
    serve({ ...supportingRoutes, provider: () => [500, { error: "unreadable" }] });settings();
    expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent(/form is unavailable/);
    expect(screen.queryByRole("button", { name: "Test and connect" })).toBeNull();
  });

  // Every update restarts the notebook. Settings left open then said the saved connection could not be
  // read and offered to delete it, although the file was healthy (seen in #1288, repeated 30 December 2026).
  it.each([
    ["no answer at all", () => { throw new TypeError("Failed to fetch"); }],
    ["a proxy's page", () => new Response("<html>Bad gateway</html>", { status: 502 })],
    ["a notebook that is still starting", () => new Response(JSON.stringify({ error: "Starting" }), { status: 503 })],
    ["a sign-in that ran out", () => new Response(JSON.stringify({ error: "Sign in first" }), { status: 401 })],
  ])("does not call a healthy connection unreadable during a restart: %s", async (_name, away) => {
    vi.useFakeTimers();
    try {
      let restarting = false;
      serve({ ...supportingRoutes, provider: () => [200, { configured: true, url: "https://ai.example.test/v1", model: "fictional/model", key: true }] });
      const answer = globalThis.fetch;
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => restarting ? away() : answer(url, init)));
      settings();
      await vi.waitFor(() => expect(screen.getByLabelText("Model, written the way your service writes it")).toHaveValue("fictional/model"), WAIT);
      fireEvent.change(screen.getByLabelText("Model, written the way your service writes it"), { target: { value: "edited/model" } });
      restarting = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await vi.waitFor(() => expect(screen.getByText(/The notebook does not answer just now/)).toBeInTheDocument(), WAIT);
      expect(screen.queryByText(/could not be read/)).toBeNull();
      expect(screen.getByLabelText("Model, written the way your service writes it")).toHaveValue("edited/model");
      restarting = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await vi.waitFor(() => expect(screen.queryByText(/The notebook does not answer just now/)).toBeNull(), WAIT);
    } finally { vi.useRealTimers(); }
  });

  it("asks to try again when Settings is opened while the notebook restarts, and offers no removal", async () => {
    let restarting = true;
    serve({ ...supportingRoutes, provider: () => [200, { configured: true, url: "https://ai.example.test/v1", model: "fictional/model", key: true }] });
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (restarting && String(url) === "/api/provider") throw new TypeError("Failed to fetch"); return answer(url, init); }));
    settings();
    expect(await screen.findByText(/The notebook does not answer just now, so the AI you connected cannot be shown/, undefined, WAIT)).toBeInTheDocument();
    expect(screen.queryByText(/saved AI connection could not be read/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove this AI connection" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Test and connect" })).toBeNull();
    restarting = false;
    window.dispatchEvent(new Event("visibilitychange"));
    expect(await screen.findByLabelText("Model, written the way your service writes it", undefined, WAIT)).toHaveValue("fictional/model");
  });

  // An open page follows a saved connection damaged and repaired on disk (#826): the unreadable
  // notice and the form replace each other within one status refresh, with no reload, and while the
  // saved connection stays the same the form keeps what the person is typing.
  it("an open Settings page follows a damaged and repaired connection without a reload", async () => {
    vi.useFakeTimers();
    try {
      let saved: Record<string, unknown> = { configured: true, url: "https://ai.example.test/v1", model: "fictional/model", key: true };
      let damaged = false;
      serve({ ...supportingRoutes, provider: () => damaged ? [500, { error: "The saved AI connection is not valid." }] : [200, saved] });
      settings();
      await vi.waitFor(() => expect(screen.getByLabelText("Model, written the way your service writes it")).toHaveValue("fictional/model"), WAIT);
      damaged = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await vi.waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/form is unavailable/), WAIT);
      expect(screen.queryByLabelText("Model, written the way your service writes it")).toBeNull();
      // Repaired on disk: the form is back within one refresh, showing the saved connection again.
      damaged = false;saved = { ...saved };
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await vi.waitFor(() => expect(screen.getByLabelText("Model, written the way your service writes it")).toHaveValue("fictional/model"), WAIT);
      // While the saved connection stays the same, the person's edits are not dropped.
      fireEvent.change(screen.getByLabelText("Model, written the way your service writes it"), { target: { value: "edited/model" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
      expect(screen.getByLabelText("Model, written the way your service writes it")).toHaveValue("edited/model");
    } finally { vi.useRealTimers(); }
  });

  // #945: while the saved file cannot be read, the open page's intro line must agree with the
  // notice below it and say no connected AI answers the chat, the way a freshly loaded page does.
  it("the intro line stops saying a connected AI answers the chat while the saved file cannot be read, and says it again once repaired", async () => {
    vi.useFakeTimers();
    try {
      let saved: Record<string, unknown> = { configured: true, url: "https://ai.example.test/v1", model: "fictional/model", key: true };
      let damaged = false;
      serve({ ...supportingRoutes, provider: () => damaged ? [500, { error: "The saved AI connection is not valid." }] : [200, saved] });
      settings();
      const connectedLine = "No assistant program is installed here. The notebook runs its own routines, such as reminders and domain watch, and the AI you connected below answers the chat and the routines that need an AI.";
      const notConnectedLine = "No assistant program is installed here. The notebook still runs its own routines, such as reminders and domain watch. Connect your AI below to add the chat and the routines that need an AI.";
      await vi.waitFor(() => expect(screen.getByText(connectedLine)).toBeInTheDocument(), WAIT);
      damaged = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await vi.waitFor(() => expect(screen.getByText(notConnectedLine)).toBeInTheDocument(), WAIT);
      expect(screen.queryByText(connectedLine)).toBeNull();
      // Repaired on disk: the intro line says the connected AI answers the chat again.
      damaged = false;saved = { ...saved };
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      await vi.waitFor(() => expect(screen.getByText(connectedLine)).toBeInTheDocument(), WAIT);
      expect(screen.queryByText(notConnectedLine)).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("removes a saved connection that cannot be read, so the person can connect again", async () => {
    const calls = serve({ ...supportingRoutes, provider: () => [500, { error: "The saved AI connection is not valid." }], "provider/remove": () => [200, { removed: true, connected: false, provider: { configured: false, key: false }, routines: { available: false } }] });
    settings();
    fireEvent.click(await screen.findByRole("button", { name: "Remove this AI connection" }, WAIT));
    // #825: the confirmation says the unreadable file is deleted and no copy is kept.
    expect(await screen.findByRole("alertdialog", { name: "Remove your AI connection?" }, WAIT)).toHaveTextContent("The saved connection file can't be read, so Godspeed deletes it. No copy of it is kept.");
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }, WAIT));
    expect(await screen.findByText("Removed. No AI is connected now. Connect one here whenever you like.", undefined, WAIT)).toBeInTheDocument();
    expect(calls.filter(c => c.route === "provider/remove")).toEqual([{ route: "provider/remove", body: {} }]);
    expect(screen.getByLabelText("Key")).toBeRequired();
  });

  it("clears the connection message when the saved AI becomes unreadable on the open page", async () => {
    vi.useFakeTimers();
    try {
      let damaged = false;
      let saved: unknown = { configured: false, key: false };
      serve({
        ...supportingRoutes,
        provider: body => {
          if (damaged) return [500, { error: "The saved AI connection is not valid." }];
          if (!body) return [200, saved];
          saved = { configured: true, url: body.url, model: body.model, key: true };
          return [200, { provider: saved, routines: { available: false } }];
        },
      });
      settings();
      await vi.waitFor(() => expect(screen.getByLabelText("Key")).toBeInTheDocument(), WAIT);
      fireEvent.change(screen.getByLabelText(/Model, written/), { target: { value: "fictional/model" } });
      fireEvent.change(screen.getByLabelText("Key"), { target: { value: "fictional-key" } });
      fireEvent.click(screen.getByRole("button", { name: "Test and connect" }));
      const success = "Connected. The notebook uses it.";
      await vi.waitFor(() => expect(screen.getByText(success)).toBeInTheDocument(), WAIT);

      damaged = true;
      await act(() => vi.advanceTimersByTimeAsync(5000));
      await vi.waitFor(() => expect(screen.getByText(/The saved AI connection could not be read/)).toBeInTheDocument(), WAIT);
      expect(screen.queryByText(success)).not.toBeInTheDocument();

      damaged = false;
      await act(() => vi.advanceTimersByTimeAsync(5000));
      await vi.waitFor(() => expect(screen.getByRole("button", { name: "Test and connect" })).toBeInTheDocument(), WAIT);
      expect(screen.queryByText(success)).not.toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it("says the notebook keeps the AI it had before when one is left after removal", async () => {
    let saved: unknown = { configured: true, url: "https://openrouter.ai/api/v1/chat/completions", model: "fictional/model", key: true };
    serve({ ...supportingRoutes, provider: () => [200, saved], "provider/remove": () => { saved = { configured: false, key: false };return [200, { removed: true, connected: true, provider: saved, routines: { available: false } }]; } });
    settings();
    fireEvent.click(await screen.findByRole("button", { name: "Remove this AI connection" }, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }, WAIT));
    expect(await screen.findByText("Removed. The notebook uses the AI it had before this connection.", undefined, WAIT)).toBeInTheDocument();
  });

  it("shows a saved Another service after the server and Settings reopen", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "godspeed-connect-ai-ui-"));
    const endpoint = http.createServer((req, res) => { res.setHeader("content-type", "application/json");res.end(JSON.stringify({ choices: [{ message: { content: "Connected" } }] })); });
    await new Promise<void>(resolve => endpoint.listen(0, "127.0.0.1", resolve));
    const openServer = () => new Promise<{base:string;close:()=>Promise<void>}>((resolve, reject) => {
      const script = `import('./server/main.mjs').then(async({createService})=>{const service=await createService({root:process.argv[1],port:0,device:'pc'});console.log(service.address.port);process.on('SIGTERM',async()=>{await service.close();process.exit(0);});})`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, root], { cwd: path.resolve(process.cwd(), ".."), stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";child.stderr.on("data", data => stderr += data);child.once("error", reject);child.stdout.once("data", data => { const port = Number(String(data).trim());if(!port)return reject(new Error(stderr || "server did not start"));resolve({ base: `http://127.0.0.1:${port}`, close: () => new Promise(done => { child.once("exit", () => done());child.kill("SIGTERM"); }) }); });
    });
    const first = await openServer();
    const address = `http://127.0.0.1:${(endpoint.address() as any).port}/v1`;
    const saved = await fetch(first.base + "/api/provider", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: address, key: "fictional-secret", model: "fictional-model", routines: false }) });
    expect(saved.ok).toBe(true);await first.close();
    const reopened = await openServer();
    const base = reopened.base, nativeFetch = fetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => nativeFetch(String(url).startsWith("/api/") ? base + url : url, init));
    settings();
    await waitFor(() => expect(screen.getByLabelText("Your AI service")).toHaveValue("other"), WAIT);
    expect(screen.getByLabelText(/Its address/)).toHaveValue(address);
    expect(screen.getByLabelText(/Model, written/)).toHaveValue("fictional-model");
    expect(screen.getByLabelText(/leave it empty/)).toHaveValue("");
    expect(document.body).not.toHaveTextContent("fictional-secret");
    await reopened.close();await new Promise<void>(resolve => endpoint.close(() => resolve()));fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("Backup AI in Settings", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("says plainly that none is connected and what one would do", async () => {
    serve({ "backup-ai": () => [200, none] });
    show();
    expect(await screen.findByText("No backup AI is connected.", undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText(/steps in only when your main AI fails/)).toBeInTheDocument();
    expect(screen.getByText(/Godspeed never adds one by itself/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove the backup" })).toBeNull();
  });

  it("tests and connects one, and never keeps the key in the form", async () => {
    const calls = serve({ "backup-ai": body => [200, body ? { connected: true, ...connected } : none] });
    show();
    await screen.findByText("No backup AI is connected.", undefined, WAIT);
    fireEvent.change(screen.getByLabelText(/Backup model/), { target: { value: "fictional/backup-model" } });
    fireEvent.change(screen.getByLabelText(/Backup key/), { target: { value: "sk-or-fictional" } });
    fireEvent.click(screen.getByRole("button", { name: "Test and connect as backup" }));
    expect(await screen.findByText(/Connected as your backup\. It answered a test just now/, undefined, WAIT)).toBeInTheDocument();
    expect(calls.find(c => c.body)?.body).toEqual({ url: "https://openrouter.ai/api/v1/chat/completions", key: "sk-or-fictional", model: "fictional/backup-model" });
    expect(screen.getByText(/Your backup AI is/)).toHaveTextContent("Your backup AI is fictional/backup-model through OpenRouter. You connected it here.");
    expect((screen.getByLabelText(/Backup key/) as HTMLInputElement).value).toBe("");
  });

  it("shows what the backup did and that the main AI is failing, and removes it", async () => {
    const working = { ...connected, backup: { ...connected.backup, via: "telegram" }, more: 1, usage: { answers: 3, last_answer_at: "2026-10-22T09:00:00Z", main_failing_since: "2026-10-22T07:00:00Z", last_main_error: "The AI account reached a usage limit." } };
    const calls = serve({ "backup-ai": () => [200, working], "backup-ai/remove": () => [200, { removed: true, ...none }] });
    show();
    expect(await screen.findByText(/You connected it in Telegram\. Hermes has 1 more after it\./, undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText(/It answered 3 times while your main AI was failing/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Your main AI has been failing since .*The AI account reached a usage limit\./);
    fireEvent.click(screen.getByRole("button", { name: "Remove the backup" }));
    expect(await screen.findByText("No backup AI is connected.", undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText(/The backup is removed/)).toBeInTheDocument();
    expect(calls.some(c => c.route === "backup-ai/remove")).toBe(true);
  });

  it("does not say a backup is removed while the notebook still has it", async () => {
    serve({ "backup-ai": () => [200, connected], "backup-ai/remove": () => [200, { ...connected, removed: true }] });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Remove the backup" }, WAIT));
    expect(await screen.findByText("The backup is still connected. Try again in a moment.", undefined, WAIT)).toBeInTheDocument();
    expect(screen.queryByText(/The backup is removed/)).toBeNull();
  });

  it("shows the server's refusal, such as the main AI given again", async () => {
    serve({ "backup-ai": body => body ? [400, { error: "That is the service your main AI uses already. A backup steps in when the main AI fails, so it has to be another service." }] : [200, none] });
    show();
    await screen.findByText("No backup AI is connected.", undefined, WAIT);
    fireEvent.change(screen.getByLabelText(/Backup model/), { target: { value: "same" } });
    fireEvent.change(screen.getByLabelText(/Backup key/), { target: { value: "same-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Test and connect as backup" }));
    expect(await screen.findByText(/That is the service your main AI uses already/, undefined, WAIT)).toBeInTheDocument();
  });
});

describe("the routines' check with a backup", () => {
  afterEach(() => cleanup());
  const status = { available: true, provider: "openai-codex", model: "gpt-fictional", source: "hermes" as const, key: null };
  it("says the backup carries the work when the main AI did not answer", () => {
    render(<RoutineAIState status={{ ...status, check: { at: "2026-10-22T10:00:00Z", ok: false, error: "The AI account reached a usage limit.", backup: { ok: true, model: "fictional/backup-model" } } }} checking={false} onCheck={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Your backup AI answered instead, so the daily work goes on until the main one is back.");
  });
  it("says when both are fine, and when the backup did not answer", () => {
    const { rerender } = render(<RoutineAIState status={{ ...status, check: { at: "2026-10-22T10:00:00Z", ok: true, backup: { ok: true, model: "fictional/backup-model" } } }} checking={false} onCheck={() => {}} />);
    expect(screen.getByText(/answered too/)).toHaveTextContent("Your backup AI (fictional/backup-model) answered too.");
    rerender(<RoutineAIState status={{ ...status, check: { at: "2026-10-22T10:00:00Z", ok: true, backup: { ok: false, error: "Its key was refused.", model: "fictional/backup-model" } } }} checking={false} onCheck={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Your backup AI (fictional/backup-model) did not answer. Its key was refused.");
  });
});

// The backup offers exactly the main AI's choices (follow-up to discussion #20), the ChatGPT plan
// included wherever Hermes runs the routines, through one sign-in shared by both forms.
describe("the same choices for the main AI and the backup", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const options = (select: HTMLSelectElement) => Array.from(select.options).map(o => o.textContent);
  const settings = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ConnectAI /></QueryClientProvider>);

  it("lists the same services in both forms, the ChatGPT plan among them where Hermes runs", async () => {
    serve({ "routine-ai": () => [200, { available: true, provider: "openrouter", model: "x/y", source: "settings", key: true, check: { at: new Date().toISOString(), ok: true } }], "backup-ai": () => [200, none], "ai-signin": () => [200, { available: true, state: "idle" }] });
    settings();
    await screen.findByText("No backup AI is connected.", undefined, WAIT);
    const main = screen.getByLabelText("Your AI service") as HTMLSelectElement, backup = screen.getByLabelText("Backup AI service") as HTMLSelectElement;
    expect(options(main)).toEqual(["OpenRouter", "OpenAI", "ChatGPT (sign in with your ChatGPT plan)", "Another service"]);
    expect(options(backup)).toEqual(options(main));
  });

  it("offers no plan sign-in in either form where no Hermes runs the routines", async () => {
    serve({ "routine-ai": () => [200, { available: false }], "backup-ai": () => [200, { ...none, hermes: false }], "ai-signin": () => [200, { available: false, state: "idle" }] });
    settings();
    await screen.findByText("No backup AI is connected.", undefined, WAIT);
    expect(options(screen.getByLabelText("Your AI service") as HTMLSelectElement)).toEqual(["OpenRouter", "OpenAI", "Another service"]);
    expect(options(screen.getByLabelText("Backup AI service") as HTMLSelectElement)).toEqual(["OpenRouter", "OpenAI", "Another service"]);
  });

  it("signs a ChatGPT plan in as the backup: address and code, then the model that answered", async () => {
    let state: any = { available: true, state: "idle" }, polls = 0;
    const calls = serve({
      "ai-signin": () => { polls++; if (state.state === "waiting" && polls > 2) state = { available: true, state: "connecting", as: "backup" }; else if (state.state === "connecting") state = { available: true, state: "connected", as: "backup", model: "gpt-fictional" }; return [200, state]; },
      "ai-signin/start": body => { state = { available: true, state: "waiting", as: body.as, url: "https://auth.openai.com/codex/device", code: "ABCD-12345" }; return [200, state]; },
    });
    const connected = vi.fn();
    render(<PlanSignIn as="backup" every={20} onConnected={connected} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with ChatGPT" }, WAIT));
    expect(await screen.findByText("ABCD-12345", undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "https://auth.openai.com/codex/device" })).toHaveAttribute("target", "_blank");
    expect(calls.find(c => c.route === "ai-signin/start")?.body).toEqual({ as: "backup" });
    await waitFor(() => expect(connected).toHaveBeenCalledTimes(1), WAIT);
    expect(connected.mock.calls[0][0]).toMatchObject({ state: "connected", as: "backup", model: "gpt-fictional" });
  });

  it("says why the plan cannot be both the main AI and the backup, and lets the person try again after a failure", async () => {
    serve({ "ai-signin": () => [200, { available: true, state: "failed", as: "main", error: "The code ran out. Nothing is broken: start again for a new code." }],
      "ai-signin/start": () => [400, { error: "That is the service your backup AI uses. Remove the backup first, or choose another service for your main AI." }] });
    const connected = vi.fn();
    render(<PlanSignIn as="main" onConnected={connected} />);
    expect(await screen.findByText(/The code ran out/, undefined, WAIT)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/That is the service your backup AI uses/, undefined, WAIT)).toBeInTheDocument();
    expect(connected).not.toHaveBeenCalled();
  });

  it("does not report a sign-in that finished before this form was opened", async () => {
    serve({ "ai-signin": () => [200, { available: true, state: "connected", as: "backup", model: "gpt-old" }] });
    const connected = vi.fn();
    render(<PlanSignIn as="backup" onConnected={connected} />);
    expect(await screen.findByRole("button", { name: "Sign in with ChatGPT" }, WAIT)).toBeInTheDocument();
    await new Promise(r => setTimeout(r, 30));
    expect(connected).not.toHaveBeenCalled();
  });
});
