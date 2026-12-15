import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const VITEST_BIN = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const NODE_RUNNER = join(ROOT, "scripts", "run-node-tests.mjs");
const roots: string[] = [];
const SPAWN_TIMEOUT = 60_000;

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "strict-tests-"));
  roots.push(root);
  symlinkSync(join(ROOT, "node_modules"), join(root, "node_modules"));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), body);
  }
  return root;
}

function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("VITEST") || key === "NODE_OPTIONS") delete env[key];
  return env;
}

function runVitest(files: Record<string, string>, extra: string[] = [], env: NodeJS.ProcessEnv = {}) {
  const root = fixture(files);
  const run = spawnSync(
    process.execPath,
    [VITEST_BIN, "run", "--root", root, "--config", join(ROOT, "vitest.config.ts"), ...extra],
    { cwd: root, env: { ...childEnv(), ...env }, encoding: "utf8" },
  );
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

function runNodeTests(files: Record<string, string>, extra: string[] = []) {
  const root = fixture(files);
  const run = spawnSync(process.execPath, [NODE_RUNNER, ...extra], {
    cwd: root,
    env: childEnv(),
    encoding: "utf8",
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

const passing = `import { it } from "vitest";\nit("passes", () => {});\n`;

describe("vitest runs reject skipped, pending, todo and focused tests", { timeout: SPAWN_TIMEOUT }, () => {
  it("passes when every test runs", () => {
    expect(runVitest({ "test/a.test.ts": passing }).status).toBe(0);
  });

  it.each([
    ["it.skip", `import { it } from "vitest";\nit("kept", () => {});\nit.skip("seeded", () => {});\n`, "seeded: skipped"],
    ["it.todo", `import { it } from "vitest";\nit("kept", () => {});\nit.todo("seeded");\n`, "seeded: todo"],
    ["describe.skip", `import { describe, it } from "vitest";\nit("kept", () => {});\ndescribe.skip("seeded", () => { it("inner", () => {}); });\n`, "seeded > inner: skipped"],
    ["skipIf", `import { it } from "vitest";\nit("kept", () => {});\nit.skipIf(true)("seeded", () => {});\n`, "seeded: skipped"],
    ["runIf", `import { it } from "vitest";\nit("kept", () => {});\nit.runIf(false)("seeded", () => {});\n`, "seeded: skipped"],
  ])("fails %s anywhere under test/ or src/", (_name, source, message) => {
    for (const file of ["test/a.test.ts", "src/colocated.test.ts"]) {
      const { status, output } = runVitest({ [file]: source });
      expect(status).toBe(1);
      expect(output).toContain(message);
      expect(output).toContain(file);
    }
  });

  it("fails .only even when CI is set", () => {
    const only = `import { it } from "vitest";\nit.only("seeded", () => {});\nit("other", () => {});\n`;
    for (const CI of ["", "true"]) {
      const { status, output } = runVitest({ "src/colocated.test.ts": only }, [], { CI });
      expect(status).toBe(1);
      expect(output).toContain("Unexpected .only modifier");
    }
  });

  it("keeps a name-filtered local run green", () => {
    const two = `import { it } from "vitest";\nit("wanted", () => {});\nit("unwanted", () => {});\n`;
    const { status, output } = runVitest({ "test/a.test.ts": two }, ["-t", "wanted"]);
    expect(status).toBe(0);
    expect(output).not.toContain("must not be skipped");
  });
});

describe("node test runs reject skipped, todo and focused tests", { timeout: SPAWN_TIMEOUT }, () => {
  const head = `import { test } from "node:test";\ntest("kept", () => {});\n`;

  it("passes when every test runs", () => {
    expect(runNodeTests({ "test/a.node-test.mjs": head }).status).toBe(0);
  });

  it("discovers node tests under src/, test/ and scripts/ by concrete path", () => {
    const seeded = head + `test.skip("seeded", () => {});\n`;
    for (const file of ["src/deep/a.node-test.mjs", "test/a.node-test.mjs", "scripts/a.node-test.mjs"]) {
      const { status, output } = runNodeTests({ [file]: seeded });
      expect(status).toBe(1);
      expect(output).toContain("seeded: skipped");
    }
  });

  it.each([
    ["skip option", `test("seeded", { skip: true }, () => {});\n`, "seeded: skipped"],
    ["test.skip", `test.skip("seeded", () => {});\n`, "seeded: skipped"],
    ["todo option", `test("seeded", { todo: true }, () => {});\n`, "seeded: todo"],
    ["test.todo", `test.todo("seeded");\n`, "seeded: todo"],
    ["only option", `test("seeded", { only: true }, () => {});\n`, "focused test (only) is not allowed"],
    ["test.only", `test.only("seeded", () => {});\n`, "focused test (only) is not allowed"],
  ])("fails %s", (_name, seeded, message) => {
    const { status, output } = runNodeTests({ "test/a.node-test.mjs": head + seeded });
    expect(status).toBe(1);
    expect(output).toContain(message);
  });

  it("keeps a name-filtered local run green", () => {
    const { status } = runNodeTests({ "test/a.node-test.mjs": head + `test("other", () => {});\n` }, [
      "--test-name-pattern=kept",
    ]);
    expect(status).toBe(0);
  });
});

describe("full validation wiring", () => {
  const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;

  it("runs node tests through a runner that passes concrete paths, not a glob", () => {
    expect(scripts["test"]).toContain("node scripts/run-node-tests.mjs");
    expect(scripts["test"]).not.toMatch(/[*{}?]/);
  });

  it("runs the full suite from test:selective with no name filter or path restriction", () => {
    expect(scripts["test:selective"]).toContain("npm test");
    expect(scripts["test"]).toMatch(/^vitest run && /);
  });
});
