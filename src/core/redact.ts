/**
 * Redaction of log output (design.md §6.4).
 *
 * AWX applies `UriCleaner.remove_sensitive` to project-update output **only on
 * the download renderer**, not on the ordinary `txt`, `ansi`, or `json` stdout
 * paths awx-axi reads. So awx-axi redacts on the way to stdout itself rather
 * than trusting the controller to have done it.
 */
import { isAlias, isNode, isScalar, parse as parseYaml, parseDocument, visit } from "yaml";

export const REDACTION = "***";

/** Values under these keys are AWX access tokens and stay hidden even when vendor secrets are shown. */
const ACCESS_TOKEN_KEY = /token|authorization$/i;

/**
 * Each stored form: `long` forms match anywhere, others only as a whole word,
 * and an own credential's short form also right after a percent escape. A
 * `quiet` form, of an own credential or the caller's secret, is never announced.
 */
interface Stored { readonly long: boolean; readonly credential: boolean; readonly quiet: boolean }
const secrets = new Map<string, Stored>();
/** The tool's own credentials. */
const known = new Set<string>();
/** Secrets the caller sent, which never cause the notice. */
const caller = new Set<string>();
let ordered: (Stored & { form: Form })[] | undefined;
const trustedFields = new WeakMap<object, ReadonlySet<string>>();
const RAW_OUTPUT = Symbol("raw output");

let showVendorSecrets = false;
let noticeEnabled = false;
let preview = 0;
let vendorHidden = false;

export const SECRETS_NOTICE =
  "Secrets the controller returned are hidden as ***. Set showSecrets: true on the profile or AWX_AXI_SHOW_SECRETS=1 to show them";

/** What counts as a secret. Every question about a name or a value type goes through the rule of this run. */
interface SecretRule {
  /** Whether a name marks its value as a secret. */
  readonly secretName: (key: string) => boolean;
  /** Whether a value prints although its name marks a secret. */
  readonly readable: (field: string, value: unknown) => boolean;
  /** Whether numbers and booleans inside a hidden or sent secret are hidden elsewhere too. */
  readonly remembersFlags: boolean;
  /** Whether sent `extra_vars` text holding a secret is hidden as a whole where it is echoed. */
  readonly remembersSentText: boolean;
}

/** Version 0.2: every matching name hides its value, whatever its type. */
const HOSTED_RULE: SecretRule = {
  secretName: (key) => SENSITIVE_KEY.test(key),
  readable: () => false,
  remembersFlags: true,
  remembersSentText: true,
};

/** Described names, booleans, nulls and counts stay readable. */
const DEFAULT_RULE: SecretRule = {
  secretName: (key) => SENSITIVE_KEY.test(key) && !describedKey(key),
  readable: (field, value) => value === null || typeof value === "boolean" || typeof value === "number" && COUNT_NAME.test(snakeCase(field)),
  remembersFlags: false,
  remembersSentText: false,
};

let rule = DEFAULT_RULE;

/**
 * Whether secrets the controller returns are shown, whether a hidden one is
 * announced, and which rule decides what a secret is. A hosted run that does
 * not show secrets hides at least what version 0.2 hid.
 */
export function configureVendorSecrets(show: boolean, notice: boolean, hosted = false): void {
  showVendorSecrets = show;
  noticeEnabled = notice;
  rule = hosted && !show ? HOSTED_RULE : DEFAULT_RULE;
}

/** Hide vendor secrets regardless of the switch, as every write preview does. */
export function hidingSecrets<T>(render: () => T): T {
  preview += 1;
  try { return render(); } finally { preview -= 1; }
}

function showing(): boolean {
  return showVendorSecrets && preview === 0;
}

const MIN_ENCODED_SECRET = 8;

/** The stable base64 and base64url cores of a value at each of the three byte alignments inside longer text. */
function encodedForms(secret: string): string[] {
  if (Buffer.byteLength(secret) < MIN_ENCODED_SECRET) return [];
  const bytes = Buffer.from(secret);
  return [0, 1, 2].flatMap((offset) => {
    const core = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64")
      .slice(Math.ceil(offset * 8 / 6), Math.floor((offset + bytes.length) * 8 / 6));
    return [core, core.replaceAll("+", "-").replaceAll("/", "_"), encodeURIComponent(core), core.replaceAll("/", "\\/")];
  });
}

/**
 * A form whose percent and `\u` escapes match with their hex digits in any
 * case and every other character exactly. The search looks for the longest
 * part without such digits, so the text itself is never rewritten to match.
 */
interface Form { readonly text: string; readonly anyCase: ReadonlySet<number>; readonly anchor: string; readonly offset: number }
const compiled = new Map<string, Form>();

function compileForm(text: string): Form {
  const known = compiled.get(text);
  if (known) return known;
  const anyCase = new Set<number>();
  for (const { index, 0: escape } of text.matchAll(/%[0-9a-f]{2}|\\u[0-9a-f]{4}/gi)) {
    for (let at = index + (escape.startsWith("%") ? 1 : 2); at < index + escape.length; at++) if (/[a-f]/i.test(text[at] ?? "")) anyCase.add(at);
  }
  let offset = 0;
  let length = 0;
  for (let start = 0, at = 0; at <= text.length; at++) {
    if (at < text.length && !anyCase.has(at)) continue;
    if (at - start > length) { offset = start; length = at - start; }
    start = at + 1;
  }
  const form = { text, anyCase, anchor: text.slice(offset, offset + length), offset };
  compiled.set(text, form);
  return form;
}

function formAt(text: string, at: number, form: Form): boolean {
  if (at < 0 || at + form.text.length > text.length) return false;
  for (let index = 0; index < form.text.length; index++) {
    const found = text[at + index] ?? "";
    const wanted = form.text[index] ?? "";
    if (found !== wanted && !(form.anyCase.has(index) && found.toLowerCase() === wanted.toLowerCase())) return false;
  }
  return true;
}

/** JSON escaping with every non-ASCII character written as `\uXXXX`, as Python's `json.dumps` does by default. */
function asciiJson(secret: string): string {
  return JSON.stringify(secret).slice(1, -1).replace(/[\u0080-\uffff]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Encoded forms are stored only for a real credential, never for other values of an answer. */
function store(secret: string, credential = false, quiet = credential): void {
  if (secret.length === 0) return;
  const json = JSON.stringify(secret).slice(1, -1);
  const plain = [secret, json];
  if (credential) plain.push(secret.replaceAll("/", "\\/"), json.replaceAll("/", "\\/"), asciiJson(secret), asciiJson(secret).replaceAll("/", "\\/"));
  try {
    const encoded = encodeURIComponent(secret);
    // RFC 3986 also escapes the characters encodeURIComponent leaves alone.
    plain.push(encoded, ...credential ? [encoded.replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)] : []);
  } catch { /* A lone surrogate has no URL-encoded form. */ }
  // A base64 form exists only from eight bytes on and is always matched inside longer text.
  const forms: [string, boolean][] = [...plain.map((form): [string, boolean] => [form, secret.length >= 8]), ...credential ? encodedForms(secret).map((form): [string, boolean] => [form, true]) : []];
  for (const [form, wide] of forms) {
    const before = secrets.get(form);
    const entry = { long: before?.long === true || wide, credential: before?.credential === true || credential, quiet: before?.quiet === true || quiet };
    if (before?.long !== entry.long || before.credential !== entry.credential || before.quiet !== entry.quiet) ordered = undefined;
    secrets.set(form, entry);
  }
}

export function registerSecret(secret: string): void {
  if (secret.length === 0) return;
  known.add(secret);
  store(secret, true);
}

/** A secret the caller sent is hidden as main hid it: inside longer text, percent-encoded and JSON-escaped, whatever the switch says. */
export function registerCallerSecret(secret: string): void {
  if (secret.length === 0) return;
  caller.add(secret);
  store(secret, false, true);
}

function rememberedFlag(value: unknown): value is number | boolean {
  return rule.remembersFlags && (typeof value === "number" || typeof value === "boolean");
}

/**
 * Everything inside a hidden value: its string leaves, the numbers and booleans
 * the rule remembers, and the value itself when it is a number. Every way to
 * remember a hidden value walks it here, and `extra_vars` text in it also goes
 * to `text`, which reads the secrets it holds.
 */
function eachLeaf(value: unknown, visit: (leaf: string) => void, text: (extraVars: string) => void = registerExtraVars): void {
  if (typeof value === "number") return visit(String(value));
  const pending: [string, unknown][] = [["", value]];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const [key, entry] = pending.pop()!;
    if (typeof entry === "string" || rememberedFlag(entry)) {
      visit(String(entry));
      if (key === "extra_vars" && typeof entry === "string") text(entry);
    } else if (entry !== null && typeof entry === "object" && !seen.has(entry)) {
      seen.add(entry);
      for (const [name, raw] of Object.entries(entry)) pending.push([Array.isArray(entry) ? key : name, raw]);
    }
  }
}

/** A secret the caller sent. Outside the hosted rule a boolean, null or number is never registered, so counts and flags stay readable. */
export function registerSecretValues(value: unknown): void {
  if (typeof value === "number" && !rememberedFlag(value)) return;
  eachLeaf(value, registerCallerSecret, registerSentText);
}

/** Note a value the controller returned that was hidden, unless it is a placeholder, the own credential or the caller's secret. */
function noteVendor(value: string): void {
  if (preview === 0 && value !== "" && value !== REDACTION && value !== "$encrypted$" && !known.has(value) && !caller.has(value)) vendorHidden = true;
}

/** Register a secret the controller returned, and note it when it was really hidden from printed output. */
function hideVendorValue(value: unknown): void {
  eachLeaf(value, (leaf) => {
    store(leaf);
    noteVendor(leaf);
  });
}

export function clearSecrets(): void {
  secrets.clear();
  known.clear();
  caller.clear();
  ordered = undefined;
  vendorHidden = false;
}

/** True once a secret the controller returned was replaced in printed output. */
export function vendorSecretsHidden(): boolean {
  return noticeEnabled && vendorHidden;
}

function orderedSecrets(): (Stored & { form: Form })[] {
  ordered ??= [...secrets].sort(([a], [b]) => b.length - a.length).map(([text, stored]) => ({ form: compileForm(text), ...stored }));
  return ordered;
}

const WORD = /[\p{L}\p{N}_]/u;

function wordAt(text: string, at: number, before: boolean): boolean {
  const code = before ? text.codePointAt(at - (at >= 2 && /[\udc00-\udfff]/.test(text[at - 1]!) && /[\ud800-\udbff]/.test(text[at - 2]!) ? 2 : 1)) : text.codePointAt(at);
  return code !== undefined && WORD.test(String.fromCodePoint(code));
}

/** Longest proper border of each prefix of a pattern, for the search below. */
function borders(pattern: string): Int32Array {
  const border = new Int32Array(pattern.length + 1);
  for (let index = 1, length = 0; index < pattern.length; index++) {
    while (length > 0 && pattern[index] !== pattern[length]) length = border[length]!;
    if (pattern[index] === pattern[length]) length++;
    border[index + 1] = length;
  }
  return border;
}

/**
 * Every start of `pattern` in `text`, overlapping ones too, in linear time:
 * `indexOf` finds a first match and the borders carry on while a later match
 * may still overlap it.
 */
function exactMatches(text: string, pattern: string, visit: (start: number) => void): void {
  let border: Int32Array | undefined;
  for (let at = text.indexOf(pattern); at !== -1;) {
    visit(at);
    border ??= borders(pattern);
    let state = border[pattern.length]!;
    let index = at + pattern.length;
    while (state > 0 && index < text.length) {
      if (text[index] !== pattern[state]) {
        state = border[state]!;
        continue;
      }
      state += 1;
      index += 1;
      if (state === pattern.length) {
        visit(index - state);
        state = border[state]!;
      }
    }
    at = text.indexOf(pattern, index);
  }
}

/** A part of the text to hide. The tail after `$encrypted$` goes without a marker of its own. */
interface Hit { readonly start: number; end: number; readonly tail?: boolean }

/**
 * Every stored form and every one of `words`, longest first, found in the
 * original text, in text order, and marked in `quiet` when it is never announced. A short form
 * and one of `words` is a whole word, where text already hidden counts as `***`
 * as it did when each form was replaced in turn.
 */
function storedHits(text: string, quiet: Uint8Array, words: readonly string[]): Hit[] {
  const hidden = new Uint8Array(text.length);
  const hits: Hit[] = [];
  const free = (at: number, before: boolean) => hidden[before ? at - 1 : at] === 1 || !wordAt(text, at, before);
  const extra = words.filter(Boolean).map((word) => ({ form: compileForm(word), long: false, credential: false, quiet: true }));
  const forms = extra.length === 0 ? orderedSecrets() : [...orderedSecrets(), ...extra].sort((a, b) => b.form.text.length - a.form.text.length);
  for (const { form, long, credential, quiet: silent } of forms) {
    const length = form.text.length;
    let marked = 0;
    let last: Hit | undefined;
    const visit = (start: number) => {
      const end = start + length;
      if (!long && (!free(end, false) || !free(start, true) && !(credential && /%[0-9a-f]{0,2}$/i.test(text.slice(Math.max(0, start - 3), start))))) return;
      if (last !== undefined && start < last.end) last.end = end;
      else hits.push(last = { start, end });
      hidden.fill(1, Math.max(start, marked), end);
      if (silent) quiet.fill(1, Math.max(start, marked), end);
      marked = Math.max(marked, end);
    };
    if (form.anyCase.size === 0) exactMatches(text, form.text, visit);
    else for (let at = text.indexOf(form.anchor, form.offset); at !== -1; at = text.indexOf(form.anchor, at + 1)) if (formAt(text, at - form.offset, form)) visit(at - form.offset);
  }
  return hits.sort((a, b) => a.start - b.start);
}

/** Private key blocks, in one pass: each BEGIN closes at the nearest END after it. */
function privateKeyHits(text: string): Hit[] {
  const begin = /-----BEGIN [^-]*PRIVATE KEY-----/g;
  const close = /-----END [^-]*PRIVATE KEY-----/g;
  const hits: Hit[] = [];
  for (let match = begin.exec(text); match !== null; match = begin.exec(text)) {
    close.lastIndex = begin.lastIndex;
    // No END after this BEGIN means none after any later BEGIN either.
    if (!close.test(text)) break;
    hits.push({ start: match.index, end: close.lastIndex });
    begin.lastIndex = close.lastIndex;
  }
  return hits;
}

/** JWTs, matched as one run per candidate so a long dot-free run is scanned once. */
function jwtHits(text: string): Hit[] {
  return matchHits(text, /\beyJ[\w-]+(?:\.[\w-]+\.[\w-]+)?/g).filter(({ start, end }) => text.slice(start, end).includes("."));
}

function matchHits(text: string, pattern: RegExp, tail = false): Hit[] {
  return Array.from(text.matchAll(pattern), ({ index, 0: match }) => ({ start: index, end: index + match.length, tail }));
}

/**
 * The secret part of each text pattern. A `vendor` pattern is shown with the
 * switch on and announced when hidden.
 *
 * - `AccountKey=` and `sig=` values.
 * - Credentials embedded in an SCM URL: `https://user:token@github.com/org/repo`.
 *   Both the userinfo and the whole `user:pass` pair go, since a bare username
 *   in a clone URL is often the token itself. The userinfo runs to the last `@`
 *   before the path, because a password may itself contain `@`. The pattern
 *   finds `://` first and then looks back for the scheme, because starting at
 *   the scheme is quadratic on long alphanumeric runs.
 * - Anything trailing AWX's own marker for a value it already replaced.
 */
interface Pattern { readonly hits: (text: string) => Hit[]; readonly vendor?: true }
const patterns = (userinfo: RegExp): readonly Pattern[] => [
  { hits: privateKeyHits },
  { hits: jwtHits },
  { hits: (text) => matchHits(text, /(?<=\bAccountKey=)[^;\s]+/gi), vendor: true },
  { hits: (text) => matchHits(text, /(?<=[?&]sig=)[^&\s]+/gi), vendor: true },
  { hits: (text) => matchHits(text, userinfo), vendor: true },
  { hits: (text) => matchHits(text, /(?<=\$encrypted\$)[^\s"'&]+/g, true) },
];
const PATTERNS = patterns(/(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s/]+(?=@)/gi);
/** The patterns of version 0.2, whose userinfo ran to the first `@` only, which leaves the `$encrypted$` pattern more text. */
const FIRST_PATTERNS = patterns(/(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+(?=@)/gi);

/** The text with every part, given in text order, blanked at the same length, or only the characters in them that end a pattern. */
function blanked(text: string, hits: readonly Hit[], ends = false): string {
  let result = "";
  let done = 0;
  for (const { start, end } of hits) {
    if (end <= done) continue;
    const from = Math.max(start, done);
    result += text.slice(done, from) + (ends ? text.slice(from, end).replace(/[\s/;&"']/g, "*") : "*".repeat(end - from));
    done = end;
  }
  return result + text.slice(done);
}

/**
 * Every part of the text to hide, in the coordinates of the original. The
 * patterns run in turn over the original, so a stored secret such as `https`
 * or `-5-` never takes away text a pattern needs. They also run over the text
 * with the stored secrets blanked, as earlier versions replaced those first,
 * and with only the separators in them blanked, since a stored secret that
 * holds a space would otherwise end a pattern early.
 */
function hiddenParts(text: string, from: number, words: readonly string[]): Hit[] {
  const quiet = new Uint8Array(text.length);
  const stored = storedHits(text, quiet, words);
  const hits = [...stored];
  const replaced = blanked(text, stored);
  const runs = [...new Set([text, replaced, blanked(text, stored, true)])].map((start) => ({ start, rules: PATTERNS }));
  if (replaced.includes("$encrypted$")) runs.push({ start: replaced, rules: FIRST_PATTERNS });
  for (const { start: first, rules } of runs) {
    let seen = first;
    for (const { hits: find, vendor } of rules) {
      if (vendor && showing()) continue;
      const found = find(seen);
      for (const hit of found) {
        const { start, end } = hit;
        if (!vendor) quiet.fill(1, start, end);
        else if (start >= from && quiet.subarray(start, end).includes(0)) noteVendor(text.slice(start, end));
        hits.push(hit);
      }
      if (found.length > 0) seen = blanked(seen, found);
    }
  }
  return hits;
}

/** One replacement: its start and end in the original text, and the length written there. */
type Edit = [number, number, number];

/** Where an offset of the original text lands in the redacted one. An offset inside a replaced part moves to its start. */
function moved(at: number, edits: readonly Edit[]): number {
  let delta = 0;
  for (const [start, end, length] of edits) {
    if (end <= at) delta += length - (end - start);
    else if (start < at) return start + delta;
    else break;
  }
  return at + delta;
}

/** Replaces every hidden part once and returns the text with `from`, an offset of the original, moved to where it lands. */
function redactTracked(text: string, from: number, words: readonly string[] = []): { text: string; from: number } {
  const hits = hiddenParts(text, from, words);
  if (hits.length === 0) return { text, from };
  const edits: Edit[] = [];
  let result = "";
  let done = 0;
  let open: { start: number; end: number; tail?: boolean } | undefined;
  const close = () => {
    if (open === undefined) return;
    const marker = open.tail ? "" : REDACTION;
    result += text.slice(done, open.start) + marker;
    edits.push([open.start, open.end, marker.length]);
    done = open.end;
  };
  for (const hit of hits.sort((a, b) => a.start - b.start || Number(b.tail ?? false) - Number(a.tail ?? false))) {
    // Overlapping parts merge, and parts that only touch stay separate, as replacing them in turn did. A tail joins what hides its marker.
    if (open !== undefined && (hit.start < open.end || hit.tail && hit.start === open.end)) open.end = Math.max(open.end, hit.end);
    else { close(); open = { ...hit }; }
  }
  close();
  return { text: result + text.slice(done), from: moved(from, edits) };
}

/** Redact one log body. Applied to every log body awx-axi prints. */
export function redact(text: string): string {
  return redactTracked(text, 0).text;
}

/** Redact a reason that may echo what the caller sent, so those values are hidden as whole words in the same pass. */
export function redactEcho(text: string, sent: readonly string[]): string {
  return redactTracked(text, 0, sent).text;
}

/**
 * The part of a log body from `from`, an offset of the original text, after
 * the whole body was redacted. A secret that starts before the cut is still
 * found, and only a value hidden in the kept part is announced.
 */
export function redactFrom(text: string, from: number): string {
  const safe = redactTracked(text, from);
  return safe.text.slice(safe.from);
}

/**
 * The one structural choke point for printed data (design.md §6.4).
 *
 * Every domain result, error and dry-run preview is redacted here, by walking
 * the value rather than substring-replacing the encoded text, so keys and the
 * keys survive a registered secret that happens to equal them.
 * - string values pass through `redact` for URLs and `$encrypted$`
 * - values under secret keys are registered, then replaced with `***`
 * - serialized `extra_vars` holding a secret key are replaced whole
 * - arrays and objects are walked recursively
 */
const SENSITIVE_KEY = /(password|api[-_]?key|access[-_]?key|private[-_]?key|ssh[-_]?key[-_](?:data|unlock)|secret|token|passphrase|notification[-_]configuration|authorization$)/i;

const SECRET_WORDS = [["password"], ["passphrase"], ["secret"], ["token"], ["api", "key"], ["apikey"], ["access", "key"], ["accesskey"], ["private", "key"], ["privatekey"]];
const FLAG_WORDS = new Set(["has", "is", "can", "use", "allow", "ask", "show", "need", "needs", "require", "requires", "max", "min", "num", "total", "count"]);
const CURSOR_WORDS = new Set(["next", "prev", "previous", "sync", "page", "continuation", "cursor"]);

function snakeCase(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

/** A name that ends in a word for a count, limit, duration or object id. A number under any other secret name is hidden. */
const COUNT_NAME = /(?:^|_)(?:count|total|length|size|limit|retries|attempts|min|max|min_(?:digits|upper|special)|age|ttl|timeout|expiry|expiration|expires(?:_in|_at)?|seconds|minutes|hours|days|id)$/;

/**
 * A name that ends in one secret word with a describing word directly before
 * it and no secret word earlier names a flag, count or cursor, as in
 * has_password, max_tokens or nextPageToken. A cursor word describes only
 * `token`, so prev_password and sync_secret stay secret.
 */
function describedKey(key: string): boolean {
  if (!/[a-z0-9]$/i.test(key)) return false;
  const words = snakeCase(key).split("_").filter(Boolean);
  for (const secret of SECRET_WORDS) {
    const tail = words.slice(-secret.length);
    if (tail.length !== secret.length || !secret.every((word, index) => tail[index] === word || index === secret.length - 1 && tail[index] === `${word}s`)) continue;
    const describer = words.at(-secret.length - 1) ?? "";
    if (!FLAG_WORDS.has(describer) && !(CURSOR_WORDS.has(describer) && secret[0] === "token")) return false;
    return !words.includes("authorization") && !SENSITIVE_KEY.test(words.slice(0, -secret.length - 1).join("_"));
  }
  return false;
}

export function isSensitiveKey(key: string): boolean {
  return rule.secretName(key);
}

function hasSensitiveKey(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  return Object.entries(value).some(([key, entry]) => isSensitiveKey(key) || hasSensitiveKey(entry, seen));
}

/**
 * Serialized `extra_vars` with the switch on: only access tokens are hidden.
 * Each token-named value is cut out of the text at its node's position, so a
 * block scalar, an escaped quote or a repeated key hides as well, and it is
 * stored as an own credential, so its other forms go too. Text whose tokens
 * cannot be placed is hidden whole when it may name a token or authorization.
 */
function hideAccessTokenText(text: string): string {
  let ranges: [number, number][] | undefined;
  try {
    ranges = accessTokenRanges(text);
  } catch {
    // Text nested too deep for the parser is as unreadable as broken text.
  }
  if (ranges === undefined) {
    if (!MAYBE_TOKEN_NAME.test(text)) return redact(text);
    registerSecret(text);
    return REDACTION;
  }
  let result = text;
  for (const [start, end] of ranges.sort(([a], [b]) => b - a)) result = `${result.slice(0, start)}${REDACTION}${result.slice(end)}`;
  return redact(result);
}

/** A token or authorization name, or a backslash, tag or directive that may spell one another way. */
const MAYBE_TOKEN_NAME = /token|authorization|[\\!%]/i;

/** YAML reads the marker of an already hidden value as an alias with this name. */
const HIDDEN_ALIAS = REDACTION.slice(1);

/** Where the token-named values stand, or undefined when an error or YAML beyond plain keys and values leaves that open. */
function accessTokenRanges(text: string): [number, number][] | undefined {
  const document = parseDocument(text, { uniqueKeys: false });
  // AWX reads YAML 1.1, where these also end a line, an anchor or tagged key may hold another name, and plain text may not start with ? or : inside brackets.
  let open = document.errors.length > 0 || /\r(?!\n)|[\u0085\u2028\u2029]/.test(text);
  visit(document, {
    Node(_, node) {
      if (isAlias(node) ? node.source !== HIDDEN_ALIAS : node.anchor !== undefined) open = true;
      if (isScalar(node) && node.type === "PLAIN" && /^[?:]/.test(node.source ?? "")) open = true;
    },
    Pair(_, pair) { open ||= pair.key !== null && !(isScalar(pair.key) && pair.key.tag === undefined); },
  });
  if (open) return undefined;
  const ranges: [number, number][] = [];
  visit(document, {
    Pair(_, pair) {
      if (!isScalar(pair.key) || !isNode(pair.value) || pair.value.range == null) return;
      const field = String(pair.key.value);
      if (!ACCESS_TOKEN_KEY.test(field) || !isSensitiveKey(field) || isScalar(pair.value) && readableValue(field, pair.value.value)) return;
      const [start, end] = pair.value.range;
      ranges.push([start, start + text.slice(start, end).trimEnd().length]);
      eachLeaf(pair.value.toJSON(), (leaf) => { if (leaf !== HIDDEN_ALIAS) registerSecret(leaf); });
      return visit.SKIP;
    },
  });
  return ranges;
}

/** The secrets `extra_vars` text of the controller holds, and the text itself when it holds one or does not parse. */
function registerExtraVars(text: string): void {
  if (showing()) {
    hideAccessTokenText(text);
    return;
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(text, { logLevel: "error" });
  } catch {
    store(text);
    return;
  }
  if (hasSensitiveKey(parsed)) store(text);
  registerSensitiveValues(parsed);
}

function redactExtraVars(text: string): string {
  if (showing()) return hideAccessTokenText(text);
  let parsed: unknown;
  try {
    parsed = parseYaml(text, { logLevel: "error" });
  } catch {
    hideVendorValue(text);
    return REDACTION;
  }
  if (!hasSensitiveKey(parsed)) return redact(text);
  // The leaves decide the notice, so text holding only $encrypted$ or the caller's secret is not announced.
  renderValue(parsed);
  store(text);
  return REDACTION;
}

/** Whether a value under a secret name prints anyway, as the rule of this run decides. */
export function readableValue(field: string, value: unknown): boolean {
  return rule.readable(field, value);
}

function hiddenField(field: string, credential: boolean, value?: unknown): boolean {
  if (readableValue(field, value)) return false;
  if (!isSensitiveKey(field) && !(credential && field === "inputs")) return false;
  return !showing() || ACCESS_TOKEN_KEY.test(field);
}

/**
 * Remembers every secret of the value first and renders it after, so a short
 * secret never hides part of a longer one that a later field brings.
 */
export function redactValue(value: unknown, key = ""): unknown {
  registerSensitiveValues(value, key);
  return renderValue(value, key);
}

function renderValue(value: unknown, key = "", ancestors = new WeakSet<object>()): unknown {
  if (typeof value === "string") {
    if (caller.has(value)) return REDACTION;
    return key === "extra_vars" ? redactExtraVars(value) : redact(value);
  }
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) return REDACTION;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => renderValue(entry, key, ancestors));
    const credential = "credential_type" in value;
    const trusted = trustedFields.get(value);
    const result = Object.fromEntries(Object.entries(value).map(([field, raw]) => {
      if (trusted?.has(field)) return [field, raw];
      if (!hiddenField(field, credential, raw)) return [field, renderValue(raw, field, ancestors)];
      // Access tokens stay hidden with the switch on, so hiding one is not announced.
      if (ACCESS_TOKEN_KEY.test(field)) eachLeaf(raw, registerSecret);
      else hideVendorValue(raw);
      return [field, REDACTION];
    }));
    if (trusted) trustedFields.set(result, trusted);
    return result;
  } finally {
    ancestors.delete(value);
  }
}

/** A secret-named value of a controller message: an access token is always hidden, any other follows the switch. */
export function secretFieldValue(field: string, value: unknown, render: (value: unknown) => unknown): unknown {
  if (!ACCESS_TOKEN_KEY.test(field)) return vendorSecret(value, render);
  eachLeaf(value, registerSecret);
  return REDACTION;
}

/** One secret-bearing value the controller returned, hidden unless the switch shows it. */
export function vendorSecret(value: unknown, render: (value: unknown) => unknown): unknown {
  if (showing()) return render(value);
  hideVendorValue(value);
  return REDACTION;
}

export function trustFields<T extends object>(value: T, fields: readonly string[]): T {
  trustedFields.set(value, new Set(fields));
  return value;
}

/** Hands every hidden field of a value to `hide` and every `extra_vars` text outside one to `text`. */
function eachSecret(value: unknown, key: string, hides: (field: string, credential: boolean, raw: unknown) => boolean, hide: (field: string, raw: unknown) => void, text: (extraVars: string) => void): void {
  const pending: [string, unknown][] = [[key, value]];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const [name, entry] = pending.pop()!;
    if (typeof entry === "string" && name === "extra_vars") text(entry);
    if (entry === null || typeof entry !== "object" || seen.has(entry)) continue;
    seen.add(entry);
    const credential = "credential_type" in entry;
    const trusted = trustedFields.get(entry);
    for (const [field, raw] of Object.entries(entry)) {
      if (trusted?.has(field)) continue;
      if (hides(field, credential, raw)) hide(field, raw);
      else pending.push([Array.isArray(entry) ? name : field, raw]);
    }
  }
}

/** Remembers what the controller returned under secret names, before any of it is rendered. */
export function registerSensitiveValues(value: unknown, key = ""): void {
  eachSecret(value, key, hiddenField, (field, raw) => eachLeaf(raw, ACCESS_TOKEN_KEY.test(field) ? registerSecret : store), registerExtraVars);
}

/** Remembers the secrets of one answer. In a 400 a list under `extra_vars` holds messages about it, not `extra_vars` text, so those stay readable. */
export function registerAnswer(body: unknown, status: number): void {
  const refused = status === 400 && body !== null && typeof body === "object" && "extra_vars" in body && Array.isArray(body.extra_vars);
  registerSensitiveValues(refused ? { ...body, extra_vars: { messages: body.extra_vars } } : body);
}

/** What the caller sends under a secret name is hidden as main hid it, whatever the switch says. */
export function registerSentValues(value: unknown): void {
  eachSecret(value, "", (field, credential) => isSensitiveKey(field) || (credential && field === "inputs"), (_, raw) => registerSecretValues(raw), registerSentText);
}

function registerSentText(text: string): void {
  let parsed: unknown;
  try {
    parsed = parseYaml(text, { logLevel: "error" });
  } catch {
    registerCallerSecret(text);
    return;
  }
  if (rule.remembersSentText && hasSensitiveKey(parsed)) registerCallerSecret(text);
  registerSentValues(parsed);
}

export function rawOutput(value: string): Record<string, unknown> {
  return { [RAW_OUTPUT]: value };
}

/** Announced only while a `***` is still printed, so a value hidden in a part that was cut away is not. */
export function announceHidden(printed: string): boolean {
  return vendorSecretsHidden() && printed.includes(REDACTION);
}

/** The final pass over a command result, which also announces hidden vendor secrets once. */
export function redactResult(result: string | Record<string, unknown>): string | Record<string, unknown> {
  if (typeof result === "string" || RAW_OUTPUT in result) {
    const text = typeof result === "string" ? redact(result) : result[RAW_OUTPUT] as string;
    return announceHidden(text) ? `${text}${text.endsWith("\n") || text === "" ? "" : "\n"}secrets: ${SECRETS_NOTICE}\n` : text;
  }
  const section = (label: string, render: () => unknown) => label === "dry_run" ? hidingSecrets(render) : render();
  for (const [label, value] of Object.entries(result)) section(label, () => registerSensitiveValues(value));
  const redacted = Object.fromEntries(Object.entries(result).map(([label, value]) => [label, section(label, () => redactValue(value, label))]));
  return announceHidden(JSON.stringify(redacted)) ? { ...redacted, secrets: SECRETS_NOTICE } : redacted;
}
