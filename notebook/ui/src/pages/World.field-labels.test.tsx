// @vitest-environment jsdom
// The World page's Add a thing form names its fields (#742).
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";
import { expectFieldsNamed, isTextbox } from "@/test/field-labels";
import World from "./World";
import { EntityDetail } from "@/components/world/EntityDetail";

vi.mock("@/components/SEOHead", () => ({ SEOHead: () => null }));
vi.mock("@/components/facts/FactsPanel", () => ({ FactsPanel: () => null }));
vi.mock("@/hooks/useEntities", () => ({
  useEntityMoments: () => ({ data: [] }),
  useEntityNotes: () => ({ data: [] }),
  useUpdateEntity: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useDeleteEntity: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  ENTITY_TYPE_SUGGESTIONS: ["place"],
  useEntities: () => ({ data: [] }),
  useCreateEntity: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/useWorld", () => ({
  useWorldEntities: () => ({ data: [{ id: "p1", kind: "place", name: "Fictional Harbour", aliases: [] }], isLoading: false }),
  useWorldEvents: () => ({ data: [], isLoading: false }),
  useWorldClaims: () => ({ data: [], isLoading: false }),
}));

describe("the World page's Add a thing form", () => {
  afterEach(cleanup);
  it("names its fields", () => {
    render(<MemoryRouter><World /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Add a thing" }));
    const form = screen.getByRole("button", { name: "Add" }).parentElement!;
    expectFieldsNamed(form, [
      { name: "Name", is: isTextbox },
      { name: "Type", is: (el) => isTextbox(el) && el.getAttribute("list") === "entity-type-suggestions" },
    ]);
  });

  // 28 December 2026: the edit form of a thing had four fields and two buttons with no names for a screen reader.
  it("names the fields and the buttons of a thing's edit form", () => {
    const entity: any = { id: "e1", name: "Fictional Harbour", entity_type: "place", aliases: ["The Port"], description: "A harbour." };
    render(<MemoryRouter><EntityDetail entity={entity} onDeleted={() => {}} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Fictional Harbour");
    expect(screen.getByRole("textbox", { name: "Type" })).toHaveValue("place");
    expect(screen.getByRole("textbox", { name: "Also known as" })).toHaveValue("The Port");
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveValue("A harbour.");
    expect(screen.getByRole("button", { name: "Cancel editing" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Save" })).toBeVisible();
  });
});
