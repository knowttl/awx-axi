import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(resolve(process.cwd(), path), "utf8");

describe("AGENTS.md stays a short pointer file", () => {
  const agents = read("AGENTS.md");

  it("stays under 25 lines", () => {
    expect(agents.trimEnd().split("\n").length).toBeLessThan(25);
  });

  it("stays under 4096 bytes", () => {
    expect(Buffer.byteLength(agents, "utf8")).toBeLessThan(4096);
  });

  it("does not paste the bstack non-negotiables", () => {
    expect(agents).not.toMatch(/^#+\s*non-negotiables/im);
  });

  it("does not paste the canonical test-quality block", () => {
    expect(agents).not.toContain("BEGIN canonical test-quality rules");
    expect(agents).not.toContain("**Test quality.**");
    expect(agents).not.toContain("Canonical source: knowttl/bstack");
  });

  it("has no tests-are-never-required-first line", () => {
    expect(agents).not.toMatch(/tests are never required first/i);
    expect(read(".no-mistakes.yaml")).not.toMatch(/never ask for a test to be written first/i);
  });

  it("keeps the design pointer with the credential standard exception", () => {
    const line = agents.split("\n").find((l) => l.includes("docs/design.md"));
    expect(line).toMatch(/credential/i);
  });
});
