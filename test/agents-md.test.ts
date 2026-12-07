import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd());
const skippedDirs = new Set([".git", "node_modules", "testdata"]);
const nonNegotiableTitles = [
  "Audit before editing.",
  "Enforce the constraint ladder.",
  "Prove checks before trusting them.",
  "Verify real behaviour.",
  "Match ceremony to stakes.",
  "Derive the design from observable contracts.",
];
const testQualitySentences = [
  "Write and review every test against these rules.",
  "Trust upstream invariants: do not test states that types, schemas or database constraints already rule out.",
  "Assert outcomes from an agreed source",
  "Mock only true external boundaries",
  "Test through the public interface: no private helpers",
  "Every assertion must be able to fail when the behaviour breaks",
];
const canonicalMarker = "BEGIN canonical test-quality rules";
const pointerLines = [
  "Read the canonical test-quality rules in the verification skill.",
  "**Test quality.** See docs/testing.md.",
  "Follow the bstack Non-negotiables in /bstack-mode.",
];

const findAgentsFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return skippedDirs.has(entry.name) ? [] : findAgentsFiles(join(dir, entry.name));
    }
    return entry.name === "AGENTS.md" ? [join(dir, entry.name)] : [];
  });

const byteLength = (text: string): number => Buffer.byteLength(text, "utf8");

const lineCount = (text: string): number => text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

const withinBudget = (text: string): boolean => byteLength(text) < 4096 && lineCount(text) < 25;

const countContained = (text: string, needles: string[]): number =>
  needles.filter((needle) => text.includes(needle)).length;

const pastesBstackText = (text: string): boolean =>
  countContained(text, nonNegotiableTitles) >= 2 ||
  countContained(text, testQualitySentences) >= 2 ||
  text.includes(canonicalMarker);

const keepsCredentialException = (text: string): boolean => {
  const designLines = text.split("\n").filter((line) => line.includes("docs/design.md"));
  return (designLines[0] ?? "").toLowerCase().includes("credential");
};

const repoAgentsTexts = (): string[] => findAgentsFiles(root).map((file) => readFileSync(file, "utf8"));
const reviewGateText = (): string => readFileSync(join(root, ".no-mistakes.yaml"), "utf8");

describe("AGENTS.md budget", () => {
  it("accepts 4095 bytes", () => {
    expect(withinBudget("x".repeat(4095))).toBe(true);
  });

  it("rejects 4096 bytes", () => {
    expect(withinBudget("x".repeat(4096))).toBe(false);
  });

  it("accepts 24 lines", () => {
    expect(withinBudget("x\n".repeat(24))).toBe(true);
  });

  it("rejects 25 lines", () => {
    expect(withinBudget("x\n".repeat(25))).toBe(false);
  });

  it("rejects a file padded with trailing blank lines to 25 lines", () => {
    expect(withinBudget("x\n".repeat(23) + "\n\n")).toBe(false);
  });

  it("holds for the root AGENTS.md", () => {
    const text = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(byteLength(text)).toBeLessThan(4096);
    expect(lineCount(text)).toBeLessThan(25);
  });
});

describe("AGENTS.md pasted bstack text", () => {
  it("fails when the six test-quality sentences are pasted without an HTML comment", () => {
    expect(pastesBstackText(testQualitySentences.join("\n"))).toBe(true);
  });

  it("fails when two Non-negotiable lines are pasted", () => {
    expect(pastesBstackText("Audit before editing.\nVerify real behaviour.\n")).toBe(true);
  });

  it("fails on the canonical rules marker", () => {
    expect(pastesBstackText("<!-- BEGIN canonical test-quality rules -->\n")).toBe(true);
  });

  it("passes one Non-negotiable title alone", () => {
    expect(pastesBstackText("Audit before editing.\n")).toBe(false);
  });

  it("passes the three pointer lines", () => {
    expect(pastesBstackText(pointerLines.join("\n"))).toBe(false);
  });

  it("holds for every AGENTS.md in the repo", () => {
    const files = findAgentsFiles(root);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(pastesBstackText(readFileSync(file, "utf8")), `${file} pastes bstack text`).toBe(false);
    }
  });
});

describe("forbidden lines", () => {
  it("keeps Tests are never required first out of every AGENTS.md", () => {
    for (const text of repoAgentsTexts()) {
      expect(text.includes("Tests are never required first")).toBe(false);
    }
  });

  it("keeps Tests are never required first out of the review gate", () => {
    expect(reviewGateText().includes("Tests are never required first")).toBe(false);
  });

  it("keeps tests are never required first out of every AGENTS.md", () => {
    for (const text of repoAgentsTexts()) {
      expect(text.includes("tests are never required first")).toBe(false);
    }
  });

  it("keeps tests are never required first out of the review gate", () => {
    expect(reviewGateText().includes("tests are never required first")).toBe(false);
  });

  it("keeps Never ask for a test to be written first out of every AGENTS.md", () => {
    for (const text of repoAgentsTexts()) {
      expect(text.includes("Never ask for a test to be written first")).toBe(false);
    }
  });

  it("keeps Never ask for a test to be written first out of the review gate", () => {
    expect(reviewGateText().includes("Never ask for a test to be written first")).toBe(false);
  });

  it("keeps never ask for a test to be written first out of every AGENTS.md", () => {
    for (const text of repoAgentsTexts()) {
      expect(text.includes("never ask for a test to be written first")).toBe(false);
    }
  });

  it("keeps never ask for a test to be written first out of the review gate", () => {
    expect(reviewGateText().includes("never ask for a test to be written first")).toBe(false);
  });
});

describe("design pointer", () => {
  it("flags a design pointer without the credential exception", () => {
    expect(keepsCredentialException("- Design: `docs/design.md` is authoritative.\n")).toBe(false);
  });

  it("checks the first design line even when a later line mentions credentials", () => {
    expect(
      keepsCredentialException(
        "- Design: `docs/design.md` is authoritative.\n- Also see `docs/design.md` for the credential standard.\n",
      ),
    ).toBe(false);
  });

  it("accepts a design pointer with the credential exception", () => {
    expect(
      keepsCredentialException("- Design: `docs/design.md` is authoritative, except credential handling.\n"),
    ).toBe(true);
  });

  it("holds for the root AGENTS.md", () => {
    expect(keepsCredentialException(readFileSync(join(root, "AGENTS.md"), "utf8"))).toBe(true);
  });
});
