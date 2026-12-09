import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const GATE_NAME = /(?<![.\w/-])no-mistakes(?![\w-])/i;

function markdownUnder(root: string, dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === join(root, "docs", "design") ? [] : markdownUnder(root, path);
    return /\.(md|markdown)$/i.test(entry.name) && !/^CHANGELOG(\.[^.]+)?$/i.test(entry.name) ? [path] : [];
  });
}

function findOffenders(root: string): string[] {
  const rootFiles = ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md", "README.md"]
    .map((name) => join(root, name))
    .filter((path) => existsSync(path) && !lstatSync(path).isSymbolicLink());
  const docs = join(root, "docs");
  const files = [...rootFiles, ...(existsSync(docs) ? markdownUnder(root, docs) : [])];
  const offenders = files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        GATE_NAME.test(line) ? [`${relative(root, file)}:${index + 1}: ${line.trim()}`] : [],
      ),
  );
  if (existsSync(join(root, ".no-mistakes.yaml"))) offenders.push(".no-mistakes.yaml exists");
  return offenders;
}

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "retired-gate-"));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), body);
  }
  return root;
}

function offendersFor(files: Record<string, string>): string[] {
  const root = fixture(files);
  try {
    return findOffenders(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("retired merge gate", () => {
  it("is not named in instruction files or docs and has no config file", () => {
    expect(findOffenders(ROOT)).toEqual([]);
  });

  it("flags the gate name after a dot", () => {
    expect(offendersFor({ "docs/a.md": "see .no-mistakes.yaml\n" })).toHaveLength(1);
  });

  it("flags the gate name in every Markdown extension and letter case", () => {
    const hits = offendersFor({
      "docs/a.markdown": "no-mistakes\n",
      "docs/b.MD": "no-mistakes\n",
      "docs/c.Markdown": "no-mistakes\n",
    });
    expect(hits).toHaveLength(3);
  });

  it("skips only files named CHANGELOG or CHANGELOG.<ext>", () => {
    expect(offendersFor({ "docs/CHANGELOG.md": "no-mistakes\n", "docs/changelog.markdown": "no-mistakes\n" })).toEqual([]);
    expect(offendersFor({ "docs/changelog-notes.md": "no-mistakes\n" })).toHaveLength(1);
    expect(offendersFor({ "docs/CHANGELOGS.md": "no-mistakes\n" })).toHaveLength(1);
  });

  it("excludes docs/design", () => {
    expect(offendersFor({ "docs/design/a.md": "no-mistakes\n" })).toEqual([]);
  });
});
