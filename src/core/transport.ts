/**
 * The transport seam (design.md §10.3).
 *
 * Mutating methods (post, put, patch, delete) are supported here and guarded by
 * safety checks at the transport seam.
 */
import { AxiError } from "axi-sdk-js";

import { AwxAxiError, describeAwxBody, errorForResponse, networkError } from "./errors.js";
import { ResponseDiagnostics } from "../response-diagnostics.js";
import { walkPages, type PageBudget } from "./paginate.js";
import { booleanEnv, writeLogPath } from "./profiles.js";
import { PrivateFiles } from "./private-file.js";
import { hideCallerWords, isSensitiveKey, redact, REDACTION, registerSensitiveValues } from "./redact.js";
import { createTlsFetch } from "./tls-fetch.js";

/** Query parameters for a read. Values are serialized by the implementation. */
export type Query = Record<string, string | number | boolean | readonly string[]>;

/** Shared across all reads in one bounded investigation, including retries. */
export interface ReadBudget {
  remaining: number;
  readonly deadline: number;
}

function consumeRead(budget?: ReadBudget): void {
  if (budget === undefined) return;
  if (Date.now() >= budget.deadline) throw new AxiError("inspection time budget exhausted", "TIME_BUDGET");
  if (budget.remaining === 0) throw new AxiError("inspection request budget exhausted", "REQUEST_BUDGET");
  budget.remaining -= 1;
}

export interface AwxResponse {
  /** Load-bearing: 202, 204, 400, and 405 all carry meaning (§3.2, §9.2). */
  readonly status: number;
  readonly headers: Headers;
  /** Parsed JSON, or `undefined` for a 204. */
  readonly body: unknown;
}

/** One assembled read, plus the server's own total from the envelope (§10.3). */
export interface PagedResult {
  readonly rows: readonly unknown[];
  /** AWX's `count`. Never inferred from the rows returned (§4.3 case 2). */
  readonly count: number | undefined;
  readonly pagination: {
    readonly max_rows: number | null;
    readonly max_pages: number | null;
    readonly pages: number;
    readonly stop: "complete" | "row-budget" | "page-budget" | "empty-page" | "repeated-page";
    readonly truncated: boolean;
    /** The server's next page, not a lossless cursor when partial_page is true. */
    readonly next: string | null;
    readonly partial_page: boolean;
  };
}

/** A stdout read. The oversized-output apology is a typed condition (§4.3 case 4). */
export interface TextResponse {
  readonly status: number;
  /** Empty when `tooLarge`: the apology must never be mistaken for job output. */
  readonly content: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
  /** AWX's `absolute_end`: the total line count (§8.4). */
  readonly absoluteEnd: number;
  readonly tooLarge: boolean;
  /** The two byte counts parsed out of the apology, when it was one. */
  readonly sizeBytes?: number;
  readonly displayLimitBytes?: number;
}

export type RiskTier = "operational" | "config" | "delete" | "security" | "passthrough";

export interface AwxTransport {
  get(route: string, query?: Query, budget?: ReadBudget, allowText?: boolean): Promise<AwxResponse>;
  /** Refused with `READ_ONLY_VIOLATION` or safety gate when flags/env forbid it. */
  post(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse>;
  put(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse>;
  patch(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse>;
  delete(route: string, tag?: RiskTier): Promise<AwxResponse>;
  /** Walks `next` within a row/page budget; null requires a complete read. */
  getPaged(route: string, query: Query, limit: number | PageBudget | null, budget?: ReadBudget): Promise<PagedResult>;
  getText(route: string, query?: Query): Promise<TextResponse>;
}

/** True when the §6.5 boundary is in force. */
export function isReadOnly(env: Record<string, string | undefined>): boolean {
  return booleanEnv(env, "AWX_AXI_READ_ONLY");
}

/** True when Artium hosts this run. It then decides access, so absent switches keep the earlier closed defaults. */
export function isHosted(env: Record<string, string | undefined>): boolean {
  return booleanEnv(env, "AWX_AXI_HOSTED");
}

/** A switch that only narrows writes: absent allows its kind, an explicit false refuses it. */
export function writeKindAllowed(env: Record<string, string | undefined>, name: string): boolean {
  return booleanEnv(env, name, !isHosted(env));
}

const SECURITY_SEGMENT = /^(?:credentials|credential_types|credential_input_sources|users|teams|roles|tokens|personal_tokens|authorized_tokens|applications|admins|galaxy_credentials|settings|role_definitions|role_user_assignments|role_team_assignments)$/i;
const OPERATIONAL_END = /(?:^|\/)(?:launch|relaunch|update|update_inventory_sources|cancel|approve|deny|test|ad_hoc_commands|job_launch)$/;

function holdsSensitiveKey(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== "object" || depth > 32) return false;
  return Object.entries(value).some(([key, entry]) => isSensitiveKey(key) || /^inputs$/i.test(key) || holdsSensitiveKey(entry, depth + 1));
}

/** Token routes, also the OAuth ones outside the versioned API root: writing or deleting there is a security write. */
const TOKEN_ROUTE = /(?:^|\/)(?:tokens|personal_tokens|authorized_tokens|o\/token|o\/revoke_token)(?:\/|$)/;

/**
 * A route's lower-case path as written and as the controller reads it, each
 * joined by single slashes. The read form drops the query and fragment,
 * decodes percent escapes in any case, resolves dot segments and drops empty
 * ones, a `.json` suffix and trailing dots, commas and spaces. Undefined when
 * an escape is malformed or the path holds a control character or `;`, since
 * the controller's reading is then unknown.
 */
export function routeForms(route: string): readonly [string, string] | undefined {
  const written = route.toLowerCase().split("/").filter(Boolean).join("/");
  let decoded: string;
  try { decoded = decodeURIComponent(route.split(/[?#]/, 1)[0]!); } catch { return undefined; }
  // A control character or `;` leaves the controller's reading unknown too.
  if (/[;\p{Cc}]/u.test(decoded)) return undefined;
  const segments: string[] = [];
  for (const raw of decoded.toLowerCase().split(/[/\\]/)) {
    const segment = raw.trim().replace(/(?:\.json|[.,\s])+$/, "");
    if (raw.trim() === "..") segments.pop();
    else if (segment !== "") segments.push(segment);
  }
  return [written, segments.join("/")];
}

/** The kind of a raw `api` write, so its switch applies as it does to the named command. A trick in the path never lowers the kind. */
export function rawWriteTier(method: string, route: string, body?: unknown): Exclude<RiskTier, "passthrough"> {
  const forms = routeForms(route);
  if (forms === undefined) return "security";
  if (forms.some((form) => TOKEN_ROUTE.test(form))) return "security";
  if (method === "DELETE") return "delete";
  if (forms.some((form) => form.split("/").some((segment) => SECURITY_SEGMENT.test(segment))) || holdsSensitiveKey(body)) return "security";
  return method === "POST" && forms.every((form) => OPERATIONAL_END.test(form)) ? "operational" : "config";
}

const WRITE_SWITCHES = {
  config: { name: "AWX_AXI_ALLOW_CONFIG_WRITES", label: "configuration writes", code: "CONFIG_WRITES_DISABLED" },
  delete: { name: "AWX_AXI_ALLOW_DELETES", label: "delete operations", code: "DELETE_WRITES_DISABLED" },
  security: { name: "AWX_AXI_ALLOW_SECURITY_WRITES", label: "security writes", code: "SECURITY_WRITES_DISABLED" },
} as const;

/**
 * The safety boundary, in one place below every domain and every command.
 *
 * It throws before anything is issued, which is the whole guarantee: a promise
 * in a document is not an enforcement mechanism. The controller's own
 * permissions decide the rest.
 */
export function assertWritable(
  envOrReadOnly: boolean | Record<string, string | undefined>,
  method: string,
  route: string,
  tag?: RiskTier,
  body?: unknown,
): void {
  const readOnly = typeof envOrReadOnly === "boolean" ? envOrReadOnly : isReadOnly(envOrReadOnly);
  if (readOnly) {
    throw new AxiError(
      `refused ${method} ${route}: this session is read-only and nothing was sent`,
      "READ_ONLY_VIOLATION",
      ["Unset AWX_AXI_READ_ONLY to allow writes against this controller"],
    );
  }
  if (typeof envOrReadOnly === "boolean") return;

  const env = envOrReadOnly;
  // Hosted raw writes keep their earlier behaviour: Artium grants them separately.
  if (tag === "passthrough" && isHosted(env)) return;
  const effectiveTag: RiskTier =
    tag === "passthrough" ? rawWriteTier(method, route, body) :
    tag ??
    (method === "DELETE"
      ? "delete"
      : method === "PUT" || method === "PATCH"
        ? "config"
        : "operational");
  if (effectiveTag === "operational") return;

  const gate = WRITE_SWITCHES[effectiveTag];
  if (!writeKindAllowed(env, gate.name)) {
    throw new AxiError(
      `refused ${method} ${route}: ${gate.label} are disabled in this session and nothing was sent`,
      gate.code,
      [switchHelp(env, gate.name, `to allow ${gate.label}`)],
    );
  }
}

/** How to lift a refusal. A hosted run has no default to fall back on, so it always names the value, as before. */
export function switchHelp(env: Record<string, string | undefined>, name: string, purpose: string): string {
  return isHosted(env) || env[name] === undefined || env[name] === "" ? `Set ${name}=1 ${purpose}` : `Unset ${name} or set it to 1 ${purpose}`;
}

function sentValues(value: unknown, depth = 0, out: string[] = []): string[] {
  if (typeof value === "string") {
    if (value.length >= 4) out.push(value);
    if (/^\s*[[{]/.test(value) && depth < 8) {
      try { sentValues(JSON.parse(value) as unknown, depth + 1, out); } catch { /* not JSON: the whole value is already listed */ }
    }
  } else if (value !== null && typeof value === "object" && depth < 32) {
    for (const entry of Object.values(value)) sentValues(entry, depth + 1, out);
  }
  return out;
}

/** A 5xx answer to a write may come after the change was applied, so its outcome is unknown. */
export function unknownOutcome(method: string, route: string, status: number): AxiError {
  return new AxiError(
    `the controller answered ${method} ${route} with HTTP ${status}, so whether the write changed anything is unknown`,
    status === 500 ? "SERVER_ERROR" : "SERVER_BUSY",
    ["Read the object to see whether the write took effect before retrying it"],
  );
}

/** Only AWX's own refusal, a JSON object with a string `detail`, proves nothing changed. Any other answer keeps the usual check-the-result error. */
export function controllerAnswer(body: unknown): boolean {
  return body !== null && typeof body === "object" && !Array.isArray(body) && typeof (body as Record<string, unknown>).detail === "string";
}

/**
 * A definite 401 or 403 in the controller's own JSON to a command's first
 * changing request: the controller refused it, so nothing was changed.
 */
export function refusedWrite(method: string, route: string, response: { readonly status: number; readonly body: unknown }, sent?: unknown): AxiError {
  // This error is thrown before the plan runner registers the answer, so the reason must not echo a secret from another field.
  registerSensitiveValues(response.body);
  let reason = describeAwxBody(response.body, response.status);
  // The controller may echo the request, so values the caller sent are hidden as whole words of the reason.
  // An empty reason adds nothing, so the message never ends in ": ".
  if (reason?.trim() === "") reason = undefined;
  if (reason !== undefined) reason = hideCallerWords(reason, sentValues(sent));
  // Cut only after redaction, so a secret is never shortened past recognition, and never through a marker.
  if (reason !== undefined && reason.length > 300) {
    const marker = reason.lastIndexOf(REDACTION, 300);
    reason = `${reason.slice(0, marker >= 0 && marker + REDACTION.length > 300 ? marker : 300)}...`;
  }
  const code = response.status === 401 ? "AUTH_REQUIRED" : "FORBIDDEN";
  return new AxiError(
    `the controller refused ${method} ${route} with HTTP ${response.status} and nothing was changed${reason === undefined ? "" : `: ${reason}`}`,
    code,
    [code === "AUTH_REQUIRED" ? "Run `awx-axi auth login` to store a token" : "Run `awx-axi auth status` to see which account is in use, since the controller's permissions decide this write"],
  );
}

/**
 * Recognize the oversized-stdout apology (§4.3 case 4).
 *
 * AWX answers a body above the 1 MiB display cap with **HTTP 200** whose
 * content is an English sentence and whose range is clamped to
 * `{start: 0, end: 1, absolute_end: 1}`. A client that trusts the status code
 * prints the apology as though it were playbook output.
 */
export function interpretText(response: AwxResponse): TextResponse {
  if (response.status < 200 || response.status >= 300) {
    throw errorForResponse(response, { subject: "stdout" });
  }
  const { content, range } = readStdoutBody(response.body);
  const apology = APOLOGY.exec(content);

  if (apology === null) {
    return {
      status: response.status,
      content,
      rangeStart: range.start,
      rangeEnd: range.end,
      absoluteEnd: range.absoluteEnd,
      tooLarge: false,
    };
  }

  return {
    status: response.status,
    content: "",
    rangeStart: range.start,
    rangeEnd: range.end,
    absoluteEnd: range.absoluteEnd,
    tooLarge: true,
    sizeBytes: Number(apology[1]),
    displayLimitBytes: Number(apology[2]),
  };
}

const APOLOGY =
  /^Standard Output too large to display \((\d+) bytes\), only download supported for sizes over (\d+) bytes/;

function readStdoutBody(body: unknown): {
  content: string;
  range: { start: number; end: number; absoluteEnd: number };
} {
  if (body === null || typeof body !== "object") {
    throw new AxiError("the controller returned a non-JSON response", "INVALID_RESPONSE");
  }

  const record = body as Record<string, unknown>;
  const range = (record.range ?? {}) as Record<string, unknown>;
  return {
    content: typeof record.content === "string" ? record.content : "",
    range: {
      start: numberOr(range.start, 0),
      end: numberOr(range.end, 0),
      absoluteEnd: numberOr(range.absolute_end, 0),
    },
  };
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" ? value : fallback;
}

export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<Response>;

export interface HttpTransportOptions {
  /** Controller base URL, e.g. `https://awx.example.com`. */
  readonly baseUrl: string;
  /**
   * The API base path, `/api/v2/` at 24.6.1 and elsewhere on a gateway-fronted
   * controller (§4.2). Required, so no construction site can quietly ignore
   * `AWX_AXI_API_BASE_PATH`. Keeps its trailing slash: routes are declared
   * base-relative (`jobs/1839/`) and resolved against it exactly once.
   */
  readonly apiBasePath: string;
  /** The `Authorization` header value, when a credential resolved. */
  readonly authorization?: string;
  /** The §6.5 boundary and environment context. */
  readonly readOnly: boolean;
  readonly env?: Record<string, string | undefined>;
  readonly fetch?: FetchLike;
  readonly verifySsl?: boolean;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Attempts for a retryable GET, including the first. */
  readonly attempts?: number;
  readonly signal?: AbortSignal;
  readonly diagnostics?: ResponseDiagnostics;
}

/** Errors raised before a write was handed to the network. */
const notSent = new WeakSet<object>();

/** The production transport uses a scoped Node HTTP or HTTPS agent. */
export class HttpTransport implements AwxTransport {
  readonly #options: HttpTransportOptions;
  readonly #fetch: FetchLike;
  readonly #diagnostics: ResponseDiagnostics;
  /**
   * `baseUrl` and `apiBasePath` joined once, here, so every route resolves
   * against the configured API root and no call site repeats it. A
   * base-relative route (`jobs/1839/`) lands under it, and AWX's own `next`
   * link - an absolute path - still replaces the path outright, which is what
   * keeps multi-page walking correct (§4.3 case 1).
   */
  readonly #apiRoot: URL;
  /** Set once a changing request may have reached the controller. */
  #changed = false;

  constructor(options: HttpTransportOptions) {
    this.#options = options;
    this.#diagnostics = options.diagnostics ?? new ResponseDiagnostics({ text: redact }, ["INVALID_RESPONSE"]);
    this.#fetch = options.fetch ?? createTlsFetch(options.verifySsl ?? true);
    this.#apiRoot = new URL(options.apiBasePath, options.baseUrl);
  }

  async get(route: string, query: Query = {}, budget?: ReadBudget, allowText = false): Promise<AwxResponse> {
    return this.#get(route, query, allowText, budget);
  }

  async #get(route: string, query: Query, allowText: boolean, budget?: ReadBudget): Promise<AwxResponse> {
    const attempts = this.#options.attempts ?? 3;
    consumeRead(budget);
    let response = await this.#sendRead(route, query, allowText, budget);

    for (let attempt = 1; attempt < attempts && isBusy(response.status); ) {
      await (this.#options.sleep ?? sleep)(Math.max(0, Math.min(200 * attempt, budget === undefined ? Infinity : budget.deadline - Date.now())));
      attempt += 1;
      consumeRead(budget);
      response = await this.#sendRead(route, query, allowText, budget);
    }

    return response;
  }

  /**
   * Mutating HTTP verbs. Environment gates and read-only checks run first
   * so no retry path, subcommand, or future contributor can bypass them.
   */
  async post(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse> {
    return this.#mutate("POST", route, body, tag);
  }

  async put(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse> {
    return this.#mutate("PUT", route, body, tag);
  }

  async patch(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse> {
    return this.#mutate("PATCH", route, body, tag);
  }

  async delete(route: string, tag?: RiskTier): Promise<AwxResponse> {
    return this.#mutate("DELETE", route, undefined, tag);
  }

  async #mutate(method: string, route: string, body: unknown, tag?: RiskTier): Promise<AwxResponse> {
    assertWritable(this.#options.env ?? this.#options.readOnly, method, route, tag, body);
    const earlier = this.#changed;
    this.#changed = true;
    let response: AwxResponse;
    try {
      response = await this.#sendResponse(method, route, {}, body, false, this.#options.signal, tag !== "passthrough");
    } catch (error) {
      if (notSent.has(error as object)) this.#changed = earlier;
      throw error;
    }
    if (!earlier && (response.status === 401 || response.status === 403) && controllerAnswer(response.body)) {
      this.#changed = false;
      throw refusedWrite(method, route, response, body);
    }
    if (response.status >= 500) throw unknownOutcome(method, route, response.status);
    return response;
  }

  async getPaged(
    route: string,
    query: Query,
    limit: number | PageBudget | null,
    budget?: ReadBudget,
  ): Promise<PagedResult> {
    return walkPages((page, pageQuery) => this.get(page, pageQuery, budget), route, query, limit);
  }

  async getText(route: string, query: Query = {}): Promise<TextResponse> {
    return interpretText(await this.#get(route, { ...query, format: "json" }, false));
  }

  async #sendRead(
    route: string,
    query: Query,
    allowText: boolean,
    budget?: ReadBudget,
  ): Promise<AwxResponse> {
    if (budget === undefined) return this.#sendResponse("GET", route, query, undefined, allowText, this.#options.signal, false);
    const cancellation = new AbortController();
    const timer = setTimeout(() => cancellation.abort(), Math.max(0, budget.deadline - Date.now()));
    const signal = this.#options.signal === undefined ? cancellation.signal : AbortSignal.any([this.#options.signal, cancellation.signal]);
    try {
      const response = await this.#sendResponse("GET", route, query, undefined, allowText, signal, false);
      if (Date.now() >= budget.deadline) throw new AxiError("inspection time budget exhausted", "TIME_BUDGET");
      return response;
    } catch (cause) {
      if (cancellation.signal.aborted || Date.now() >= budget.deadline) throw new AxiError("inspection time budget exhausted", "TIME_BUDGET");
      throw cause;
    } finally {
      clearTimeout(timer);
    }
  }

  async #sendResponse(
    method: string,
    route: string,
    query: Query,
    body: unknown,
    allowText: boolean,
    signal: AbortSignal | undefined,
    journaled: boolean,
  ): Promise<AwxResponse> {
    const journal = journaled && this.#options.env !== undefined
      ? { files: new PrivateFiles(), path: writeLogPath(this.#options.env) } : undefined;
    // The one recorded fact behind a write outcome: whether the request was handed to the network.
    let handed = false;
    let response: Response;
    let host = "";
    try {
      this.#options.signal?.throwIfAborted();
      const url = new URL(route, this.#apiRoot);
      host = url.host;
      if (url.origin !== new URL(this.#options.baseUrl).origin || url.username || url.password) {
        throw new AxiError("refused to send credentials outside the configured origin", "CONFIG_INVALID");
      }
      for (const [key, value] of Object.entries(query)) {
        if (Array.isArray(value)) {
          for (const item of value) url.searchParams.append(key, item);
        } else url.searchParams.set(key, String(value));
      }

      const headers: Record<string, string> = { Accept: "application/json" };
      if (this.#options.authorization !== undefined) {
        headers.Authorization = this.#options.authorization;
      }
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
      }

      if (journal) journal.files.withLock(journal.path, () => {
        journal.files.write(journal.path, journal.files.read(journal.path, true) ?? "");
      });

      const payload = body === undefined ? {} : { body: JSON.stringify(body) };
      handed = true;
      response = await this.#fetch(url.toString(), {
        method,
        headers,
        ...payload,
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (cause) {
      if (handed || method === "GET") throw handed ? networkError(cause, host) : cause;
      if (journal) {
        try {
          journal.files.withLock(journal.path, () => {
            const previous = journal.files.read(journal.path, true) ?? "";
            journal.files.write(journal.path, `${previous}${JSON.stringify({ at: new Date().toISOString(), method, sent: false })}\n`);
          });
        } catch { /* The refusal below is reported either way. */ }
      }
      const message = cause instanceof Error ? cause.message : String(cause);
      const error = new AxiError(`${method} ${route} was not sent and nothing was changed: ${message}`, cause instanceof AxiError ? cause.code : "NOT_SENT");
      notSent.add(error);
      throw error;
    }

    if (journal) {
      try {
        journal.files.withLock(journal.path, () => {
          const previous = journal.files.read(journal.path, true) ?? "";
          journal.files.write(journal.path, `${previous}${JSON.stringify({ at: new Date().toISOString(), method, status: response.status })}\n`);
        });
      } catch (error) {
        process.stderr.write(redact(`Write journal failed after ${method} returned ${response.status}: ${String(error)}\n`));
      }
    }
    const responseBody = await readBody(response);
    if (response.ok) this.#diagnostics.record(response.status, response.headers, responseBody);
    if (response.ok && typeof responseBody === "string" && !allowText) {
      throw new AwxAxiError("the controller returned a non-JSON response", "INVALID_RESPONSE", [],
        this.#diagnostics.forError({ code: "INVALID_RESPONSE" }));
    }
    return {
      status: response.status,
      headers: response.headers,
      body: responseBody,
    };
  }
}

function isBusy(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readBody(response: Response): Promise<unknown> {
  if (response.status === 204) {
    return undefined;
  }
  const text = await response.text();
  if (text.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** One scripted response for {@link RecordedTransport}. */
export interface RecordedExchange {
  readonly status: number;
  readonly body?: unknown;
}

export interface RecordedRequest {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly route: string;
  readonly query: Query;
  readonly body?: unknown;
  readonly tag?: RiskTier;
}

/**
 * The offline transport (§11.2). Not a mock: it is the second of the two real
 * implementations of the seam, replaying fixture bodies in order and recording
 * what was asked for so a test can assert on the wire.
 */
export class RecordedTransport implements AwxTransport {
  readonly requests: RecordedRequest[] = [];
  readonly #script: RecordedExchange[];
  readonly #readOnly: boolean;
  readonly #env: Record<string, string | undefined> | undefined;
  #changed = false;

  constructor(
    script: readonly RecordedExchange[],
    options: { readonly readOnly?: boolean; readonly env?: Record<string, string | undefined> } = {},
  ) {
    this.#script = [...script];
    this.#readOnly = options.readOnly ?? false;
    this.#env = options.env;
  }

  #getEnv(): Record<string, string | undefined> | boolean {
    return this.#env ?? this.#readOnly;
  }

  async get(route: string, query: Query = {}, budget?: ReadBudget): Promise<AwxResponse> {
    consumeRead(budget);
    return this.#next("GET", route, query, undefined);
  }

  async post(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse> {
    return this.#mutate("POST", route, body, tag);
  }

  async put(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse> {
    return this.#mutate("PUT", route, body, tag);
  }

  async patch(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse> {
    return this.#mutate("PATCH", route, body, tag);
  }

  async delete(route: string, tag?: RiskTier): Promise<AwxResponse> {
    return this.#mutate("DELETE", route, undefined, tag);
  }

  async #mutate(method: "POST" | "PUT" | "PATCH" | "DELETE", route: string, body: unknown, tag?: RiskTier): Promise<AwxResponse> {
    assertWritable(this.#getEnv(), method, route, tag, body);
    const earlier = this.#changed;
    this.#changed = true;
    const response = await this.#next(method, route, {}, body, tag);
    if (!earlier && (response.status === 401 || response.status === 403) && controllerAnswer(response.body)) {
      this.#changed = false;
      throw refusedWrite(method, route, response, body);
    }
    if (response.status >= 500) throw unknownOutcome(method, route, response.status);
    return response;
  }

  async getPaged(
    route: string,
    query: Query,
    limit: number | PageBudget | null,
    budget?: ReadBudget,
  ): Promise<PagedResult> {
    return walkPages((page, pageQuery) => this.get(page, pageQuery, budget), route, query, limit);
  }

  async getText(route: string, query: Query = {}): Promise<TextResponse> {
    return interpretText(await this.get(route, query));
  }

  #next(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    route: string,
    query: Query,
    body: unknown,
    tag?: RiskTier,
  ): Promise<AwxResponse> {
    this.requests.push({
      method,
      route,
      query,
      ...(body === undefined ? {} : { body }),
      ...(tag === undefined ? {} : { tag }),
    });

    const exchange = this.#script.shift();
    if (exchange === undefined) {
      throw new Error(
        `RecordedTransport has no scripted response for ${method} ${route}`,
      );
    }

    return Promise.resolve({
      status: exchange.status,
      headers: new Headers(),
      body: exchange.body,
    });
  }
}
