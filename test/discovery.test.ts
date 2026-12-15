import { readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { testNamedHelpers, undiscoveredTests } from "./support/guards.js";

const root = resolve(process.cwd(), "test");

const listFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(dir, entry.name))
      : [relative(root, join(dir, entry.name))],
  );

describe("test discovery", () => {
  it("names a test file that the discovery pattern does not match", () => {
    expect(undiscoveredTests(["a.test.ts", "scratch.node.ts", "support/x.ts"])).toEqual(["scratch.node.ts"]);
  });

  it("names a helper file that is named like a test", () => {
    expect(
      testNamedHelpers(["support/scratch.node.ts", "fixtures/a.test.json", "contracts/b.spec.ts", "support/ok.ts"]),
    ).toEqual(["support/scratch.node.ts", "fixtures/a.test.json", "contracts/b.spec.ts"]);
  });

  it("accepts every node-test file the command globs and rejects node-test files in helper folders", () => {
    expect(undiscoveredTests(["gate-prepare.node-test.mjs", "other.node-test.mjs", "scratch.node-test.js"])).toEqual(["scratch.node-test.js"]);
    expect(testNamedHelpers(["support/x.node-test.mjs"])).toEqual(["support/x.node-test.mjs"]);
  });

  it("treats the live folder as a helper folder", () => {
    expect(testNamedHelpers(["live/commands.test.ts", "live/support/live.ts"])).toEqual(["live/commands.test.ts"]);
    expect(undiscoveredTests(["live/commands.live.ts"])).toEqual([]);
  });

  it("classifies Windows separated paths", () => {
    expect(testNamedHelpers(["support\\scratch.node.ts", "support\\ok.ts"])).toEqual(["support\\scratch.node.ts"]);
    expect(undiscoveredTests(["support\\x.ts", "scratch.node.ts", "sub\\a.test.ts"])).toEqual(["scratch.node.ts"]);
  });

  it("every file under test/ outside helper folders matches the command's discovery pattern", () => {
    const files = listFiles(root);
    for (const file of undiscoveredTests(files)) {
      expect.fail(`test/${file} is not matched by the vitest discovery pattern`);
    }
  });

  it("no file in a helper folder is named like a test", () => {
    const files = listFiles(root);
    for (const file of testNamedHelpers(files)) {
      expect.fail(`test/${file} is in a helper folder but is named like a test`);
    }
  });
});
