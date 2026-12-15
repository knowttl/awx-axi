import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPORTER = join(dirname(fileURLToPath(import.meta.url)), "node-test-strict-reporter.mjs");
const ROOTS = ["src", "test", "scripts"];

function nodeTestFiles(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return nodeTestFiles(path);
    return entry.name.endsWith(".node-test.mjs") ? [path] : [];
  });
}

const files = ROOTS.flatMap(nodeTestFiles).sort();
if (files.length === 0) {
  process.stderr.write("No *.node-test.mjs files found under src, test or scripts.\n");
  process.exit(1);
}
const run = spawnSync(process.execPath, ["--test", `--test-reporter=${REPORTER}`, ...process.argv.slice(2), ...files], {
  stdio: "inherit",
});
process.exit(run.status ?? 1);
