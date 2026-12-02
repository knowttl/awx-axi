import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  DIST_DEPENDENT_TESTS,
  FULL_SUITE_EXACT,
  FULL_SUITE_PREFIXES,
  NON_IMPORT_DEPENDENCIES,
  detectChangedFiles,
  planSelectiveRun,
} from "../scripts/selective-test.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const alwaysExists = () => true;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

describe("planSelectiveRun", () => {
  it("skips all checks when there are no changed files", () => {
    const plan = planSelectiveRun([], { fileExists: alwaysExists, distReady: true });
    expect(plan).toEqual({
      mode: "none",
      changedFiles: [],
      relatedTargets: [],
      reasons: ["no changed files"],
      runBuild: false,
      runTypecheck: false,
      runLint: false,
    });
  });

  it("skips tests, typecheck, and lint on docs-only diffs", () => {
    const plan = planSelectiveRun(["docs/design.md", "README.md", "CONTRIBUTING.md"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("docs-only");
    expect(plan.relatedTargets).toEqual([]);
    expect(plan.runBuild).toBe(false);
    expect(plan.runTypecheck).toBe(false);
    expect(plan.runLint).toBe(false);
  });

  it("adds non-import test targets for docs/agent-guide.md and generated skill files", () => {
    const guidePlan = planSelectiveRun(["docs/agent-guide.md"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(guidePlan.mode).toBe("selective");
    expect(guidePlan.relatedTargets).toEqual(["test/agent-guide.test.ts"]);
    expect(guidePlan.runBuild).toBe(false);
    expect(guidePlan.runTypecheck).toBe(false);
    expect(guidePlan.runLint).toBe(false);

    const skillPlan = planSelectiveRun(["skills/awx-axi/SKILL.md", ".agents/skills/axi/SKILL.md"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(skillPlan.mode).toBe("selective");
    expect(skillPlan.relatedTargets).toEqual(["test/skill.test.ts"]);
    expect(skillPlan.runBuild).toBe(false);
    expect(skillPlan.runTypecheck).toBe(false);
    expect(skillPlan.runLint).toBe(false);
  });

  it("passes changed source files to runner dependency selection and rebuilds dist", () => {
    const plan = planSelectiveRun(["src/domains/approval/index.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.relatedTargets).toEqual(["src/domains/approval/index.ts"]);
    expect(plan.runBuild).toBe(true);
    expect(plan.runTypecheck).toBe(true);
    expect(plan.runLint).toBe(true);
  });

  it("passes both src/commands/auth.ts and its dynamic state-concurrency test to related selection", () => {
    const plan = planSelectiveRun(["src/commands/auth.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.relatedTargets).toEqual(["src/commands/auth.ts", "test/state-concurrency.test.ts"]);
    expect(plan.runBuild).toBe(true);
  });

  it("includes dist-executing setup and package tests when src/commands/setup.ts changes", () => {
    const plan = planSelectiveRun(["src/commands/setup.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.relatedTargets).toEqual([
      "src/commands/setup.ts",
      "test/package.test.ts",
      "test/setup.test.ts",
    ]);
    expect(plan.runBuild).toBe(true);
  });

  it("falls back to full suite for .github/ config and workflow files", () => {
    const workflowPlan = planSelectiveRun([".github/workflows/release-please.yml"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(workflowPlan.mode).toBe("full");
    expect(workflowPlan.reasons).toEqual(["unmapped file: .github/workflows/release-please.yml"]);

    const scriptPlan = planSelectiveRun([".github/scripts/build.sh"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(scriptPlan.mode).toBe("full");
    expect(scriptPlan.reasons).toEqual(["unmapped file: .github/scripts/build.sh"]);
  });

  it("rebuilds dist when a dist-executing test is edited on its own even if dist already exists", () => {
    for (const distTest of DIST_DEPENDENT_TESTS) {
      const plan = planSelectiveRun([distTest], {
        fileExists: alwaysExists,
        distReady: true,
      });
      expect(plan.mode).toBe("selective");
      expect(plan.relatedTargets).toEqual([distTest]);
      expect(plan.runBuild).toBe(true);
      expect(plan.runTypecheck).toBe(true);
      expect(plan.runLint).toBe(true);
    }
  });

  it("skips build when editing a non-dist unit test and dist is already built", () => {
    const plan = planSelectiveRun(["test/approval.test.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.relatedTargets).toEqual(["test/approval.test.ts"]);
    expect(plan.runBuild).toBe(false);
    expect(plan.runTypecheck).toBe(true);
    expect(plan.runLint).toBe(true);
  });

  it("builds dist before typecheck when dist/cli.js is missing", () => {
    const plan = planSelectiveRun(["test/approval.test.ts"], {
      fileExists: alwaysExists,
      distReady: false,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.runBuild).toBe(true);
  });

  it("falls back to full suite when test/contracts/ fixture vectors change", () => {
    const plan = planSelectiveRun(["test/contracts/response-diagnostics-vectors.json"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("full");
    expect(plan.reasons).toEqual(["shared file: test/contracts/response-diagnostics-vectors.json"]);
    expect(plan.runBuild).toBe(true);
    expect(plan.runTypecheck).toBe(true);
    expect(plan.runLint).toBe(true);
  });

  it.each(FULL_SUITE_EXACT)("falls back to full suite when shared exact file %s changes", (file) => {
    const plan = planSelectiveRun([file], { fileExists: alwaysExists, distReady: true });
    expect(plan.mode).toBe("full");
    expect(plan.reasons).toContain(`shared file: ${file}`);
    expect(plan.runBuild).toBe(true);
    expect(plan.runTypecheck).toBe(true);
    expect(plan.runLint).toBe(true);
  });

  it.each(FULL_SUITE_PREFIXES)("falls back to full suite when file under %s changes", (prefix) => {
    const sample = `${prefix}example.ts`;
    const plan = planSelectiveRun([sample], { fileExists: alwaysExists, distReady: true });
    expect(plan.mode).toBe("full");
    expect(plan.reasons).toContain(`shared file: ${sample}`);
  });

  it("falls back to full suite when a diff mixes a leaf file with a shared file", () => {
    const plan = planSelectiveRun(["src/domains/approval/index.ts", "src/core/transport.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("full");
    expect(plan.reasons).toEqual(["shared file: src/core/transport.ts"]);
  });

  it("fails closed to full suite for unmapped files and deleted source files", () => {
    const unknownRoot = planSelectiveRun(["vitest.config.ts"], { fileExists: alwaysExists, distReady: true });
    expect(unknownRoot.mode).toBe("full");
    expect(unknownRoot.reasons).toEqual(["unmapped file: vitest.config.ts"]);

    const deletedSrc = planSelectiveRun(["src/domains/approval/index.ts"], {
      fileExists: () => false,
      distReady: true,
    });
    expect(deletedSrc.mode).toBe("full");
    expect(deletedSrc.reasons).toEqual(["deleted source file: src/domains/approval/index.ts"]);
  });
});

describe("repository mapping invariants", () => {
  it("maps every NON_IMPORT_DEPENDENCIES entry and DIST_DEPENDENT_TESTS entry to existing files", () => {
    for (const [sourceFile, tests] of Object.entries(NON_IMPORT_DEPENDENCIES)) {
      expect(existsSync(join(repoRoot, sourceFile)), `${sourceFile} must exist`).toBe(true);
      for (const testFile of tests) {
        expect(existsSync(join(repoRoot, testFile)), `${testFile} mapped from ${sourceFile} must exist`).toBe(true);
      }
    }
    for (const testFile of DIST_DEPENDENT_TESTS) {
      expect(existsSync(join(repoRoot, testFile)), `${testFile} must exist`).toBe(true);
    }
  });
});

describe("detectChangedFiles", () => {
  it("detects committed, unstaged, and untracked changes against base ref and falls back when base is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "awx-axi-selective-"));
    try {
      git(dir, "init", "-b", "main");
      mkdirSync(join(dir, "docs"), { recursive: true });
      writeFileSync(join(dir, "docs/design.md"), "v1\n");
      git(dir, "add", ".");
      git(dir, "commit", "-m", "init");

      git(dir, "checkout", "-b", "feature");
      writeFileSync(join(dir, "docs/design.md"), "v2\n");
      git(dir, "add", "docs/design.md");
      git(dir, "commit", "-m", "doc edit");

      mkdirSync(join(dir, "src/domains/approval"), { recursive: true });
      writeFileSync(join(dir, "src/domains/approval/index.ts"), "export {};\n");

      const detected = detectChangedFiles("main", dir);
      expect(detected).toEqual({
        ok: true,
        files: ["docs/design.md", "src/domains/approval/index.ts"],
      });

      const missing = detectChangedFiles("origin/does-not-exist", dir);
      expect(missing).toEqual({
        ok: false,
        reason: "base ref origin/does-not-exist unavailable",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("disables rename detection so moving a file from scripts/ to docs/ triggers full-suite fallback", () => {
    const dir = mkdtempSync(join(tmpdir(), "awx-axi-selective-rename-"));
    try {
      git(dir, "init", "-b", "main");
      mkdirSync(join(dir, "scripts"), { recursive: true });
      mkdirSync(join(dir, "docs"), { recursive: true });
      writeFileSync(join(dir, "scripts/check-output.mjs"), "export const ok = true;\n");
      git(dir, "add", ".");
      git(dir, "commit", "-m", "init");

      git(dir, "checkout", "-b", "move-script");
      git(dir, "mv", "scripts/check-output.mjs", "docs/check-output.md");
      git(dir, "commit", "-m", "move script into docs");

      const detected = detectChangedFiles("main", dir);
      expect(detected).toEqual({
        ok: true,
        files: ["docs/check-output.md", "scripts/check-output.mjs"],
      });

      const plan = planSelectiveRun(detected.ok ? detected.files : [], {
        fileExists: (path) => existsSync(join(dir, path)),
        distReady: true,
      });
      expect(plan.mode).toBe("full");
      expect(plan.reasons).toEqual(["shared file: scripts/check-output.mjs"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
