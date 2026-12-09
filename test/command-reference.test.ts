import { execFile } from "node:child_process";
import process from "node:process";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
let failure: string | undefined;

beforeAll(async () => {
  try {
    await run(process.execPath, ["--experimental-transform-types", "--disable-warning=ExperimentalWarning", "scripts/command-reference.ts", "--check"], { encoding: "utf8" });
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
});

describe("command reference", () => {
  it("docs/commands.md is fresh against the built CLI registry", () => {
    expect(failure).toBeUndefined();
  });
});
