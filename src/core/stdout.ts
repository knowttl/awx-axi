import { validationError } from "./errors.js";
import { redactFrom } from "./redact.js";
import type { TextResponse } from "./transport.js";

const ANSI_ESCAPE = new RegExp(String.raw`\u001b\[[0-?]*[ -/]*[@-~]`, "g");

export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE, "");
}

/**
 * AWX has no tail parameter and its `txt` renderer ignores line ranges, so a
 * tail is cut here from a ranged `json` read. Colour codes are removed unless
 * the caller asked to keep them. The whole text is redacted before the cut, so
 * a secret that starts above the kept lines is still hidden.
 */
export function presentStdout(
  text: TextResponse,
  options: { readonly tail?: number | undefined; readonly keepAnsi?: boolean | undefined },
): TextResponse {
  const content = options.keepAnsi === true ? text.content : stripAnsi(text.content);
  if (options.tail === undefined) return { ...text, content };

  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length <= options.tail) return { ...text, content };
  const from = lines.slice(0, lines.length - options.tail).reduce((length, line) => length + line.length + 1, 0);
  const kept = redactFrom(content, from);
  return {
    ...text,
    content: kept.endsWith("\n") || kept === "" ? kept : `${kept}\n`,
    rangeStart: text.rangeEnd - options.tail,
  };
}

export function parseTail(raw: string, command: string): number {
  if (!/^[1-9]\d*$/.test(raw)) {
    throw validationError(`malformed --tail "${raw}" for \`${command}\``, [
      `Run \`awx-axi ${command} <id> --tail 200\` to read the last 200 lines`,
    ]);
  }
  return Number(raw);
}
