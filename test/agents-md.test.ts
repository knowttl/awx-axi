import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd());
const skippedDirs = new Set([".git", "node_modules", "testdata"]);
const principleLines = [
  "Audit before editing.",
  "Enforce the constraint ladder.",
  "Prove checks before trusting them.",
  "Verify real behaviour.",
  "Match ceremony to stakes.",
  "Derive the design from observable contracts.",
];
const testsAfterLine = "tests are never required first";
const canonicalMarker = "BEGIN canonical test-quality rules";

const findAgentsFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return skippedDirs.has(entry.name) ? [] : findAgentsFiles(join(dir, entry.name));
    }
    return entry.name === "AGENTS.md" ? [join(dir, entry.name)] : [];
  });

const lineList = (text: string): string[] => text.trimEnd().split("\n");

const pastesPrinciples = (text: string): boolean =>
  lineList(text).filter((line) => principleLines.some((p) => line.includes(p))).length >= 2;

const pastesCanonicalBlock = (text: string): boolean =>
  lineList(text).some((line) => line.includes(canonicalMarker));

const pastesTestsAfter = (text: string): boolean =>
  lineList(text).some((line) => line.toLowerCase().includes(testsAfterLine));

const lineCount = (text: string): number =>
  text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

const keepsCredentialException = (text: string): boolean =>
  lineList(text)
    .filter((line) => line.includes("docs/design.md"))
    .slice(0, 1)
    .every((line) => line.toLowerCase().includes("credential")) &&
  text.includes("docs/design.md");

const bansTestFirstRequest = (text: string): boolean =>
  text.toLowerCase().includes("never ask for a test to be written first");

const overBudget = (text: string): boolean =>
  lineCount(text) >= 25 || Buffer.byteLength(text, "utf8") >= 4096;

describe("AGENTS.md rules home check", () => {
  it("passes on every AGENTS.md in the repo", () => {
    const files = findAgentsFiles(root);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(pastesPrinciples(text), `${file} pastes bstack principles`).toBe(false);
      expect(pastesCanonicalBlock(text), `${file} pastes the canonical test-quality block`).toBe(false);
      expect(pastesTestsAfter(text), `${file} asks for tests after the code`).toBe(false);
    }
  });

  it("keeps the root AGENTS.md within the line and byte budget", () => {
    expect(overBudget(readFileSync(join(root, "AGENTS.md"), "utf8"))).toBe(false);
  });

  it("flags two pasted principle lines", () => {
    expect(pastesPrinciples("Audit before editing.\nVerify real behaviour.\n")).toBe(true);
  });

  it("accepts a single principle line", () => {
    expect(pastesPrinciples("Audit before editing.\n")).toBe(false);
  });

  it("flags the canonical block marker", () => {
    expect(pastesCanonicalBlock("<!-- BEGIN canonical test-quality rules -->\n")).toBe(true);
  });

  it("flags 25 lines and accepts 24 lines with a trailing newline", () => {
    expect(overBudget("x\n".repeat(25))).toBe(true);
    expect(overBudget("x\n".repeat(24))).toBe(false);
  });

  it("flags exactly 4096 bytes", () => {
    expect(overBudget("x".repeat(4096))).toBe(true);
  });

  it("counts real trailing blank lines", () => {
    expect(overBudget("x\n".repeat(24) + "\n\n")).toBe(true);
    expect(overBudget("x\n".repeat(23) + "\n")).toBe(false);
  });

  it("flags more than 4096 bytes", () => {
    expect(overBudget("x".repeat(4097))).toBe(true);
    expect(overBudget("x".repeat(4095))).toBe(false);
  });

  it("flags the tests-after instruction on its own line", () => {
    expect(pastesTestsAfter("Keep it short.\ntests are never required first\n")).toBe(true);
  });

  it("flags the capitalised tests-after sentence on its own", () => {
    expect(pastesTestsAfter("Tests are never required first.\n")).toBe(true);
  });

  it("accepts text without the tests-after instruction", () => {
    expect(pastesTestsAfter("Write the failing test first.\n")).toBe(false);
  });

  it("flags a design pointer without the credential exception", () => {
    expect(keepsCredentialException("- Design: `docs/design.md` is authoritative.\n")).toBe(false);
  });

  it("checks the first design line even when a later line mentions the credential standard", () => {
    expect(
      keepsCredentialException(
        "- Design: `docs/design.md` is authoritative.\n- Also see `docs/design.md` for the credential standard.\n",
      ),
    ).toBe(false);
  });

  it("accepts a title-cased credential exception on the design pointer", () => {
    expect(keepsCredentialException("- Design: `docs/design.md`, except Credential handling.\n")).toBe(true);
  });

  it("accepts a design pointer with the credential exception", () => {
    expect(
      keepsCredentialException("- Design: `docs/design.md` is authoritative, except credential handling.\n"),
    ).toBe(true);
  });

  it("flags a review gate that bans asking for a test first", () => {
    expect(bansTestFirstRequest("Never ask for a test to be written first.\n")).toBe(true);
  });

  it("accepts a review gate that allows asking for a test first", () => {
    expect(bansTestFirstRequest("Do not ask for tests only to raise coverage.\n")).toBe(false);
  });

  it("keeps the credential exception and the review gate wording in the repo files", () => {
    expect(keepsCredentialException(readFileSync(join(root, "AGENTS.md"), "utf8"))).toBe(true);
    expect(bansTestFirstRequest(readFileSync(join(root, ".no-mistakes.yaml"), "utf8"))).toBe(false);
  });

  it("accepts ordinary pointer lines", () => {
    const pointers = [
      "Read the canonical test-quality rules in the verification skill.",
      "**Test quality.** See docs/testing.md.",
      "Follow the bstack Non-negotiables in /bstack-mode.",
    ].join("\n");
    expect(pastesPrinciples(pointers)).toBe(false);
    expect(pastesCanonicalBlock(pointers)).toBe(false);
    expect(pastesTestsAfter(pointers)).toBe(false);
    expect(overBudget(pointers)).toBe(false);
  });
});
