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
  "test/contracts/",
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
];

export const NON_IMPORT_DEPENDENCIES: Readonly<Record<string, readonly string[]>> = {
  "docs/agent-guide.md": ["test/agent-guide.test.ts"],
  "skills/awx-axi/SKILL.md": ["test/skill.test.ts"],
  ".agents/skills/axi/SKILL.md": ["test/skill.test.ts"],
  "src/commands/auth.ts": ["test/state-concurrency.test.ts"],
  "src/commands/setup.ts": ["test/setup.test.ts", "test/package.test.ts"],
};

export const DIST_DEPENDENT_TESTS: readonly string[] = [
  "test/package.test.ts",
  "test/setup.test.ts",
];

export interface SelectivePlan {
  readonly mode: "none" | "docs-only" | "selective" | "full";
  readonly changedFiles: readonly string[];
  readonly relatedTargets: readonly string[];
  readonly reasons: readonly string[];
  readonly runBuild: boolean;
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
  if (file in NON_IMPORT_DEPENDENCIES) return false;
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
      relatedTargets: [],
      reasons: ["no changed files"],
      runBuild: false,
      runTypecheck: false,
      runLint: false,
    };
  }

  const fallbackReasons: string[] = [];
  const relatedTargets = new Set<string>();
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

    const extraTests = NON_IMPORT_DEPENDENCIES[file];
    if (extraTests !== undefined) {
      for (const testFile of extraTests) {
        if (fileExists(testFile)) relatedTargets.add(testFile);
      }
      if (!file.startsWith("src/")) {
        continue;
      }
    }

    if (file.startsWith("src/")) {
      if (!fileExists(file)) {
        fallbackReasons.push(`deleted source file: ${file}`);
        continue;
      }
      relatedTargets.add(file);
      continue;
    }

    if (file.startsWith("test/live/")) {
      if (fileExists("test/live-gate.test.ts")) relatedTargets.add("test/live-gate.test.ts");
      continue;
    }

    if (/^test\/[^/]+\.test\.ts$/.test(file)) {
      if (fileExists(file)) relatedTargets.add(file);
      continue;
    }

    fallbackReasons.push(`unmapped file: ${file}`);
  }

  if (!hasNonDoc) {
    return {
      mode: "docs-only",
      changedFiles,
      relatedTargets: [],
      reasons: ["docs-only diff"],
      runBuild: false,
      runTypecheck: false,
      runLint: false,
    };
  }

  if (fallbackReasons.length > 0) {
    return {
      mode: "full",
      changedFiles,
      relatedTargets: [],
      reasons: fallbackReasons,
      runBuild: true,
      runTypecheck: true,
      runLint: true,
    };
  }

  const targets = [...relatedTargets].sort();
  const hasDistTest = targets.some((target) => DIST_DEPENDENT_TESTS.includes(target));
  const runTypecheck = hasCode;
  const runLint = hasCode;
  const runBuild = hasSrc || hasDistTest || (runTypecheck && !distReady);

  return {
    mode: "selective",
    changedFiles,
    relatedTargets: targets,
    reasons: [],
    runBuild,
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

  const tracked = gitNulList(["diff", "--name-only", "--no-renames", "-z", mergeBase], cwd);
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
        relatedTargets: [],
        reasons: [detected.reason],
        runBuild: true,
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
    `selective-test: running related tests for ${plan.relatedTargets.length} target(s): ${plan.relatedTargets.join(", ")}\n`,
  );
  if (plan.runBuild) runStep("npm", ["run", "build"], cwd);
  if (plan.runTypecheck) runStep("npm", ["run", "typecheck"], cwd);
  if (plan.runLint) runStep("npm", ["run", "lint"], cwd);
  if (plan.relatedTargets.length > 0) {
    runStep(
      "npx",
      ["--no-install", "vitest", "related", ...plan.relatedTargets, "--run", "--exclude", "test/live/**"],
      cwd,
    );
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
