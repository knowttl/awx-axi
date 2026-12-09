import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { register } from "node:module";
import type * as Cli from "../src/cli.js";
import type * as Render from "./command-reference-render.js";

const hooks = `export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (specifier.endsWith(".js")) return next(specifier.slice(0, -3) + ".ts", context);
    throw error;
  }
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`, import.meta.url);
const { DOMAINS, main } = (await import(new URL("../src/cli.ts", import.meta.url).href)) as typeof Cli;
const { renderReference } = (await import(new URL("./command-reference-render.ts", import.meta.url).href)) as typeof Render;
const reference = await renderReference(DOMAINS, main);

const path = "docs/commands.md";
if (process.argv.includes("--check")) {
  if (readFileSync(path, "utf8") !== reference) throw new Error(`${path} is stale; run npm run docs:commands`);
} else {
  writeFileSync(path, reference);
}
