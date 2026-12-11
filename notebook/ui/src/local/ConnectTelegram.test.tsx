// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom/vitest";
import ConnectTelegram, { TelegramConnect } from "./ConnectTelegram";

// The one sentence the page and the Settings' Telegram section show where Telegram cannot be
// connected on this notebook (issue #915).
const TELEGRAM_UNAVAILABLE = "Telegram cannot be connected on this notebook; it becomes available once the assistant is installed and runs this notebook (run the Godspeed installer again to install it).";
// What the page says where the server's operator switched Telegram off (issue #919): the installer
// would not help there, so the sentence says to ask the person who runs the server instead.
const TELEGRAM_SWITCHED_OFF = "The person who runs this server has switched Telegram off; asking them to switch it on is the way to get it here.";
import { WAIT } from "@/test/wait-limits";

// The Telegram step of the one-click server's setup page (16 October 2026). A bot its owner has
// chatted with before shows no Start button, so the page also shows the message to send instead;
// and the connect call carries the browser's time zone and address for the setup chat.
const waiting = { available: true, managed: "web", connected: true, phase: "waiting", bot: { username: "fictional_bot", name: "Fictional" },
  link: "https://t.me/fictional_bot?start=fictionalCode0123456789abcdefgh", start_message: "/start fictionalCode0123456789abcdefgh" };
const none = { available: true, managed: "web", connected: false, phase: "none" };
function show(answers: Record<string, unknown | (() => unknown)>, props: { autoPair?: boolean } = {}) {
  const calls: { route: string; body: any }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const route = String(url).replace(/^\/api\//, "");
    calls.push({ route, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const answer=answers[route];
    return new Response(JSON.stringify(typeof answer==='function'?answer():answer), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TelegramConnect {...props} /></QueryClientProvider>);
  return calls;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("TelegramConnect", () => {
  it("names the Start button, and shows the start message to copy for a bot used before", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    show({ telegram: waiting });
    expect(await screen.findByText(/Open it in Telegram with the button below and press/, undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText("Used this bot before and see no Start button? Then send it this message:")).toBeInTheDocument();
    expect(screen.getByText("/start fictionalCode0123456789abcdefgh").tagName).toBe("CODE");
    expect(screen.getByRole("img", { name: "QR code that opens @fictional_bot in Telegram" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("/start fictionalCode0123456789abcdefgh"), WAIT);
    expect(await screen.findByRole("button", { name: "Copied" }, WAIT)).toBeInTheDocument();
    expect(screen.getByText(/The code works once and makes you the bot's owner\. Then setup goes on in the chat: you connect an AI, about five minutes\. Getting to know you comes afterwards, whenever you like\./)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/GitHub|briefing/);
  });
  it("sends the browser's time zone and address with the key", async () => {
    const calls = show({ telegram: none, "telegram/connect": waiting });
    fireEvent.change(await screen.findByLabelText("Your bot's key", undefined, WAIT), { target: { value: "123456789:AAHfictionalKeyForTestsOnly_0123456789" } });
    fireEvent.click(screen.getByRole("button", { name: "Check and connect" }));
    await screen.findByText("/start fictionalCode0123456789abcdefgh", undefined, WAIT);
    const sent = calls.find(c => c.route === "telegram/connect")?.body;
    expect(sent).toEqual({ token: "123456789:AAHfictionalKeyForTestsOnly_0123456789", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, address: window.location.origin });
  });
  it("shows a gateway routing failure, then refreshes to the connected state", async () => {
    let reads=0;
    show({ telegram: () => ++reads===1?{ available: true, managed: "web", connected: true, phase: "gateway-route-failed", bot: { username: "fictional_bot", name: "Fictional" } }:{ available: true, managed: "web", connected: true, phase: "ready", bot: { username: "fictional_bot", name: "Fictional" } } });
    expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Telegram cannot start because this server cannot apply its Telegram API address.");
    expect(screen.queryByText(/Telegram is connected/)).not.toBeInTheDocument();
    expect(await screen.findByText(/Telegram is connected/,{}, {timeout:4500})).toBeInTheDocument();
    expect(reads).toBe(2);
  },5000);
  // Issue #915: where Telegram cannot be connected on this notebook the page said nothing at all
  // (an empty card). It now says so in one sentence, and the available state keeps the BotFather
  // steps and the key field.
  describe("the Telegram page while Telegram is not available on this notebook", () => {
    function showPage(telegram: Record<string, unknown>) {
      vi.stubGlobal("fetch", vi.fn(async (url: string) => {
        const answer = String(url).replace(/^\/api\//, "") === "telegram" ? telegram : {};
        return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
      }));
      render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><ConnectTelegram /></MemoryRouter></QueryClientProvider>);
    }
    it("says in one sentence why, and the card is never empty", async () => {
      showPage({ available: false, managed: null, connected: false, phase: "none" });
      const heading = await screen.findByRole("heading", { name: "Connect Telegram" }, WAIT);
      const card = heading.closest("div.rounded-xl") as HTMLElement | null;
      expect(card).not.toBeNull();
      expect(await screen.findByText(TELEGRAM_UNAVAILABLE, undefined, WAIT)).toBeInTheDocument();
      expect(card).toContainElement(screen.getByText(TELEGRAM_UNAVAILABLE));
    });
    // Issue #919: where the server's operator switched Telegram off, running the installer would
    // not turn Telegram on, so the page says to ask the person who runs the server instead.
    it("says the operator switched Telegram off, and not the installer advice, when the status says so", async () => {
      showPage({ available: false, managed: null, connected: false, phase: "none", reason: "switched-off" });
      const heading = await screen.findByRole("heading", { name: "Connect Telegram" }, WAIT);
      const card = heading.closest("div.rounded-xl") as HTMLElement | null;
      expect(card).not.toBeNull();
      expect(await screen.findByText(TELEGRAM_SWITCHED_OFF, undefined, WAIT)).toBeInTheDocument();
      expect(card).toContainElement(screen.getByText(TELEGRAM_SWITCHED_OFF));
      expect(screen.queryByText(TELEGRAM_UNAVAILABLE)).not.toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/installer/);
    });
    // Issue #919: where the assistant does not run the notebook, #917's installer sentence stays.
    it("keeps the installer advice where the assistant does not run the notebook", async () => {
      showPage({ available: false, managed: null, connected: false, phase: "none", reason: "no-assistant" });
      expect(await screen.findByText(TELEGRAM_UNAVAILABLE, undefined, WAIT)).toBeInTheDocument();
      expect(screen.queryByText(TELEGRAM_SWITCHED_OFF)).not.toBeInTheDocument();
    });
    it("shows the BotFather steps and the key field where Telegram is available", async () => {
      showPage({ available: true, managed: "web", connected: false, phase: "none" });
      expect(await screen.findByText(/In Telegram, open/, undefined, WAIT)).toBeInTheDocument();
      expect(screen.getByText("BotFather")).toBeInTheDocument();
      expect(screen.getByLabelText("Your bot's key")).toBeInTheDocument();
    });
  });
  // Telegram by QR code (2.0.0-beta.44): the code and the link come first, today's BotFather way
  // below it under "Make the bot yourself"; when the quick way is not reachable, today's steps show at once.
  describe("the quick way", () => {
    const pair = { quick: true, deep_link: "https://t.me/fictional_bot?start=pair-1", qr_payload: "https://t.me/fictional_bot?start=pair-1", expires_at: "2026-12-10T12:30:00Z" };
    it("shows the QR code and the link first, and the BotFather way below it", async () => {
      const calls = show({ telegram: none, "telegram/pair": pair }, { autoPair: true });
      expect(await screen.findByRole("heading", { name: "Scan with your phone, then tap Create Bot" }, WAIT)).toBeInTheDocument();
      const code = screen.getByRole("img", { name: "QR code that opens Telegram to make your bot" });
      expect(code.querySelector("svg")).not.toBeNull();
      const link = screen.getByRole("link", { name: /Open Telegram/ });
      expect(link).toHaveAttribute("href", "https://t.me/fictional_bot?start=pair-1");
      const below = screen.getByRole("heading", { name: "Make the bot yourself" });
      expect(code.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(link.compareDocumentPosition(below) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByText(/In Telegram, open/)).toBeInTheDocument();
      expect(screen.getByLabelText("Your bot's key")).toBeInTheDocument();
      expect(calls.find(c => c.route === "telegram/pair")?.body).toEqual({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, address: window.location.origin });
    });
    it("goes on to the Start step once the server says the bot is made", async () => {
      let asked = 0;
      show({ telegram: none, "telegram/pair": () => (++asked === 1 ? pair : { state: "connected", status: waiting }) }, { autoPair: true });
      expect(await screen.findByRole("heading", { name: "Scan with your phone, then tap Create Bot" }, WAIT)).toBeInTheDocument();
      expect(await screen.findByText("/start fictionalCode0123456789abcdefgh", {}, { timeout: 4500 })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Make the bot yourself" })).not.toBeInTheDocument();
    }, 6000);
    it("in Settings starts nothing until the owner asks for a code", async () => {
      const calls = show({ telegram: none, "telegram/pair": pair });
      fireEvent.click(await screen.findByRole("button", { name: "Connect by scanning a QR code" }, WAIT));
      expect(await screen.findByRole("heading", { name: "Scan with your phone, then tap Create Bot" }, WAIT)).toBeInTheDocument();
      expect(calls.filter(c => c.route === "telegram/pair").length).toBe(1);
    });
    it("never makes a link of an address that is not Telegram's", async () => {
      show({ telegram: none, "telegram/pair": { ...pair, deep_link: "javascript:alert(1)" } }, { autoPair: true });
      expect(await screen.findByText(/The quick way is not reachable just now/, undefined, WAIT)).toBeInTheDocument();
    });
    it("shows the BotFather steps at once, and says the quick way is not reachable, when pairing fails", async () => {
      show({ telegram: none, "telegram/pair": { quick: false } }, { autoPair: true });
      expect(await screen.findByText(/The quick way is not reachable just now/, undefined, WAIT)).toBeInTheDocument();
      expect(screen.getByText(/In Telegram, open/)).toBeInTheDocument();
      expect(screen.getByLabelText("Your bot's key")).toBeInTheDocument();
      expect(screen.queryByRole("img", { name: /QR code that opens Telegram/ })).not.toBeInTheDocument();
    });
  });
  it("treats a server phase it does not know as an error", async () => {
    show({ telegram: { available: true, managed: "web", connected: true, phase: "later", bot: { username: "fictional_bot", name: "Fictional" } } });
    expect(await screen.findByRole("alert", undefined, WAIT)).toHaveTextContent("Telegram returned a status this page does not understand.");
    expect(screen.queryByText(/Telegram is connected/)).not.toBeInTheDocument();
  });
});
