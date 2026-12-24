/**
 * Redaction of log output (design.md §6.4).
 *
 * AWX applies `UriCleaner.remove_sensitive` to project-update output **only on
 * the download renderer**, not on the ordinary `txt`, `ansi`, or `json` stdout
 * paths awx-axi reads. So awx-axi redacts on the way to stdout itself rather
 * than trusting the controller to have done it.
 */
import { parse as parseYaml } from "yaml";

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

const secrets = new Map<string, boolean>();
/** The tool's own credentials. */
const known = new Set<string>();
/** Secrets the caller sent: hidden as a whole value, under a credential name, or as a whole word of an error, never as part of other text. */
const caller = new Set<string>();
let ordered: { secret: string; pattern?: RegExp }[] | undefined;
const trustedFields = new WeakMap<object, ReadonlySet<string>>();
const RAW_OUTPUT = Symbol("raw output");

let showVendorSecrets = false;
let noticeEnabled = false;
let preview = 0;
let vendorHidden = false;

export const SECRETS_NOTICE =
  "Secrets the controller returned are hidden as ***. Set showSecrets: true on the profile or AWX_AXI_SHOW_SECRETS=1 to show them";

/**
 * Whether secrets the controller returns are shown, and whether a hidden one is
 * announced. Hosted runs keep today's output, so they never announce.
 */
export function configureVendorSecrets(show: boolean, notice: boolean): void {
  showVendorSecrets = show;
  noticeEnabled = notice;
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
 * A form whose percent escapes match with their hex digits in any case and
 * every other character exactly. The search looks for the longest part
 * without such digits, so the text itself is never rewritten to match.
 */
interface Form { readonly text: string; readonly anyCase: ReadonlySet<number>; readonly anchor: string; readonly offset: number }
const compiled = new Map<string, Form>();

function compileForm(text: string): Form {
  const known = compiled.get(text);
  if (known) return known;
  const anyCase = new Set<number>();
  for (const { index } of text.matchAll(/%[0-9a-f]{2}/gi)) for (const at of [index + 1, index + 2]) if (/[a-f]/i.test(text[at] ?? "")) anyCase.add(at);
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

function replaceForm(text: string, item: string): string {
  if (!item.includes("%")) return text.replaceAll(item, REDACTION);
  const form = compileForm(item);
  let result = "";
  let from = 0;
  for (let at = text.indexOf(form.anchor, form.offset); at !== -1; at = text.indexOf(form.anchor, at + 1)) {
    const start = at - form.offset;
    if (start < from || !formAt(text, start, form)) continue;
    result += text.slice(from, start) + REDACTION;
    from = start + item.length;
  }
  return result + text.slice(from);
}

/** Encoded forms are stored only for a real credential, never for other values of an answer. */
function store(secret: string, credential = false): void {
  if (secret.length === 0) return;
  const representations = [secret, JSON.stringify(secret).slice(1, -1), ...credential ? [secret.replaceAll("/", "\\/"), ...encodedForms(secret)] : []];
  try {
    const encoded = encodeURIComponent(secret);
    // RFC 3986 also escapes the characters encodeURIComponent leaves alone.
    representations.push(encoded, ...credential ? [encoded.replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)] : []);
  } catch { /* A lone surrogate has no URL-encoded form. */ }
  for (const representation of representations) {
    const long = secrets.get(representation) === true || secret.length >= 8;
    if (secrets.get(representation) !== long) ordered = undefined;
    secrets.set(representation, long);
  }
}

export function registerSecret(secret: string): void {
  if (secret.length === 0) return;
  known.add(secret);
  store(secret, true);
}

export function registerCallerSecret(secret: string): void {
  if (secret.length > 0) caller.add(secret);
}

/** The caller's secrets as whole words of an error message, longest first. */
export function hideCallerWords(text: string, extra: readonly string[] = []): string {
  return [...new Set([...caller, ...extra.filter((value) => value !== "")])].sort((a, b) => b.length - a.length)
    .reduce((result, value) => result.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "gu"), REDACTION), text);
}

function eachLeaf(value: unknown, visit: (leaf: string) => void): void {
  const pending = [value];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const entry = pending.pop();
    if (typeof entry === "string") visit(entry);
    else if (typeof entry === "number" || typeof entry === "boolean") visit(String(entry));
    else if (entry !== null && typeof entry === "object" && !seen.has(entry)) {
      seen.add(entry);
      pending.push(...Object.values(entry));
    }
  }
}

export function registerSecretValues(value: unknown, seen = new WeakSet<object>()): void {
  if (typeof value === "string") registerCallerSecret(value);
  else if (value !== null && typeof value === "object" && !seen.has(value)) {
    seen.add(value);
    for (const entry of Object.values(value)) registerSecretValues(entry, seen);
  }
}

/** Register a secret the controller returned, and note it when it was really hidden from printed output. */
function hideVendorValue(value: unknown): void {
  eachLeaf(value, (leaf) => {
    store(leaf);
    if (preview === 0 && leaf !== "" && leaf !== REDACTION && leaf !== "$encrypted$" && !known.has(leaf) && !caller.has(leaf)) vendorHidden = true;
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

function orderedSecrets(): { secret: string; pattern?: RegExp }[] {
  ordered ??= [...secrets].sort(([a], [b]) => b.length - a.length).map(([secret, long]) => long ? { secret } : {
    secret,
    pattern: new RegExp(`(?<![\\p{L}\\p{N}_])${secret.split("").map((character, index) => compileForm(secret).anyCase.has(index) ? `[${character.toLowerCase()}${character.toUpperCase()}]` : character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("")}(?![\\p{L}\\p{N}_])`, "gu"),
  });
  return ordered;
}

/** Private key blocks, in one pass: each BEGIN closes at the nearest END after it. */
function redactPrivateKeys(text: string): string {
  const begin = /-----BEGIN [^-]*PRIVATE KEY-----/g;
  const close = /-----END [^-]*PRIVATE KEY-----/g;
  let result = "";
  let end = 0;
  for (let match = begin.exec(text); match !== null; match = begin.exec(text)) {
    close.lastIndex = begin.lastIndex;
    // No END after this BEGIN means none after any later BEGIN either.
    if (!close.test(text)) break;
    result += text.slice(end, match.index) + REDACTION;
    end = begin.lastIndex = close.lastIndex;
  }
  return result + text.slice(end);
}

/** JWTs, matched as one run per candidate so a long dot-free run is scanned once. */
function redactJwts(text: string): string {
  return text.replace(/\beyJ[\w-]+(\.[\w-]+\.[\w-]+)?/g, (run, rest?: string) => (rest === undefined ? run : REDACTION));
}

function vendorPattern(text: string, pattern: RegExp, replace: (match: string, ...groups: string[]) => string, secret: (match: string, ...groups: string[]) => string): string {
  if (showing()) return text;
  return text.replace(pattern, (match: string, ...groups: string[]) => {
    const value = secret(match, ...groups);
    if (preview === 0 && value !== "" && value !== REDACTION && value !== "$encrypted$" && !known.has(value) && !caller.has(value)) vendorHidden = true;
    return replace(match, ...groups);
  });
}

/** Redact one log body. Applied to every log body awx-axi prints. */
export function redact(text: string): string {
  let safe = text;
  for (const { secret, pattern } of orderedSecrets()) {
    safe = pattern === undefined ? replaceForm(safe, secret) : safe.replace(pattern, REDACTION);
  }
  safe = redactJwts(redactPrivateKeys(safe));
  safe = vendorPattern(safe, /\bAccountKey=([^;\s]+)/gi, () => `AccountKey=${REDACTION}`, (_, value) => value!);
  safe = vendorPattern(safe, /([?&]sig=)([^&\s]+)/gi, (_, prefix) => `${prefix}${REDACTION}`, (_, __, value) => value!);
  safe = vendorPattern(safe, SCM_CREDENTIAL, () => `://${REDACTION}@`, (match) => match.slice(3, -1));
  return safe.replace(ENCRYPTED, "$encrypted$");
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

/** A describing word right before the secret word, as in next_token or has_password, names a cursor, count or flag. */
const DESCRIBED_KEY = /(?:^|[^a-z])(?:next|prev|previous|sync|page|continuation|cursor|has|is|can|use|allow|ask|show|needs?|requires?|max|min|num|total|count)[-_]?(?:password|passphrase|secret|token|api[-_]?key|access[-_]?key|private[-_]?key)s?(?:$|[^a-z])/i;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) && !DESCRIBED_KEY.test(key);
}

function hasSensitiveKey(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  return Object.entries(value).some(([key, entry]) => isSensitiveKey(key) || hasSensitiveKey(entry, seen));
}

function redactExtraVars(text: string): string {
  if (showing()) return redact(text);
  let parsed: unknown;
  try {
    parsed = parseYaml(text, { logLevel: "error" });
  } catch {
    hideVendorValue(text);
    return REDACTION;
  }
  if (!hasSensitiveKey(parsed)) return redact(text);
  redactValue(parsed);
  hideVendorValue(text);
  return REDACTION;
}

/** Counts, limits and has_ flags stay readable, so a number or boolean is hidden only under a name that is itself a secret. */
const SECRET_NAME = /^(?!(?:has|is|ask|can|use|allow|show|needs?|requires?|max|min|num)[-_])(?:[a-z0-9]+[-_])*(?:password|passphrase|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|ssh[-_]?key[-_](?:data|unlock)|authorization)$/i;

function hiddenField(field: string, credential: boolean, value?: unknown): boolean {
  // A boolean or null is never a secret, and a number only under a name that is itself a secret.
  if (value === null || typeof value === "boolean" || typeof value === "number" && !SECRET_NAME.test(field)) return false;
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
      if (ACCESS_TOKEN_KEY.test(field)) eachLeaf(raw, store);
      else hideVendorValue(raw);
      return [field, REDACTION];
    }));
    if (trusted) trustedFields.set(result, trusted);
    return result;
  } finally {
    ancestors.delete(value);
  }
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
      if (hiddenField(key, credential, raw)) eachLeaf(raw, store);
      else if (key === "extra_vars" && typeof raw === "string" && !showing()) {
        const before = vendorHidden;
        redactExtraVars(raw);
        vendorHidden = before;
      } else pending.push(raw);
    }
  }
}

/** What the caller sends is hidden as a whole value or a whole word, never inside other text, whatever the switch says. */
export function registerSentValues(value: unknown): void {
  const pending = [value];
  const seen = new WeakSet<object>();
  const leaves = (item: unknown): void => {
    if (typeof item === "string" || typeof item === "number") registerCallerSecret(String(item));
    else if (item !== null && typeof item === "object" && !seen.has(item)) {
      seen.add(item);
      Object.values(item).forEach(leaves);
    }
  };
  while (pending.length > 0) {
    const entry = pending.pop();
    if (entry === null || typeof entry !== "object" || seen.has(entry)) continue;
    seen.add(entry);
    const credential = "credential_type" in entry;
    for (const [key, raw] of Object.entries(entry)) {
      if (isSensitiveKey(key) || (credential && key === "inputs")) leaves(raw);
      else if (key === "extra_vars" && typeof raw === "string") {
        try { pending.push(parseYaml(raw, { logLevel: "error" })); } catch { /* unparseable text has no named secrets */ }
      } else pending.push(raw);
    }
  }
}

export function rawOutput(value: string): Record<string, unknown> {
  return { [RAW_OUTPUT]: value };
}

/** The final pass over a command result, which also announces hidden vendor secrets once. */
export function redactResult(result: string | Record<string, unknown>): string | Record<string, unknown> {
  if (typeof result === "string" || RAW_OUTPUT in result) {
    const text = typeof result === "string" ? redact(result) : result[RAW_OUTPUT] as string;
    return vendorSecretsHidden() ? `${text}${text.endsWith("\n") || text === "" ? "" : "\n"}secrets: ${SECRETS_NOTICE}\n` : text;
  }
  const section = (label: string, render: () => unknown) => label === "dry_run" ? hidingSecrets(render) : render();
  for (const [label, value] of Object.entries(result)) section(label, () => registerSensitiveValues(value));
  const redacted = Object.fromEntries(Object.entries(result).map(([label, value]) => [label, section(label, () => redactValue(value, label))]));
  return vendorSecretsHidden() ? { ...redacted, secrets: SECRETS_NOTICE } : redacted;
}
