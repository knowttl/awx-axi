import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const GATE_NAME = /(?<![.\w/-])no-mistakes(?![\w-])/i;

function markdownUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === join(ROOT, "docs", "design") ? [] : markdownUnder(path);
    return entry.name.endsWith(".md") && !/^changelog/i.test(entry.name) ? [path] : [];
  });
}

describe("retired merge gate", () => {
  it("is not named in instruction files or docs and has no config file", () => {
    const rootFiles = ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"]
      .map((name) => join(ROOT, name))
      .filter((path) => existsSync(path) && !lstatSync(path).isSymbolicLink());
    const files = [...rootFiles, ...markdownUnder(join(ROOT, "docs"))];
    const offenders = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          GATE_NAME.test(line) ? [`${relative(ROOT, file)}:${index + 1}: ${line.trim()}`] : [],
        ),
    );
    if (existsSync(join(ROOT, ".no-mistakes.yaml"))) offenders.push(".no-mistakes.yaml exists");
    expect(offenders).toEqual([]);
  });
});
