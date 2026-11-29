import { expect, it } from "vitest";
import { AddonProposalState } from "./AddonProposalState";

const about = { id: "about", label: "About", value: "First draft", explicit: true };
const summary = { id: "summary", label: "Summary", value: ["First draft"], explicit: false };
const original = { id: "draft", token: "initial", baseline: "original", fields: [about, summary] };

it("keeps new edits when a checked linked preview comes back", () => {
  const state = new AddonProposalState();
  state.receive(original, true);
  state.edit("about", "Revised");
  const sent = state.getSnapshot().draft!;
  expect(sent.values).toEqual({ about: "Revised" });
  expect(sent.checked).toBe(false);
  state.edit("about", "Still typing");
  state.checked(sent, { ...original, token: "rotated", fields: [
    { ...about, value: "Revised" }, { ...summary, value: ["Revised"] },
  ] });
  const draft = state.getSnapshot().draft!;
  expect(draft.proposal.token).toBe("rotated");
  expect(draft.values).toEqual({ about: "Still typing" });
  expect(draft.checked).toBe(false);
  state.undo();
  expect(state.getSnapshot().draft).toBeUndefined();
});

it("makes a late result available without replacing the overlay", () => {
  const state = new AddonProposalState();
  state.receive(original, true);
  state.edit("about", "My revision");
  const late = { ...original, id: "late" };
  state.receive(late, false);
  expect(state.getSnapshot().draft?.values).toEqual({ about: "My revision" });
  expect(state.getSnapshot().waiting?.map(item => item.proposal)).toEqual([late]);
  state.reviewWaiting(late);
  expect(state.getSnapshot().draft?.values).toEqual({ about: "My revision" });
  state.undo();
  state.reviewWaiting(late);
  expect(state.getSnapshot().draft?.proposal).toBe(late);
});
