import process from "node:process";
import { Readable } from "node:stream";
import { spec as Spec } from "node:test/reporters";

const NAME_FILTER_FLAGS = ["--test-name-pattern", "--test-skip-pattern"];
const ONLY_WARNING = /^'only' and 'runOnly' require the --test-only/;

export function strictViolations(event, { nameFiltered = false } = {}) {
  if (event.type === "test:diagnostic" && ONLY_WARNING.test(event.data.message)) {
    return [`${event.data.file ?? "node test"}: focused test (only) is not allowed`];
  }
  if (event.type !== "test:pass" && event.type !== "test:fail") return [];
  const { name, file, skip, todo } = event.data;
  const label = `${file ?? "node test"} > ${name}`;
  const found = [];
  if (!nameFiltered && skip) found.push(`${label}: skipped`);
  if (!nameFiltered && todo) found.push(`${label}: todo`);
  return found;
}

function isNameFiltered(argv) {
  return argv.some((arg) => NAME_FILTER_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
}

export default async function* strictReporter(source) {
  const nameFiltered = isNameFiltered(process.execArgv);
  const violations = [];
  async function* observed() {
    for await (const event of source) {
      violations.push(...strictViolations(event, { nameFiltered }));
      yield event;
    }
  }
  yield* Readable.from(observed()).pipe(new Spec());
  if (violations.length > 0) {
    process.exitCode = 1;
    yield `\nnode tests must not be skipped, todo or focused:\n${violations.map((line) => `  ${line}\n`).join("")}`;
  }
}
