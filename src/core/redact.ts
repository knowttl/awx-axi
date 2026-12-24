/**
 * Redaction of log output (design.md §6.4).
 *
 * AWX applies `UriCleaner.remove_sensitive` to project-update output **only on
 * the download renderer**, not on the ordinary `txt`, `ansi`, or `json` stdout
 * paths awx-axi reads. So awx-axi redacts on the way to stdout itself rather
 * than trusting the controller to have done it.
 */
import { isAlias, isNode, isScalar, parse as parseYaml, parseDocument, visit } from "yaml";

/**
 * Credentials embedded in an SCM URL: `https://user:token@github.com/org/repo`.
 * Both the userinfo and the whole `user:pass` pair go, since a bare username in
 * a clone URL is often the token itself. The userinfo runs to the last `@`
 * before the path, because a password may itself contain `@`. The pattern finds
 * `://` first and then looks back for the scheme, because starting at the scheme
 * is quadratic on long alphanumeric runs. Text without a scheme is left for the
 * `$encrypted$` step.
 */
const SCM_CREDENTIAL = /:\/\/(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s/]+@/gi;

/** AWX's own marker for a value it already replaced, plus anything trailing it. */
const ENCRYPTED = /\$encrypted\$[^\s"'&]*/g;

export const REDACTION = "***";

/** Values under these keys are AWX access tokens and stay hidden even when vendor secrets are shown. */
const ACCESS_TOKEN_KEY = /token|authorization$/i;

/** Each stored form: `long` forms match anywhere, others only as a whole word, and an own credential's short form also right after a percent escape. */
const secrets = new Map<string, { long: boolean; credential: boolean }>();
/** The tool's own credentials. */
const known = new Set<string>();
/** Secrets the caller sent, which never cause the notice. */
const caller = new Set<string>();
let ordered: { form: Form; long: boolean; credential: boolean }[] | undefined;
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
function store(secret: string, credential = false): void {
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
    const entry = { long: before?.long === true || wide, credential: before?.credential === true || credential };
    if (before?.long !== entry.long || before.credential !== entry.credential) ordered = undefined;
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
  store(secret);
}

/** The caller's secrets as whole words of an error message, longest first. */
export function hideCallerWords(text: string, extra: readonly string[] = []): string {
  return [...new Set([...caller, ...extra.filter((value) => value !== "")])].sort((a, b) => b.length - a.length)
    .reduce((result, value) => result.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "gu"), REDACTION), text);
}

function rememberedFlag(value: unknown): value is number | boolean {
  return rule.remembersFlags && (typeof value === "number" || typeof value === "boolean");
}

/** The leaves of a hidden value the rule remembers, and the value itself when it is a number hidden under a secret name. */
function eachLeaf(value: unknown, visit: (leaf: string) => void): void {
  if (typeof value === "number") return visit(String(value));
  const pending = [value];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const entry = pending.pop();
    if (typeof entry === "string" || rememberedFlag(entry)) visit(String(entry));
    else if (entry !== null && typeof entry === "object" && !seen.has(entry)) {
      seen.add(entry);
      pending.push(...Object.values(entry));
    }
  }
}

/** Outside the hosted rule a boolean, null or number is never registered, so counts and flags stay readable. */
export function registerSecretValues(value: unknown, seen = new WeakSet<object>()): void {
  if (typeof value === "string" || rememberedFlag(value)) registerCallerSecret(String(value));
  else if (value !== null && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const entry of Object.values(value)) registerSecretValues(entry, seen);
  }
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

function orderedSecrets(): { form: Form; long: boolean; credential: boolean }[] {
  ordered ??= [...secrets].sort(([a], [b]) => b.length - a.length).map(([text, { long, credential }]) => ({ form: compileForm(text), long, credential }));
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

/**
 * Every stored form, longest first, found in the original text. Overlapping
 * finds merge into one `***`, so no part of either secret is left. A short form
 * is a whole word, where text already hidden counts as `***` as it did when
 * each form was replaced in turn.
 */
function hideStored(text: string, edits: Edit[]): string {
  let hidden: Uint8Array | undefined;
  const spans: [number, number][] = [];
  const free = (at: number, before: boolean) => hidden?.[before ? at - 1 : at] === 1 || !wordAt(text, at, before);
  for (const { form, long, credential } of orderedSecrets()) {
    const length = form.text.length;
    let marked = 0;
    const visit = (start: number) => {
      const end = start + length;
      if (!long && (!free(end, false) || !free(start, true) && !(credential && /%[0-9a-f]{0,2}$/i.test(text.slice(Math.max(0, start - 3), start))))) return;
      spans.push([start, end]);
      hidden ??= new Uint8Array(text.length);
      hidden.fill(1, Math.max(start, marked), end);
      marked = Math.max(marked, end);
    };
    if (form.anyCase.size === 0) exactMatches(text, form.text, visit);
    else for (let at = text.indexOf(form.anchor, form.offset); at !== -1; at = text.indexOf(form.anchor, at + 1)) if (formAt(text, at - form.offset, form)) visit(at - form.offset);
  }
  if (hidden === undefined) return text;
  // A stored `$encrypted$` takes what trails it along, since the marker is gone when its own pass runs.
  for (const { index, 0: match } of text.matchAll(ENCRYPTED)) if (hidden[index] === 1) spans.push([index, index + match.length]);
  spans.sort(([a], [b]) => a - b);
  let result = "";
  let from = 0;
  let open: [number, number] | undefined;
  const close = () => {
    if (open === undefined) return;
    result += text.slice(from, open[0]) + REDACTION;
    edits.push([open[0], open[1], REDACTION.length]);
    from = open[1];
  };
  for (const span of spans) {
    // Overlapping finds merge, and finds that only touch stay separate, as replacing them in turn did.
    if (open !== undefined && span[0] < open[1]) open[1] = Math.max(open[1], span[1]);
    else { close(); open = [...span]; }
  }
  close();
  return result + text.slice(from);
}

/** One replacement: its start and end in the text before it, and the length written there. */
type Edit = [number, number, number];

/** Where an offset of the text before a pass lands after it. An offset inside a replaced part moves to its start. */
function moved(at: number, edits: readonly Edit[]): number {
  let delta = 0;
  for (const [start, end, length] of edits) {
    if (end <= at) delta += length - (end - start);
    else if (start < at) return start + delta;
    else break;
  }
  return at + delta;
}

function replaceTracked(text: string, pattern: RegExp, replace: (offset: number, match: string, ...groups: string[]) => string, edits: Edit[]): string {
  return text.replace(pattern, (match: string, ...rest: unknown[]) => {
    const offset = rest.find((item) => typeof item === "number") as number;
    const replacement = replace(offset, match, ...rest.slice(0, rest.indexOf(offset)) as string[]);
    edits.push([offset, offset + match.length, replacement.length]);
    return replacement;
  });
}

/** Private key blocks, in one pass: each BEGIN closes at the nearest END after it. */
function redactPrivateKeys(text: string, edits: Edit[]): string {
  const begin = /-----BEGIN [^-]*PRIVATE KEY-----/g;
  const close = /-----END [^-]*PRIVATE KEY-----/g;
  let result = "";
  let end = 0;
  for (let match = begin.exec(text); match !== null; match = begin.exec(text)) {
    close.lastIndex = begin.lastIndex;
    // No END after this BEGIN means none after any later BEGIN either.
    if (!close.test(text)) break;
    result += text.slice(end, match.index) + REDACTION;
    edits.push([match.index, close.lastIndex, REDACTION.length]);
    end = begin.lastIndex = close.lastIndex;
  }
  return result + text.slice(end);
}

/** JWTs, matched as one run per candidate so a long dot-free run is scanned once. */
function redactJwts(text: string, edits: Edit[]): string {
  return replaceTracked(text, /\beyJ[\w-]+(\.[\w-]+\.[\w-]+)?/g, (_, run, rest?: string) => (rest === undefined ? run : REDACTION), edits);
}

/** A vendor pattern, announced only when the value was hidden at or after `from`, the start of the printed part. */
function vendorPattern(text: string, from: number, pattern: RegExp, replace: (match: string, ...groups: string[]) => string, secret: (match: string, ...groups: string[]) => string, edits: Edit[]): string {
  if (showing()) return text;
  return replaceTracked(text, pattern, (offset, match, ...groups) => {
    if (offset >= from) noteVendor(secret(match, ...groups));
    return replace(match, ...groups);
  }, edits);
}

/** Runs every pass over the whole text and returns it with `from`, an offset of the original, moved to where it lands. */
function redactTracked(text: string, from: number): { text: string; from: number } {
  let at = from;
  const pass = (run: (edits: Edit[]) => string): string => {
    const edits: Edit[] = [];
    const result = run(edits);
    at = moved(at, edits);
    return result;
  };
  let safe = pass((edits) => hideStored(text, edits));
  safe = pass((edits) => redactPrivateKeys(safe, edits));
  safe = pass((edits) => redactJwts(safe, edits));
  safe = pass((edits) => vendorPattern(safe, at, /\bAccountKey=([^;\s]+)/gi, () => `AccountKey=${REDACTION}`, (_, value) => value!, edits));
  safe = pass((edits) => vendorPattern(safe, at, /([?&]sig=)([^&\s]+)/gi, (_, prefix) => `${prefix}${REDACTION}`, (_, __, value) => value!, edits));
  safe = pass((edits) => vendorPattern(safe, at, SCM_CREDENTIAL, () => `://${REDACTION}@`, (match) => match.slice(3, -1), edits));
  safe = pass((edits) => replaceTracked(safe, ENCRYPTED, () => "$encrypted$", edits));
  return { text: safe, from: at };
}

/** Redact one log body. Applied to every log body awx-axi prints. */
export function redact(text: string): string {
  return redactTracked(text, 0).text;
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
  redactValue(parsed);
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

export function redactValue(value: unknown, key = "", ancestors = new WeakSet<object>()): unknown {
  if (typeof value === "string") {
    if (caller.has(value)) return REDACTION;
    return key === "extra_vars" ? redactExtraVars(value) : redact(value);
  }
  if (value === null || typeof value !== "object") return value;
  if (ancestors.has(value)) return REDACTION;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return value.map((entry) => redactValue(entry, key, ancestors));
    const credential = "credential_type" in value;
    const trusted = trustedFields.get(value);
    const result = Object.fromEntries(Object.entries(value).map(([field, raw]) => {
      if (trusted?.has(field)) return [field, raw];
      if (!hiddenField(field, credential, raw)) return [field, redactValue(raw, field, ancestors)];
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

/** Stores the access tokens of a controller message first, so an echo in any other field of it is hidden too. */
export function registerAccessTokens(record: Record<string, unknown>): void {
  for (const [field, value] of Object.entries(record)) if (ACCESS_TOKEN_KEY.test(field) && isSensitiveKey(field) && !readableValue(field, value)) eachLeaf(value, registerSecret);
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

export function registerSensitiveValues(value: unknown): void {
  const pending = [value];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const entry = pending.pop();
    if (entry === null || typeof entry !== "object" || seen.has(entry)) continue;
    seen.add(entry);
    const credential = "credential_type" in entry;
    const trusted = trustedFields.get(entry);
    for (const [key, raw] of Object.entries(entry)) {
      if (trusted?.has(key)) continue;
      if (hiddenField(key, credential, raw)) eachLeaf(raw, ACCESS_TOKEN_KEY.test(key) ? registerSecret : store);
      else if (key === "extra_vars" && typeof raw === "string") {
        const before = vendorHidden;
        redactExtraVars(raw);
        vendorHidden = before;
      } else pending.push(raw);
    }
  }
}

/** What the caller sends under a secret name is hidden as main hid it, whatever the switch says. */
export function registerSentValues(value: unknown): void {
  const pending = [value];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const entry = pending.pop();
    if (entry === null || typeof entry !== "object" || seen.has(entry)) continue;
    seen.add(entry);
    const credential = "credential_type" in entry;
    for (const [key, raw] of Object.entries(entry)) {
      if (isSensitiveKey(key) || (credential && key === "inputs")) registerSecretValues(raw);
      else if (key === "extra_vars" && typeof raw === "string") {
        try {
          const parsed: unknown = parseYaml(raw, { logLevel: "error" });
          if (rule.remembersSentText && hasSensitiveKey(parsed)) registerCallerSecret(raw);
          pending.push(parsed);
        } catch { registerCallerSecret(raw); }
      } else pending.push(raw);
    }
  }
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
