import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const FULL_SUITE_EXACT: readonly string[] = [
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "tsconfig.test.json",
  "eslint.config.ts",
  "axi-credential.schema.json",
  "LICENSE",
  "src/cli.ts",
  "src/response-diagnostics.ts",
];

export const FULL_SUITE_PREFIXES: readonly string[] = [
  "src/bin/",
  "src/core/",
  "test/support/",
  "test/fixtures/",
  "scripts/",
];

export const DOCS_ONLY_EXACT: readonly string[] = [
  "README.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "AGENTS.md",
  "CLAUDE.md",
  ".gitignore",
  ".no-mistakes.yaml",
  ".release-please-manifest.json",
  "release-please-config.json",
];

export const DOCS_ONLY_PREFIXES: readonly string[] = [
  "docs/",
  ".github/",
];

export const EXACT_FILE_TESTS: Readonly<Record<string, readonly string[]>> = {
  "docs/agent-guide.md": ["test/agent-guide.test.ts"],
  "src/skill.ts": ["test/skill.test.ts"],
  "skills/awx-axi/SKILL.md": ["test/skill.test.ts"],
  ".agents/skills/axi/SKILL.md": ["test/skill.test.ts"],
  "src/commands/auth.ts": ["test/auth.test.ts", "test/state-concurrency.test.ts"],
  "src/commands/home.ts": ["test/home.test.ts"],
  "src/commands/setup.ts": ["test/setup.test.ts", "test/package.test.ts"],
};

export const DOMAIN_TESTS: Readonly<Record<string, readonly string[]>> = {
  "activity-stream": [
    "test/activity-stream.test.ts",
    "test/pagination-directory.test.ts",
    "test/agent-guide.test.ts",
  ],
  "ad-hoc": [
    "test/ad-hoc.test.ts",
    "test/automation-pagination.test.ts",
    "test/pagination-consumers.test.ts",
  ],
  api: [
    "test/api.test.ts",
    "test/redaction-choke.test.ts",
  ],
  approval: [
    "test/approval.test.ts",
    "test/pagination-budget.test.ts",
  ],
  credential: [
    "test/credential.test.ts",
    "test/pagination-directory.test.ts",
    "test/redaction-choke.test.ts",
  ],
  "execution-environment": [
    "test/execution-environment.test.ts",
    "test/automation-pagination.test.ts",
    "test/pagination-consumers.test.ts",
    "test/write-management.test.ts",
  ],
  group: [
    "test/group.test.ts",
    "test/pagination-consumers.test.ts",
    "test/pagination-directory.test.ts",
    "test/agent-guide.test.ts",
  ],
  host: [
    "test/host.test.ts",
    "test/host-inspect.test.ts",
    "test/pagination-consumers.test.ts",
    "test/pagination-directory.test.ts",
    "test/agent-guide.test.ts",
  ],
  inventory: [
    "test/inventory.test.ts",
    "test/pagination-directory.test.ts",
    "test/write-management.test.ts",
    "test/agent-guide.test.ts",
  ],
  "inventory-source": [
    "test/inventory-source.test.ts",
    "test/automation-pagination.test.ts",
    "test/pagination-consumers.test.ts",
  ],
  job: [
    "test/job.test.ts",
    "test/job-stdout.test.ts",
    "test/pagination-budget.test.ts",
    "test/agent-guide.test.ts",
  ],
  notification: [
    "test/notification.test.ts",
    "test/pagination-directory.test.ts",
  ],
  "notification-template": [
    "test/notification-template.test.ts",
    "test/pagination-directory.test.ts",
    "test/write-management.test.ts",
  ],
  organization: [
    "test/organization.test.ts",
    "test/pagination-directory.test.ts",
    "test/write-management.test.ts",
  ],
  project: [
    "test/project.test.ts",
    "test/automation-pagination.test.ts",
    "test/write-management.test.ts",
  ],
  role: [
    "test/role.test.ts",
    "test/pagination-directory.test.ts",
  ],
  schedule: [
    "test/schedule.test.ts",
    "test/automation-pagination.test.ts",
    "test/pagination-consumers.test.ts",
    "test/write-management.test.ts",
  ],
  "system-job": [
    "test/system-job.test.ts",
    "test/automation-pagination.test.ts",
    "test/pagination-consumers.test.ts",
    "test/write-management.test.ts",
  ],
  "system-job-template": [
    "test/system-job-template.test.ts",
    "test/automation-pagination.test.ts",
    "test/pagination-consumers.test.ts",
    "test/write-management.test.ts",
  ],
  team: [
    "test/team.test.ts",
    "test/pagination-consumers.test.ts",
    "test/pagination-directory.test.ts",
    "test/write-management.test.ts",
    "test/redaction-choke.test.ts",
  ],
  template: [
    "test/template.test.ts",
    "test/automation-pagination.test.ts",
    "test/write-management.test.ts",
    "test/write-safety.test.ts",
  ],
  user: [
    "test/user.test.ts",
    "test/pagination-directory.test.ts",
    "test/write-management.test.ts",
    "test/redaction-choke.test.ts",
  ],
  workflow: [
    "test/workflow.test.ts",
    "test/workflow-template-nodes.test.ts",
    "test/write-management.test.ts",
    "test/agent-guide.test.ts",
  ],
};

export interface SelectivePlan {
  readonly mode: "none" | "docs-only" | "selective" | "full";
  readonly changedFiles: readonly string[];
  readonly tests: readonly string[];
  readonly reasons: readonly string[];
  readonly runBuild: boolean;
  readonly runOutputCheck: boolean;
  readonly runTypecheck: boolean;
  readonly runLint: boolean;
}

export interface PlanOptions {
  readonly fileExists?: (path: string) => boolean;
  readonly distReady?: boolean;
}

function normalizePath(file: string): string {
  return file.replace(/\\/g, "/").replace(/^\.\//, "");
}

function isCodeFile(file: string): boolean {
  return /\.(?:ts|mts|cts|js|mjs|cjs)$/.test(file);
}

function isFullSuiteTrigger(file: string): boolean {
  if (FULL_SUITE_EXACT.includes(file)) return true;
  return FULL_SUITE_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function isDocsOnlyFile(file: string): boolean {
  if (file in EXACT_FILE_TESTS) return false;
  if (DOCS_ONLY_EXACT.includes(file)) return true;
  return DOCS_ONLY_PREFIXES.some((prefix) => file.startsWith(prefix));
}

export function planSelectiveRun(
  rawChangedFiles: readonly string[],
  options: PlanOptions = {},
): SelectivePlan {
  const fileExists = options.fileExists ?? ((path: string) => existsSync(path));
  const distReady = options.distReady ?? fileExists("dist/cli.js");
  const changedFiles = [...new Set(rawChangedFiles.map(normalizePath).filter((f) => f.length > 0))].sort();

  if (changedFiles.length === 0) {
    return {
      mode: "none",
      changedFiles,
      tests: [],
      reasons: ["no changed files"],
      runBuild: false,
      runOutputCheck: false,
      runTypecheck: false,
      runLint: false,
    };
  }

  const fallbackReasons: string[] = [];
  const selectedTests = new Set<string>();
  let hasNonDoc = false;
  let hasCode = false;
  let hasSrc = false;

  for (const file of changedFiles) {
    if (isCodeFile(file)) hasCode = true;
    if (file.startsWith("src/")) hasSrc = true;

    if (isFullSuiteTrigger(file)) {
      hasNonDoc = true;
      fallbackReasons.push(`shared file: ${file}`);
      continue;
    }

    if (isDocsOnlyFile(file)) {
      continue;
    }

    hasNonDoc = true;

    const exact = EXACT_FILE_TESTS[file];
    if (exact !== undefined) {
      for (const testFile of exact) selectedTests.add(testFile);
      continue;
    }

    if (file.startsWith("src/domains/")) {
      const domain = file.slice("src/domains/".length).split("/")[0] ?? "";
      const domainTests = DOMAIN_TESTS[domain];
      if (domainTests !== undefined) {
        for (const testFile of domainTests) selectedTests.add(testFile);
        continue;
      }
      fallbackReasons.push(`unmapped domain: ${file}`);
      continue;
    }

    if (file.startsWith("test/contracts/")) {
      selectedTests.add("test/response-diagnostics-contract.test.ts");
      continue;
    }

    if (file.startsWith("test/live/")) {
      selectedTests.add("test/live-gate.test.ts");
      continue;
    }

    if (/^test\/[^/]+\.test\.ts$/.test(file)) {
      if (fileExists(file)) selectedTests.add(file);
      continue;
    }

    fallbackReasons.push(`unmapped file: ${file}`);
  }

  if (!hasNonDoc) {
    return {
      mode: "docs-only",
      changedFiles,
      tests: [],
      reasons: ["docs-only diff"],
      runBuild: false,
      runOutputCheck: false,
      runTypecheck: false,
      runLint: false,
    };
  }

  if (fallbackReasons.length > 0) {
    return {
      mode: "full",
      changedFiles,
      tests: [],
      reasons: fallbackReasons,
      runBuild: true,
      runOutputCheck: false,
      runTypecheck: true,
      runLint: true,
    };
  }

  const tests = [...selectedTests].filter((testFile) => fileExists(testFile)).sort();
  const needsDistForTests = hasSrc && (tests.includes("test/package.test.ts") || tests.includes("test/setup.test.ts"));
  const runTypecheck = hasCode;
  const runLint = hasCode;
  const runBuild = needsDistForTests || (runTypecheck && !distReady);
  const runOutputCheck = hasSrc && !runBuild;

  return {
    mode: "selective",
    changedFiles,
    tests,
    reasons: [],
    runBuild,
    runOutputCheck,
    runTypecheck,
    runLint,
  };
}

function gitNulList(args: readonly string[], cwd: string): string[] {
  const out = execFileSync("git", args, { cwd, encoding: "utf8" });
  return out.length === 0 ? [] : out.split("\0").filter((entry) => entry.length > 0);
}

export function detectChangedFiles(
  baseRef: string,
  cwd: string = process.cwd(),
): { readonly ok: true; readonly files: readonly string[] } | { readonly ok: false; readonly reason: string } {
  let mergeBase: string;
  try {
    mergeBase = execFileSync("git", ["merge-base", baseRef, "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return { ok: false, reason: `base ref ${baseRef} unavailable` };
  }

  const tracked = gitNulList(["diff", "--name-only", "-z", mergeBase], cwd);
  const untracked = gitNulList(["ls-files", "--others", "--exclude-standard", "-z"], cwd);
  return { ok: true, files: [...new Set([...tracked, ...untracked])].sort() };
}

function runStep(command: string, args: readonly string[], cwd: string): void {
  process.stdout.write(`selective-test: running ${command} ${args.join(" ")}\n`);
  execFileSync(command, args, { cwd, stdio: "inherit" });
}

function parseArgs(argv: readonly string[]): { readonly base: string; readonly dryRun: boolean } {
  let base = process.env.AWX_AXI_SELECTIVE_BASE ?? "origin/main";
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--base" && argv[i + 1] !== undefined) {
      base = argv[i + 1]!;
      i += 1;
    } else if (arg?.startsWith("--base=")) {
      base = arg.slice("--base=".length);
    }
  }
  return { base, dryRun };
}

export function main(argv: readonly string[] = process.argv.slice(2), cwd: string = process.cwd()): void {
  const { base, dryRun } = parseArgs(argv);
  const detected = detectChangedFiles(base, cwd);

  const plan: SelectivePlan = detected.ok
    ? planSelectiveRun(detected.files, {
        fileExists: (path) => existsSync(resolve(cwd, path)),
        distReady: existsSync(resolve(cwd, "dist/cli.js")),
      })
    : {
        mode: "full",
        changedFiles: [],
        tests: [],
        reasons: [detected.reason],
        runBuild: true,
        runOutputCheck: false,
        runTypecheck: true,
        runLint: true,
      };

  if (dryRun) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    return;
  }

  if (plan.mode === "none") {
    process.stdout.write(`selective-test: no changes against ${base}; skipping tests, typecheck, and lint.\n`);
    return;
  }

  if (plan.mode === "docs-only") {
    process.stdout.write(
      `selective-test: docs-only diff (${plan.changedFiles.length} file(s)); skipping tests, typecheck, and lint.\n`,
    );
    return;
  }

  if (plan.mode === "full") {
    process.stdout.write(`selective-test: full-suite fallback (${plan.reasons.join(", ")})\n`);
    if (plan.runBuild) runStep("npm", ["run", "build"], cwd);
    if (plan.runTypecheck) runStep("npm", ["run", "typecheck"], cwd);
    if (plan.runLint) runStep("npm", ["run", "lint"], cwd);
    runStep("npm", ["test"], cwd);
    return;
  }

  process.stdout.write(
    `selective-test: running ${plan.tests.length} test file(s) for ${plan.changedFiles.length} changed file(s): ${plan.tests.join(", ")}\n`,
  );
  if (plan.runBuild) runStep("npm", ["run", "build"], cwd);
  if (plan.runOutputCheck) runStep(process.execPath, ["scripts/check-output.mjs"], cwd);
  if (plan.runTypecheck) runStep("npm", ["run", "typecheck"], cwd);
  if (plan.runLint) runStep("npm", ["run", "lint"], cwd);
  if (plan.tests.length > 0) {
    runStep("npx", ["--no-install", "vitest", "run", ...plan.tests], cwd);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
