import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gitEnv } from "../lib/sync.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// A background push with no GitHub sign-in must fail quietly, never open a sign-in window (2026-11-03).
test("every git call of the background sync runs with no way to ask for a sign-in", () => {
  const env = gitEnv({ KEEP: "me", Gcm_Interactive: "Always", GIT_TERMINAL_PROMPT: "1" });
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(env.GCM_INTERACTIVE, "Never");
  assert.equal(env.Gcm_Interactive, undefined, "a differently spelled copy is removed");
  assert.equal(env.KEEP, "me");
  assert.equal(gitEnv().GCM_INTERACTIVE, "Never", "with no extra environment too");
  // And no file under lib/ starts git any other way.
  let seen = 0;
  for (const name of fs.readdirSync(path.join(root, "lib")).filter((f) => f.endsWith(".mjs"))) {
    const lines = fs.readFileSync(path.join(root, "lib", name), "utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!/(spawnSync|spawn|execFileSync|execFile|run)\(\s*"git"/.test(line)) return;
      seen++;
      assert.match(line + (lines[i + 1] || ""), /gitEnv\(/, `lib/${name}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.ok(seen >= 1);
});
