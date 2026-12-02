import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  DOMAIN_TESTS,
  EXACT_FILE_TESTS,
  FULL_SUITE_EXACT,
  FULL_SUITE_PREFIXES,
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
      tests: [],
      reasons: ["no changed files"],
      runBuild: false,
      runOutputCheck: false,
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
    expect(plan.tests).toEqual([]);
    expect(plan.runBuild).toBe(false);
    expect(plan.runOutputCheck).toBe(false);
    expect(plan.runTypecheck).toBe(false);
    expect(plan.runLint).toBe(false);
  });

  it("still runs agent-guide test when docs/agent-guide.md changes", () => {
    const plan = planSelectiveRun(["docs/agent-guide.md"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/agent-guide.test.ts"]);
    expect(plan.runTypecheck).toBe(false);
    expect(plan.runLint).toBe(false);
  });

  it("still runs skill test when generated skill markdown changes", () => {
    const plan = planSelectiveRun(["skills/awx-axi/SKILL.md", ".agents/skills/axi/SKILL.md"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/skill.test.ts"]);
    expect(plan.runTypecheck).toBe(false);
    expect(plan.runLint).toBe(false);
  });

  it("selects only related tests for a leaf domain file", () => {
    const plan = planSelectiveRun(["src/domains/approval/index.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/approval.test.ts", "test/pagination-budget.test.ts"]);
    expect(plan.runBuild).toBe(false);
    expect(plan.runOutputCheck).toBe(true);
    expect(plan.runTypecheck).toBe(true);
    expect(plan.runLint).toBe(true);
  });

  it("builds dist before typecheck when dist/cli.js is missing", () => {
    const plan = planSelectiveRun(["src/domains/approval/index.ts"], {
      fileExists: alwaysExists,
      distReady: false,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.runBuild).toBe(true);
    expect(plan.runOutputCheck).toBe(false);
  });

  it("builds dist when src/commands/setup.ts changes because package and setup tests execute dist", () => {
    const plan = planSelectiveRun(["src/commands/setup.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/package.test.ts", "test/setup.test.ts"]);
    expect(plan.runBuild).toBe(true);
    expect(plan.runOutputCheck).toBe(false);
  });

  it("runs state concurrency tests when src/commands/auth.ts changes", () => {
    const plan = planSelectiveRun(["src/commands/auth.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/auth.test.ts", "test/state-concurrency.test.ts"]);
  });

  it("selects a directly edited unit test file and runs typecheck and lint", () => {
    const plan = planSelectiveRun(["test/approval.test.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/approval.test.ts"]);
    expect(plan.runBuild).toBe(false);
    expect(plan.runOutputCheck).toBe(false);
    expect(plan.runTypecheck).toBe(true);
    expect(plan.runLint).toBe(true);
  });

  it("runs contract tests when test/contracts vectors change", () => {
    const plan = planSelectiveRun(["test/contracts/response-diagnostics-vectors.json"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(plan.mode).toBe("selective");
    expect(plan.tests).toEqual(["test/response-diagnostics-contract.test.ts"]);
    expect(plan.runTypecheck).toBe(false);
    expect(plan.runLint).toBe(false);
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

  it("fails closed to full suite for unmapped files and unmapped domains", () => {
    const unknownRoot = planSelectiveRun(["vitest.config.ts"], { fileExists: alwaysExists, distReady: true });
    expect(unknownRoot.mode).toBe("full");
    expect(unknownRoot.reasons).toEqual(["unmapped file: vitest.config.ts"]);

    const unknownDomain = planSelectiveRun(["src/domains/new-domain/index.ts"], {
      fileExists: alwaysExists,
      distReady: true,
    });
    expect(unknownDomain.mode).toBe("full");
    expect(unknownDomain.reasons).toEqual(["unmapped domain: src/domains/new-domain/index.ts"]);
  });
});

describe("repository mapping invariants", () => {
  it("maps every domain directory under src/domains/ to existing test files", () => {
    const diskDomains = readdirSync(join(repoRoot, "src/domains"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(Object.keys(DOMAIN_TESTS).sort()).toEqual(diskDomains);

    for (const [domain, tests] of Object.entries(DOMAIN_TESTS)) {
      expect(tests.length, `domain ${domain} must map to at least one test`).toBeGreaterThan(0);
      for (const testFile of tests) {
        expect(existsSync(join(repoRoot, testFile)), `${testFile} mapped from ${domain} must exist`).toBe(true);
      }
    }
  });

  it("maps every EXACT_FILE_TESTS entry to existing source and test files", () => {
    for (const [sourceFile, tests] of Object.entries(EXACT_FILE_TESTS)) {
      expect(existsSync(join(repoRoot, sourceFile)), `${sourceFile} must exist`).toBe(true);
      for (const testFile of tests) {
        expect(existsSync(join(repoRoot, testFile)), `${testFile} mapped from ${sourceFile} must exist`).toBe(true);
      }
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
});
