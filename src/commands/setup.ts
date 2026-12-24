/**
 * `setup hooks` (design.md §13).
 *
 * Install session-start hooks for Claude Code, Codex, and OpenCode.
 */
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { AwxAxiError, validationError } from "../core/errors.js";
import { installHooksWithoutCodexConfig, userHookTargets } from "../core/hook-install.js";
import { parseFlags } from "../core/flags.js";
import type { Renderable } from "../core/registry.js";

export const SETUP_HELP = `setup: configure shell and agent integrations
usage: awx-axi setup hooks

  hooks    install session-start hooks for Claude Code, Codex, and OpenCode

examples:
  awx-axi setup hooks
`;

const SUBCOMMANDS = ["hooks"];

export interface SetupOptions {
  readonly homeDir?: string | undefined;
  readonly execPath?: string;
  /** The SDK installer, replaceable so a test can make it fail. */
  readonly install?: Parameters<typeof installHooksWithoutCodexConfig>[2];
}

export async function setupCommand(
  args: string[],
  options: SetupOptions = {},
): Promise<Renderable> {
  const name = args[0];
  if (name === undefined || !SUBCOMMANDS.includes(name)) {
    throw validationError(
      name === undefined
        ? "`awx-axi setup` needs a subcommand"
        : `unknown subcommand \`setup ${name}\``,
      [`valid subcommands for \`awx-axi setup\`: ${SUBCOMMANDS.join(", ")}`],
    );
  }

  parseFlags(`setup ${name}`, args.slice(1), [], {
    names: [],
    required: 0,
  });

  const home = options.homeDir ?? homedir();
  const execPath = resolve(options.execPath ?? process.argv[1]!);
  const targets = [
    { agent: "Claude Code", paths: [join(home, ".claude/settings.json")] },
    { agent: "Codex", paths: [join(home, ".codex/hooks.json")] },
    { agent: "OpenCode", paths: [join(home, ".config/opencode/plugins/axi-awx-axi.js")] },
  ];
  const errors = installHooksWithoutCodexConfig(userHookTargets(home), {
    execPath,
    marker: "awx-axi",
    binaryNames: ["awx-axi"],
    shouldInstall: () => true,
  }, options.install, true);
  // Each agent installs independently; a write stopped early leaves later files unwritten.
  const unwritten = (path: string) => errors.some((message) => message.endsWith("Nothing was written"))
    || (errors.find((message) => message.startsWith("Not written: "))?.split(/, |: /).includes(path) ?? false);

  const integrations = targets.map(({ agent, paths }) => {
    const failures = paths.flatMap((path) => {
      const error = errors.find((message) => message.startsWith(`${path}:`));
      // SDK JSON parse errors can include settings content. Report the affected
      // path and a safe correction, never the dependency's arbitrary message.
      if (error !== undefined) return [{ path, problem: error.endsWith("refusing to overwrite unmanaged OpenCode plugin")
        ? "unmanaged OpenCode plugin; move it aside before retrying"
        : error.endsWith("changed while setup was running") ? "changed while setup was running; run setup again"
        : "could not update configuration; check syntax and write permissions" }];
      if (unwritten(path)) return [{ path, problem: "not written because another integration failed; repair it and retry" }];
      try {
        const content = readFileSync(path, "utf8");
        const verified = path.endsWith(".json") ? verifyHookSettings(content, execPath)
          : content.startsWith("// axi-sdk-js managed opencode plugin: awx-axi\n")
            && verifyCommand(JSON.parse(/^const command = (.+);$/m.exec(content)?.[1] ?? "null") as unknown, execPath);
        if (verified) return [];
      } catch {
        // A missing or unreadable entry is an installation failure too.
      }
      return [{ path, problem: "installed entry could not be verified; repair configuration and retry" }];
    });
    return { agent, status: failures.length ? "failed" : "installed", paths, failures };
  });

  const failed = integrations.some((integration) => integration.status === "failed");
  // Entries left by an earlier run can verify even when this run failed, so a reported failure is never dropped.
  if (failed || errors.length > 0) {
    const partial = integrations.some((integration) => integration.status === "installed");
    throw new AwxAxiError(
      !failed ? "session-start hook installation failed, and earlier entries remain installed"
        : partial ? "session-start hooks partially installed" : "session-start hook installation failed",
      "HOOK_INSTALL_FAILED",
      [...errors.filter((message) => message.startsWith("axi-sdk-js ")), "Repair the affected paths, then run `awx-axi setup hooks` again"],
      { setup: { hooks: partial && failed ? "partial failure" : "failed", integrations } },
    );
  }

  return {
    setup: {
      hooks: "installed session-start hooks for Claude Code, Codex, and OpenCode",
    },
  };
}

function verifyHookSettings(content: string, execPath: string): boolean {
  const settings = JSON.parse(content) as { hooks?: { SessionStart?: { hooks?: { type?: string; command?: string; timeout?: number }[] }[] } };
  return settings.hooks?.SessionStart?.some((group) => group.hooks?.some((hook) =>
    hook.type === "command" && hook.timeout === 10 && verifyCommand(hook.command, execPath))) ?? false;
}

function verifyCommand(command: unknown, execPath: string): boolean {
  if (command === execPath) return true;
  if (command !== "awx-axi") return false;
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    try { return realpathSync(join(directory, command)) === realpathSync(execPath); } catch { /* Try the next PATH entry. */ }
  }
  return false;
}
