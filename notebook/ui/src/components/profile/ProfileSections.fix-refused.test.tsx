// @vitest-environment jsdom
// "Fix a mistake" on a fact keeps its form open when the server refuses the new words, with what
// the person typed still in it, so a mistyped birthday can be corrected without writing it again.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { WAIT } from "@/test/wait-limits";
import { ProfileSections } from "./ProfileSections";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" }, loading: false }) }));

afterEach(cleanup);

const category = {
  id: "other", user_id: "u", name: "Other", slug: "other", icon: null, description: null, sort_order: 1,
  is_default: true, visibility_scope: "all", created_at: "", updated_at: "",
};
const fact = {
  claim_id: "c1", user_id: "u", subject_type: "contact", subject_id: "p1", contact_id: "p1",
  attribute: "date-of-birth", value: "1 May 1990", valid_from: null, valid_to: null, is_current: true,
  confidence: null, cardinality: null, origin: "user", rank: null, evidence_quote: null,
  source_type: null, source_id: null, review_by: null, created_at: "", updated_at: "",
  slot_id: "s1", label: "Date of birth", category_slug: "other", category_name: "Other",
  visibility_scope: "all", is_pinned: false, show_to_agent: true, has_conflict: false,
};

async function openFix(fix: (fact: unknown, value: string) => Promise<unknown>) {
  render(
    <MemoryRouter><TooltipProvider>
      <ProfileSections
        categories={[category] as any}
        facts={[fact] as any}
        actions={{ fix } as any}
        showEmptyCategories
        showPinned={false}
        onUpdateCategory={vi.fn()}
        onDeleteCategory={vi.fn()}
        onAddCategory={vi.fn()}
      />
    </TooltipProvider></MemoryRouter>,
  );
  const trigger = await screen.findByRole("button", { name: "Edit entry" }, WAIT);
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByText("Fix a mistake", undefined, WAIT));
  const box = await screen.findByPlaceholderText("Your answer...", undefined, WAIT);
  fireEvent.change(box, { target: { value: "31 February 1990" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  return box;
}

describe("Fix a mistake", () => {
  it("keeps the form and the typed words when the server refuses them", async () => {
    const fix = vi.fn(() => Promise.reject(new Error('Expected a real day of birth for birthday but got "31 February 1990"')));
    await openFix(fix);
    expect(await screen.findByRole("alert", {}, { timeout: 5000 })).toHaveTextContent("real day of birth");
    expect(screen.getByPlaceholderText("Your answer...")).toHaveValue("31 February 1990");
  });

  it("closes the form once the server has the fix", async () => {
    const fix = vi.fn(() => Promise.resolve());
    await openFix(fix);
    await waitFor(() => expect(screen.queryByPlaceholderText("Your answer...")).toBeNull(), { timeout: 5000 });
    expect(fix).toHaveBeenCalledWith(expect.objectContaining({ claim_id: "c1" }), "31 February 1990");
  });
});
