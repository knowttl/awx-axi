import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";

const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("local check command installs dependencies with npm ci --ignore-scripts", () => {
  const installers = Object.keys(scripts).filter((name) => scripts[name] === "npm ci --ignore-scripts");
  assert.equal(installers.length, 1);
  assert.ok(scripts["test:selective"].startsWith(`npm run ${installers[0]} && `));
});
