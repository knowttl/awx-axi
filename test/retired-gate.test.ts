import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const GATE_PHRASES = [
  ".no-mistakes.yaml",
  "no-mistakes gate",
  "no-mistakes pipeline",
  "no-mistakes check",
  "no-mistakes review",
  "no-mistakes validate",
  "gated by no-mistakes",
  "validated by no-mistakes",
  "run no-mistakes",
  "runs no-mistakes",
];

function docFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return docFiles(path);
    return /^changelog/i.test(name) ? [] : [path];
  });
}

describe("retired merge gate", () => {
  it("is not described as the current gate in instruction files or docs", () => {
    const files = [
      ...["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"].flatMap((name) => {
        const path = join(ROOT, name);
        try {
          statSync(path);
          return [path];
        } catch {
          return [];
        }
      }),
      ...docFiles(join(ROOT, "docs")),
    ];
    const offenders = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          GATE_PHRASES.some((phrase) => line.toLowerCase().includes(phrase))
            ? [`${file.slice(ROOT.length + 1)}:${index + 1}: ${line.trim()}`]
            : [],
        ),
    );
    expect(offenders).toEqual([]);
  });
});
