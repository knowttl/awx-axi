export const nonNegotiableTitles = [
  "Audit before editing.",
  "Enforce the constraint ladder.",
  "Prove checks before trusting them.",
  "Verify real behaviour.",
  "Match ceremony to stakes.",
  "Derive the design from observable contracts.",
];
export const testQualitySentences = [
  "Write and review every test against these rules.",
  "Trust upstream invariants: do not test states that types, schemas or database constraints already rule out.",
  "Assert outcomes from an agreed source",
  "Mock only true external boundaries",
  "Test through the public interface: no private helpers",
  "Every assertion must be able to fail when the behaviour breaks",
];
export const canonicalMarker = "BEGIN canonical test-quality rules";
export const byteLength = (text: string): number => Buffer.byteLength(text, "utf8");

export const lineCount = (text: string): number => text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

export const withinBudget = (text: string): boolean => byteLength(text) < 4096 && lineCount(text) < 25;

export const countContained = (text: string, needles: string[]): number =>
  needles.filter((needle) => text.includes(needle)).length;

export const pastesBstackText = (text: string): boolean =>
  countContained(text, nonNegotiableTitles) >= 2 ||
  countContained(text, testQualitySentences) >= 2 ||
  text.includes(canonicalMarker);

export const keepsCredentialException = (text: string): boolean => {
  const designLines = text.split("\n").filter((line) => line.includes("docs/design.md"));
  return (designLines[0] ?? "").toLowerCase().includes("credential");
};


const discovered = /\.(test|spec)\.[cm]?[jt]sx?$|^gate-prepare\.node-test\.mjs$/;
const testNamed = /\.(test|spec|node)\.[^/\\]*$|\.node-test\.[^/\\]*$/;
const helperDirs = new Set(["support", "fixtures", "contracts", "live"]);

const segments = (file: string): string[] => file.split(/[\\/]/);

const isHelper = (file: string): boolean => segments(file).slice(0, -1).some((s) => helperDirs.has(s));

export const undiscoveredTests = (files: string[]): string[] =>
  files.filter((file) => !isHelper(file) && !discovered.test(segments(file).at(-1) ?? ""));

export const testNamedHelpers = (files: string[]): string[] =>
  files.filter((file) => isHelper(file) && testNamed.test(segments(file).at(-1) ?? ""));

export const forbiddenLines = ["Tests are never required first", "Never ask for a test to be written first"];

export const includesIgnoringCase = (text: string, needle: string): boolean =>
  text.toLowerCase().includes(needle.toLowerCase());

export const keepsBstackPointers = (text: string): boolean =>
  text.includes("Read the canonical test-quality rules in the verification skill.") &&
  text.includes("Follow the bstack Non-negotiables in /bstack-mode.");
