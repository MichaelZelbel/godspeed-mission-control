import { describe, expect, it } from "vitest";
import { canonicalLabel, relationshipPairKey } from "./relationship-canonical";

const A = { type: "contact" as const, id: "a" };
const B = { type: "contact" as const, id: "b" };

describe("step siblings", () => {
  const spellings = ["stepbrother", "stepsister", "stepsibling", "step brother", "step sister", "step sibling", "step-sibling", "step-brother", "step-sister", "Stepsister"];

  it("are never folded into plain siblings", () => {
    for (const label of ["step sibling", "step-sibling", "step brother", "step-sister"]) {
      expect(canonicalLabel(label)).toMatch(/^step/);
    }
  });

  it("are one relationship between two people, whatever the spelling", () => {
    const keys = new Set(spellings.map((label) => relationshipPairKey("u", A, B, label)));
    expect(keys.size).toBe(1);
    expect(relationshipPairKey("u", A, B, "stepsister")).toBe(relationshipPairKey("u", B, A, "step-sibling"));
    expect(relationshipPairKey("u", A, B, "step sibling")).not.toBe(relationshipPairKey("u", A, B, "sibling"));
  });
});
