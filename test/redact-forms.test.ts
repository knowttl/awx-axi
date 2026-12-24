import { beforeEach, describe, expect, it } from "vitest";

import { clearSecrets, redact, registerSecret } from "../src/core/redact.js";

// Seeded so a failure is reproducible.
function random(seed: number) { return () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; }
const next = random(20261224);
const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;

const ALPHABET = ["a", "Z", "7", "_", "-", "\"", "\\", "/", "\n", "\t", "\u0001", "\u007f", "é", "日", "😀", "+", "=", "%", "!", "'", "(", "*", "~", " ", "?", "&"];
function key(): string {
  return Array.from({ length: 1 + Math.floor(next() * 24) }, () => pick(ALPHABET)).join("");
}

/** Each hex digit of a percent or \u escape in a random letter case. */
const anyCase = (text: string) => text.replace(/%[0-9A-Fa-f]{2}|\\u[0-9A-Fa-f]{4}/g, (escape) => escape.replace(/[a-f]/gi, (digit) => next() < 0.5 ? digit.toLowerCase() : digit.toUpperCase()));

/** The forms of a credential written out one by one, independently of the implementation. */
function referenceForms(secret: string): string[] {
  const json = JSON.stringify(secret).slice(1, -1);
  let ascii = "";
  for (let index = 0; index < json.length; index++) ascii += json.charCodeAt(index) > 0x7f ? `\\u${json.charCodeAt(index).toString(16).padStart(4, "0")}` : json[index];
  const uri = encodeURIComponent(secret);
  let rfc = "";
  for (const character of uri) rfc += "!'()*".includes(character) ? `%${character.charCodeAt(0).toString(16)}` : character;
  return [secret, json, secret.replaceAll("/", "\\/"), json.replaceAll("/", "\\/"), ascii, ascii.replaceAll("/", "\\/"), uri, rfc].map(anyCase);
}

/** The base64 characters that hold only bits of the secret, for a secret after `offset` bytes of other data. */
function referenceCore(secret: string, offset: number, url: boolean): { text: string; start: number; end: number } {
  const bytes = Buffer.from(secret);
  const text = Buffer.concat([Buffer.from("pre".slice(0, offset)), bytes, Buffer.from("tail")]).toString(url ? "base64url" : "base64");
  let start = 0;
  while (6 * start < 8 * offset) start++;
  let end = start;
  while (6 * end + 6 <= 8 * (offset + bytes.length)) end++;
  return { text, start, end };
}

beforeEach(() => clearSecrets());

describe("the tool's own credential in every form", () => {
  it("hides every form of 400 random credentials and leaves the text around it unchanged", () => {
    let checked = 0;
    for (let run = 0; run < 400; run++) {
      const secret = key();
      clearSecrets();
      registerSecret(secret);
      const short = secret.length < 8;
      for (const form of referenceForms(secret)) {
        // A short credential is a whole word, also right after a percent sign or a partial escape.
        const befores = short ? ["", " ", "%", "%2", "%2f", "%2F"].filter((before) => ![...before].some((character) => form.includes(character))) : ["x", " a1", "%2"];
        for (const before of befores) {
          const after = short ? " " : "y1 ";
          expect(redact(`${before}${form}${after}`), JSON.stringify({ secret, form, before })).toBe(`${before}***${after}`);
          checked++;
        }
      }
      if (Buffer.byteLength(secret) < 8) continue;
      for (const url of [false, true]) for (const offset of [0, 1, 2]) {
        const { text, start, end } = referenceCore(secret, offset, url);
        expect(redact(` ${text} `), JSON.stringify({ secret, offset, url })).toBe(` ${text.slice(0, start)}***${text.slice(end)} `);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(4000);
  });

  it("hides overlapping credentials together, so no part of either is left", () => {
    for (let run = 0; run < 100; run++) {
      const first = `${key()}synthetic-first-${run}`;
      const overlap = 1 + Math.floor(next() * 8);
      const second = `${first.slice(-overlap)}${key()}synthetic-second`;
      clearSecrets();
      registerSecret(first);
      registerSecret(second);
      expect(redact(`[ ${first}${second.slice(overlap)} ]`), JSON.stringify({ first, second })).toBe("[ *** ]");
    }
  });

  it("finds a base64 form from eight bytes on, counted in bytes", () => {
    const secret = "éééé";
    registerSecret(secret);
    const { text, start, end } = referenceCore(secret, 1, false);
    expect(redact(text)).toBe(`${text.slice(0, start)}***${text.slice(end)}`);
  });
});
