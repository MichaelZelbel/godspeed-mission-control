// A clipped page opened in its own tab runs on the notebook's own address, so the policy put in front
// of it must stop a form inside it from posting anywhere (the notebook's API included).
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

it("the policy injected into a clipped page forbids form posts", () => {
  const source = readFileSync(new URL("./WebClipPreview.tsx", import.meta.url), "utf8");
  expect(source).toContain("form-action 'none'");
});
