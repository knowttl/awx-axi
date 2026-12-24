/**
 * The `api` domain: the raw AWX REST API for endpoints no dedicated noun covers.
 */
import { errorForResponse, validationError } from "../../core/errors.js";
import { detailOutput } from "../../core/output.js";
import { parseJsonObject } from "../../core/mutations.js";
import { PrivateFiles } from "../../core/private-file.js";
import { isSensitiveKey, REDACTION, registerSecretValues } from "../../core/redact.js";
import { credentialPasswordsAllowed, credentialPasswordsHelp } from "../../core/launch-input.js";
import { AxiError } from "axi-sdk-js";
import { parse as parseYaml } from "yaml";
import {
  defineDomain,
  read,
  write,
  type Domain,
  type DomainResult,
  type HttpMutationMethod,
  type Plan,
  type SubcommandInput,
  type SubcommandSpec,
} from "../../core/registry.js";
import { routeForms, type AwxResponse, type Query } from "../../core/transport.js";

const SAFE_PATH = /^[A-Za-z0-9_.~%@+/-]+$/;
const LAUNCH_PASSWORD_FIELDS = new Set([
  "credential_passwords", "ssh_password", "ssh_key_unlock", "become_password", "vault_password",
]);
const AD_HOC_COLLECTION_PATH = /^(?:(?:[^/]+\/)*v[0-9]+\/)?(?:(?:inventories|groups|hosts)\/(?:[0-9]+|[^/]*\+\+[^/]*)\/)?ad_hoc_commands$/;
const PASSWORD_RELAUNCH_PATH = /^(?:(?:[^/]+\/)*v[0-9]+\/)?(?:jobs|ad_hoc_commands)\/[0-9]+\/relaunch$/;
const BULK_LAUNCH_PATH = /(?:^|\/)bulk\/job_launch$/;
const BULK_LAUNCH_WARNING =
  "POST bulk/job_launch/ starts every listed job at once inside one workflow job, which users without admin rights may not see in the AWX job list.";
const WRITE_POLICY_HELP = [
  "Writes send immediately without a preview, --confirm or a journal entry, and the controller's permissions decide them.",
  "AWX_AXI_READ_ONLY=1 refuses writes. AWX_AXI_ALLOW_CONFIG_WRITES, AWX_AXI_ALLOW_DELETES or AWX_AXI_ALLOW_SECURITY_WRITES set to false refuses that kind of raw write, as for named commands.",
  BULK_LAUNCH_WARNING,
];
const PASSWORD_POLICY_HELP =
  "Credential passwords for launch, ad hoc command creation, and relaunch of jobs or ad hoc commands require a private --body-file, and AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=false refuses them.";

const RESPONSE_SCHEMA = {
  label: "api_response",
  defaultFields: ["method", "path", "status", "body"],
  fieldAllowlist: [],
} as const;

function parsePath(raw: string, command: string): string {
  if (command === "get" && raw === ".") return raw;
  if (raw.startsWith("/")) {
    throw validationError(`\`api ${command}\` paths are relative to the API root, got "${raw}"`, [
      "Drop the leading slash and the /api/v2/ prefix, e.g. `awx-axi api get jobs/1839/`",
    ]);
  }
  if (!SAFE_PATH.test(raw) || /%2e/i.test(raw) || raw.split("/").some((segment) => segment === "." || segment === "..")) {
    throw validationError(`\`api ${command}\` path "${raw}" must be plain path segments`, [
      "Pass query parameters with --query and never use dot segments or encoded dots",
    ]);
  }
  let decoded: string;
  try { decoded = decodeURIComponent(raw); } catch { throw validationError("path contains invalid encoding"); }
  if (decoded.startsWith("/") || decoded.includes("//")) {
    throw validationError(`\`api ${command}\` path contains an empty segment`, [
      "Use a single slash between path segments and omit the leading slash",
    ]);
  }
  return raw;
}

function parseQuery(raw: string | true | undefined): Query {
  if (typeof raw !== "string") return {};
  const result: Query = {};
  for (const [key, value] of new URLSearchParams(raw)) {
    const previous = result[key];
    result[key] = previous === undefined ? value : Array.isArray(previous) ? [...previous, value] : [String(previous), value];
  }
  return result;
}

function readBody(flags: SubcommandInput["flags"]): Record<string, unknown> | undefined {
  const file = flags["body-file"];
  if (typeof file === "string") {
    const text = new PrivateFiles().read(file, true);
    if (text === undefined) throw validationError(`--body-file ${file} does not exist`);
    return parseJsonObject(text, "--body-file");
  }
  return undefined;
}

function collectBodySecrets(value: unknown, secrets: string[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectBodySecrets(entry, secrets);
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === "extra_vars" && typeof entry === "string") {
      try {
        collectBodySecrets(parseYaml(entry), secrets);
      } catch {
        secrets.push(entry);
        registerSecretValues(entry);
      }
    } else if (isSensitiveKey(key) || /^inputs$/i.test(key)) {
      const collect = (item: unknown): void => {
        if (typeof item === "string" && item.length > 0) secrets.push(item);
        else if (typeof item === "number" || typeof item === "boolean") secrets.push(String(item));
        else if (item !== null && typeof item === "object") Object.values(item).forEach(collect);
      };
      collect(entry);
      registerSecretValues(entry);
    } else {
      collectBodySecrets(entry, secrets);
    }
  }
}

/** The caller's own echoed input stays hidden, and the printed output's redaction handles what the controller returned. */
function scrubResponse(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return secrets.includes(value) ? REDACTION : value;
  if ((typeof value === "number" || typeof value === "boolean") && secrets.includes(String(value))) return REDACTION;
  if (Array.isArray(value)) return value.map((entry) => scrubResponse(entry, secrets));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, scrubResponse(entry, secrets)]));
}

function responseOutput(method: string, path: string, response: AwxResponse, secrets: readonly string[] = []) {
  const body = scrubResponse(response.body ?? null, secrets);
  if (response.status < 200 || response.status >= 300) {
    throw errorForResponse({ ...response, body }, { subject: `${method} ${path}` });
  }
  return detailOutput({
    label: RESPONSE_SCHEMA.label,
    fields: { method, path, status: response.status, body },
  });
}

function* getPlan(input: SubcommandInput): Plan<DomainResult> {
  const path = parsePath(input.args[0] as string, "get");
  const response = yield* read(path, parseQuery(input.flags.query), undefined, true);
  return responseOutput("GET", path, response);
}

function writePlan(method: HttpMutationMethod) {
  return function* (input: SubcommandInput): Plan<DomainResult> {
    const path = parsePath(input.args[0] as string, method.toLowerCase());
    const body = readBody(input.flags);
    // The path as written and as the controller reads it, so a suffix or escape never hides a launch.
    const forms = routeForms(path) ?? [];
    const bulkLaunch = forms.some((form) => BULK_LAUNCH_PATH.test(form));
    // A path the controller may read in an unknown way counts as one that starts a run.
    const startsRun = bulkLaunch || forms.length === 0 || forms.some((form) => /(?:^|\/)launch$/.test(form) ||
      (method === "POST" && (PASSWORD_RELAUNCH_PATH.test(form) || AD_HOC_COLLECTION_PATH.test(form))));
    const launchBodies = body === undefined ? [] : bulkLaunch && Array.isArray(body.jobs) ? [body, ...body.jobs] : [body];
    if (startsRun && launchBodies.some((launch) => launch !== null && typeof launch === "object" &&
      Object.keys(launch).some((key) => LAUNCH_PASSWORD_FIELDS.has(key) || key.startsWith("vault_password.")))) {
      if (!credentialPasswordsAllowed(input.context.env)) {
        throw new AxiError("credential passwords are disabled in this session and nothing was sent", "LAUNCH_INPUT_REQUIRED",
          [credentialPasswordsHelp(input.context.env, "--body-file <path>")]);
      }
    }
    const secrets: string[] = [];
    collectBodySecrets(body, secrets);
    const response = yield* write(path, body, { method, tag: "passthrough" });
    const output = responseOutput(method, path, response, secrets);
    return bulkLaunch && method === "POST" ? { ...output, warning: BULK_LAUNCH_WARNING } : output;
  };
}

function writeSubcommand(method: HttpMutationMethod, example: string): SubcommandSpec {
  const name = method.toLowerCase();
  const hasBody = method !== "DELETE";
  const bodyFlags = hasBody
    ? [
        { name: "body-file", description: "path to a 0600 JSON file holding the request body", takesValue: true },
      ]
    : [];
  return {
    name,
    effect: "write",
    help: [
      `awx-axi api ${name} <path>${hasBody ? " [--body-file <path>]" : ""}`,
      "",
      `Sends ${method} to the AWX API.`,
      ...WRITE_POLICY_HELP,
      ...(hasBody ? [
        "Request bodies must be in a private --body-file (0600).",
        PASSWORD_POLICY_HELP,
      ] : []),
      "",
      "Examples:",
      `  awx-axi api ${name} ${example}`,
    ].join("\n"),
    flags: bodyFlags,
    positionals: { names: ["<path>"], required: 1 },
    schema: RESPONSE_SCHEMA,
    suggestions: [],
    plan: writePlan(method),
  };
}

export const apiDomain: Domain = defineDomain({
  name: "api",
  help: [
    "api: the raw AWX REST API, for endpoints no dedicated noun covers",
    "",
    "Subcommands:",
    "  get     <path> [--query <k=v&k=v>]   read any endpoint",
    "  post    <path> [--body-file <path>]   send a POST",
    "  put     <path> [--body-file <path>]   send a PUT",
    "  patch   <path> [--body-file <path>]   send a PATCH",
    "  delete  <path>                       send a DELETE",
    "",
    "Paths are relative to the API root (jobs/1839/, not /api/v2/jobs/1839/).",
    ...WRITE_POLICY_HELP,
    PASSWORD_POLICY_HELP,
  ].join("\n"),
  subcommands: [
    {
      name: "get",
      help: [
        "awx-axi api get <path> [--query <k=v&k=v>]",
        "",
        "Reads one endpoint and prints the redacted response as TOON.",
        "Use . to read the API root.",
        "",
        "Examples:",
        "  awx-axi api get jobs/1839/",
        '  awx-axi api get jobs/ --query "status=failed&page_size=5"',
      ].join("\n"),
      flags: [{ name: "query", description: "query string, k=v pairs joined by &", takesValue: true }],
      positionals: { names: ["<path>"], required: 1 },
      schema: RESPONSE_SCHEMA,
      suggestions: [],
      plan: getPlan,
    },
    writeSubcommand("POST", "jobs/1839/cancel/"),
    writeSubcommand("PUT", "job_templates/7/ --body-file template.json"),
    writeSubcommand("PATCH", "job_templates/7/ --body-file changes.json"),
    writeSubcommand("DELETE", "hosts/7/"),
  ],
});
