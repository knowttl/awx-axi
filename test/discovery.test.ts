import { readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd(), "test");
const discovered = /\.(test|spec)\.[cm]?[jt]sx?$/;
const helperDirs = new Set(["live", "support", "fixtures", "contracts"]);

const listFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return helperDirs.has(entry.name) && dir === root ? [] : listFiles(join(dir, entry.name));
    }
    return [relative(root, join(dir, entry.name))];
  });

describe("test discovery", () => {
  it("every file under test/ outside helper folders matches the Vitest default include pattern", () => {
    const unmatched = listFiles(root).filter((file) => !discovered.test(file));
    expect(unmatched).toEqual([]);
  });
});
