import { URL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("review gate does not forbid writing a test first", () => {
  const config = read(".no-mistakes.yaml").toLowerCase();
  assert.ok(!config.includes("never ask for a test to be written first"));
});

test("root design pointer keeps the credential standard exception", () => {
  const line = read("AGENTS.md")
    .split("\n")
    .find((l) => l.includes("docs/design.md"));
  assert.ok(line, "design pointer present");
  assert.match(line, /credential/i);
});
