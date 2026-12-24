import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import { SETUP_HELP, setupCommand } from "../src/commands/setup.js";

describe("setup command (design.md §13)", () => {
  it.each([
    { args: [], message: "`awx-axi setup` needs a subcommand" },
    { args: ["invalid"], message: "unknown subcommand `setup invalid`" },
  ])("rejects invalid subcommands: $args", async ({ args, message }) => {
    await expect(setupCommand(args)).rejects.toMatchObject({ code: "VALIDATION_ERROR", message });
  });

  it("installs the bare dashboard command for session start in a temporary home", async () => {
    const homeDir = mkdtempSync(join(tmpdir(), "awx-axi-setup-test-"));
    const execPath = resolve(import.meta.dirname, "../dist/bin/awx-axi.js");
    try {
      expect(await setupCommand(["hooks"], { homeDir, execPath })).toEqual({
        setup: { hooks: "installed session-start hooks for Claude Code, Codex, and OpenCode" },
      });
      const settings = JSON.parse(readFileSync(join(homeDir, ".claude/settings.json"), "utf8")) as {
        hooks: { SessionStart: { hooks: { command: string }[] }[] };
      };
      expect(settings.hooks.SessionStart[0]?.hooks[0]?.command).toBe(execPath);
    } finally { rmSync(homeDir, { recursive: true, force: true }); }
  });

  it("renders setup hooks output via CLI main using the supplied home", async () => {
    const home = mkdtempSync(join(tmpdir(), "awx-axi-setup-cli-test-"));
    let text = "";
    try {
      await main({ argv: ["setup", "hooks"], stdout: { write: (chunk) => { text += chunk; } }, env: { HOME: home } });
      expect(text).toContain("installed session-start hooks for Claude Code, Codex, and OpenCode");
      const settings = JSON.parse(readFileSync(join(home, ".codex/hooks.json"), "utf8")) as {
        hooks: { SessionStart: { hooks: { command: string }[] }[] };
      };
      expect(settings.hooks.SessionStart[0]?.hooks[0]?.command).toBe(process.argv[1]);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("reports an installer failure even when entries from an earlier run still verify", async () => {
    const homeDir = mkdtempSync(join(tmpdir(), "awx-axi-setup-rerun-"));
    const execPath = resolve(import.meta.dirname, "../dist/bin/awx-axi.js");
    try {
      await setupCommand(["hooks"], { homeDir, execPath });
      await expect(setupCommand(["hooks"], { homeDir, execPath, install: (options) => { options?.onError?.("synthetic SDK failure"); } })).rejects.toMatchObject({
        code: "HOOK_INSTALL_FAILED",
        message: "session-start hook installation failed, and earlier entries remain installed",
        suggestions: [expect.stringContaining("synthetic SDK failure"), expect.any(String)],
      });
    } finally { rmSync(homeDir, { recursive: true, force: true }); }
  });

  it("renders help text for setup command", async () => {
    let text = "";
    await main({ argv: ["setup", "--help"], stdout: { write: (chunk) => { text += chunk; } }, env: {} });
    expect(text).toContain(SETUP_HELP);
  });

  it.each(["missing", "existing", "invalid", "read-only", "symlinked"])("leaves a %s Codex config.toml byte for byte unchanged", async (kind) => {
    const home = mkdtempSync(join(tmpdir(), "awx-axi-codex-config-"));
    const configPath = join(home, ".codex/config.toml");
    const content = kind === "invalid" ? "[features\nhooks = = true\n" : 'model = "example"\n[features]\nhooks = false\n';
    const previousExitCode = process.exitCode;
    const run = async () => {
      let text = "";
      process.exitCode = undefined;
      await main({ argv: ["setup", "hooks"], stdout: { write: (chunk) => { text += chunk; } }, env: { HOME: home } });
      expect(process.exitCode ?? 0, text).toBe(0);
      expect(text).toContain("installed session-start hooks for Claude Code, Codex, and OpenCode");
    };
    try {
      mkdirSync(join(home, ".codex"));
      if (kind === "symlinked") {
        writeFileSync(join(home, "shared-config.toml"), content);
        symlinkSync(join(home, "shared-config.toml"), configPath);
      } else if (kind !== "missing") writeFileSync(configPath, content);
      if (kind === "read-only") chmodSync(configPath, 0o444);
      await run();
      const hooks = [".claude/settings.json", ".codex/hooks.json", ".config/opencode/plugins/axi-awx-axi.js"].map((path) => join(home, path));
      const before = hooks.map((path) => [readFileSync(path, "utf8"), statSync(path).mtimeMs]);
      await run();
      expect(hooks.map((path) => [readFileSync(path, "utf8"), statSync(path).mtimeMs])).toEqual(before);
      if (kind === "missing") expect(existsSync(configPath)).toBe(false);
      else expect(readFileSync(configPath).equals(Buffer.from(content))).toBe(true);
      if (kind === "symlinked") expect(lstatSync(configPath).isSymbolicLink()).toBe(true);
      if (kind === "read-only") expect(statSync(configPath).mode & 0o777).toBe(0o444);
    } finally {
      process.exitCode = previousExitCode;
      if (kind === "read-only") chmodSync(configPath, 0o644);
      rmSync(home, { recursive: true, force: true });
    }
  });
});
