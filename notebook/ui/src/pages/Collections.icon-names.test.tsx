// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { NewCollectionDialog } from "./Collections";

vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({ insert: vi.fn() }) } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));

afterEach(cleanup);

describe("the icon choices of a new collection", () => {
  it("each have a name to read or hear, and the chosen one says so", () => {
    render(<MemoryRouter><NewCollectionDialog open onOpenChange={() => {}} /></MemoryRouter>);
    for (const name of ["Books", "Home", "Work", "Target", "Cooking", "Pencil", "Art", "Idea", "Tool", "Plant"]) {
      expect(screen.getByRole("button", { name: `${name} icon` })).toHaveAttribute("title", name);
    }
    expect(screen.getByRole("button", { name: "Books icon" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Tool icon" }));
    expect(screen.getByRole("textbox", { name: "Icon" })).toHaveValue("🔧");
    expect(screen.getByRole("button", { name: "Tool icon" })).toHaveAttribute("aria-pressed", "true");
  });
});
