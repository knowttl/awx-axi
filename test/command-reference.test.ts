import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DOMAINS, main } from "../src/cli.js";
import { renderReference } from "../scripts/command-reference-render.js";

describe("command reference", () => {
  it("docs/commands.md matches the registry rendered in process on any supported Node", async () => {
    const rendered = await renderReference(DOMAINS, main);
    expect(readFileSync("docs/commands.md", "utf8")).toBe(rendered);
  });
});
