// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { ToastProvider, ToastViewport } from "@/components/ui/toast";

// On a phone a notice must never lie over the header's menu button (top of the screen), and an empty
// viewport must never eat a tap meant for something beneath it.
describe("The notice viewport", () => {
  it("sits at the bottom on phones and lets taps through", () => {
    render(<ToastProvider><ToastViewport data-testid="vp" /></ToastProvider>);
    const cls = document.querySelector("ol")!.className;
    expect(cls).toMatch(/\bbottom-0\b/);
    expect(cls).not.toMatch(/(^|\s)top-0\b/);
    expect(cls).toMatch(/\bpointer-events-none\b/);
  });
});
