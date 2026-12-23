import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DOMAINS } from "../src/cli.js";
import { defineDomain, subcommandEffect, write } from "../src/core/registry.js";
import { renderEffects } from "../scripts/command-reference-render.js";
import { runCli } from "./support/run.js";

type Entry = { command: string; effect: string; method?: string };
const published = (): Entry[] => (JSON.parse(readFileSync("command-effects.json", "utf8")) as { commands: Entry[] }).commands;

describe("command effects", () => {
  it("command-effects.json matches the registry", () => {
    expect(readFileSync("command-effects.json", "utf8")).toBe(renderEffects(DOMAINS));
  });

  it("labels every previewed or confirmed command and every raw api write as a write", () => {
    const effects = new Map(published().map((entry) => [entry.command, entry]));
    for (const domain of DOMAINS) {
      for (const command of domain.subcommands) {
        if (command.flags.some((flag) => flag.name === "confirm" || flag.name === "dry-run")) {
          expect(effects.get(`${domain.name} ${command.name}`)?.effect, `${domain.name} ${command.name}`).toBe("write");
        }
      }
    }
    expect(["get", "post", "put", "patch", "delete"].map((verb) => effects.get(`api ${verb}`))).toEqual([
      { command: "api get", effect: "read", method: "GET" },
      { command: "api post", effect: "write", method: "POST" },
      { command: "api put", effect: "write", method: "PUT" },
      { command: "api patch", effect: "write", method: "PATCH" },
      { command: "api delete", effect: "write", method: "DELETE" },
    ]);
    expect(published().every((entry) => ["read", "write", "local"].includes(entry.effect))).toBe(true);
  });

  it("refuses a write from a read-labelled command before anything is sent", async () => {
    const spec = {
      name: "show",
      help: "gizmo show",
      flags: [],
      positionals: { names: [], required: 0 },
      schema: { label: "gizmo", defaultFields: [], fieldAllowlist: [] },
      suggestions: [],
      *plan() {
        yield* write("gizmos/1/touch/");
        return { gizmo: {} };
      },
    };
    expect(subcommandEffect(spec)).toBe("read");
    const run = await runCli(["gizmo", "show"], { domain: defineDomain({ name: "gizmo", help: "", subcommands: [spec] }), script: [{ status: 200, body: {} }] });
    expect(run.exitCode).not.toBe(0);
    expect(run.stdout).toContain("`gizmo show` is labelled read but declared a POST");
    expect(run.transport.requests).toEqual([]);
  });
});
