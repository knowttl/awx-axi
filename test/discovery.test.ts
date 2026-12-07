import { readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd(), "test");
const discovered = /\.(test|spec)\.[cm]?[jt]sx?$/;
const testNamed = /\.(test|spec|node)\.[^/]*$/;
const helperDirs = new Set(["support", "fixtures", "contracts"]);
const excludedDirs = new Set(["live"]);

const listFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(dir, entry.name))
      : [relative(root, join(dir, entry.name))],
  );

const segments = (file: string): string[] => file.split("/");

const isExcluded = (file: string): boolean => segments(file).slice(0, -1).some((s) => excludedDirs.has(s));

const isHelper = (file: string): boolean => segments(file).slice(0, -1).some((s) => helperDirs.has(s));

const undiscoveredTests = (files: string[]): string[] =>
  files.filter((file) => !isExcluded(file) && !isHelper(file) && !discovered.test(file));

const testNamedHelpers = (files: string[]): string[] =>
  files.filter((file) => !isExcluded(file) && isHelper(file) && testNamed.test(segments(file).at(-1) ?? ""));

describe("test discovery", () => {
  it("names a test file that the discovery pattern does not match", () => {
    expect(undiscoveredTests(["a.test.ts", "scratch.node.ts", "support/x.ts"])).toEqual(["scratch.node.ts"]);
  });

  it("names a helper file that is named like a test", () => {
    expect(
      testNamedHelpers(["support/scratch.node.ts", "fixtures/a.test.json", "contracts/b.spec.ts", "support/ok.ts"]),
    ).toEqual(["support/scratch.node.ts", "fixtures/a.test.json", "contracts/b.spec.ts"]);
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
