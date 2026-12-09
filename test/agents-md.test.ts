import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  forbiddenLines,
  includesIgnoringCase,
  keepsBstackPointers,
  keepsCredentialException,
  pastesBstackText,
  testQualitySentences,
  withinBudget,
} from "./support/guards.js";

const root = resolve(process.cwd());
const skippedDirs = new Set([".git", "node_modules", "testdata"]);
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

const repoAgentsTexts = (): string[] => findAgentsFiles(root).map((file) => readFileSync(file, "utf8"));
const reviewGatePath = join(root, ".no-mistakes.yaml");
const reviewGateText = (): string => (existsSync(reviewGatePath) ? readFileSync(reviewGatePath, "utf8") : "");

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
    expect(withinBudget(readFileSync(join(root, "AGENTS.md"), "utf8"))).toBe(true);
  });
});

describe("AGENTS.md pasted bstack text", () => {
  it("fails when the six test-quality sentences are pasted without an HTML comment", () => {
    expect(pastesBstackText(testQualitySentences.join("\n"))).toBe(true);
  });

  it("fails on exactly two test-quality sentences", () => {
    expect(pastesBstackText(testQualitySentences.slice(0, 2).join("\n"))).toBe(true);
  });

  it("fails on any one test-quality sentence paired with another", () => {
    for (const [index, sentence] of testQualitySentences.entries()) {
      const other = testQualitySentences[(index + 1) % testQualitySentences.length] ?? "";
      expect(pastesBstackText(`${sentence}\n${other}\n`), sentence).toBe(true);
    }
  });

  it("passes one test-quality sentence alone", () => {
    for (const sentence of testQualitySentences) {
      expect(pastesBstackText(`${sentence}\n`), sentence).toBe(false);
    }
  });

  it("passes the same Non-negotiable title twice", () => {
    expect(pastesBstackText("Audit before editing.\nAudit before editing.\n")).toBe(false);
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

describe("forbidden lines in any capitalisation", () => {
  it("matches a shouted forbidden line in a fixture", () => {
    for (const line of forbiddenLines) {
      expect(includesIgnoringCase(`Intro.\n${line.toUpperCase()}.\n`, line)).toBe(true);
    }
  });

  it("does not match unrelated text in a fixture", () => {
    for (const line of forbiddenLines) {
      expect(includesIgnoringCase("Write the failing test first.\n", line)).toBe(false);
    }
  });

  it("keeps every capitalisation of the tests-after line out of AGENTS.md and the review gate", () => {
    for (const text of [...repoAgentsTexts(), reviewGateText()]) {
      expect(includesIgnoringCase(text, "Tests are never required first")).toBe(false);
    }
  });

  it("keeps every capitalisation of the test-first ban out of AGENTS.md and the review gate", () => {
    for (const text of [...repoAgentsTexts(), reviewGateText()]) {
      expect(includesIgnoringCase(text, "Never ask for a test to be written first")).toBe(false);
    }
  });
});

describe("bstack pointers", () => {
  it("fails when no pointer is present", () => {
    expect(keepsBstackPointers("Project rules.\n")).toBe(false);
  });

  it("fails when only the verification pointer is present", () => {
    expect(keepsBstackPointers(`${pointerLines[0]}\n`)).toBe(false);
  });

  it("fails when only the Non-negotiables pointer is present", () => {
    expect(keepsBstackPointers(`${pointerLines[2]}\n`)).toBe(false);
  });

  it("passes when both pointers are present", () => {
    expect(keepsBstackPointers(`${pointerLines[0]}\n${pointerLines[2]}\n`)).toBe(true);
  });

  it("holds for the root AGENTS.md", () => {
    expect(keepsBstackPointers(readFileSync(join(root, "AGENTS.md"), "utf8"))).toBe(true);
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
