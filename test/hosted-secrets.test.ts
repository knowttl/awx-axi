import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { clearSecrets, configureVendorSecrets, isSensitiveKey, redact, redactValue } from "../src/core/redact.js";
import { exchange } from "./support/fixtures.js";
import { runCli } from "./support/run.js";

const plain = { AWX_AXI_ORIGIN: "https://awx.example.test", AWX_AXI_TOKEN: "synthetic-env-token" };
const hosted = { ...plain, AWX_AXI_HOSTED: "1" };
const get = async (body: unknown, env: Record<string, string> = hosted) => (await runCli(["api", "get", "settings/ldap/"], { env, script: [{ status: 200, body }] })).stdout;

const directories: string[] = [];
function privateFile(value: unknown): string {
  const directory = mkdtempSync(join(tmpdir(), "awx-hosted-"));
  directories.push(directory);
  const file = join(directory, "input.json");
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  return file;
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  clearSecrets();
  configureVendorSecrets(false, false);
});

/** The names version 0.2 hid, written out so a change of the shipped pattern shows. */
const HIDDEN_BY_0_2 = /(password|api[-_]?key|access[-_]?key|private[-_]?key|ssh[-_]?key[-_](?:data|unlock)|secret|token|passphrase|notification[-_]configuration|authorization$)/i;
const DESCRIBED = ["require_password", "use_token", "is_secret", "max_tokens", "next_token", "page_token", "nextPageToken"];

function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

describe("a hosted run without showSecrets hides at least what version 0.2 hid", () => {
  it("every matching name hides every value type, over 3000 seeded names", () => {
    configureVendorSecrets(false, false, true);
    const random = mulberry32(127);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const words = ["has", "use", "is", "max", "min", "total", "count", "next", "page", "sync", "db", "user", "length", "id", "2", "17"];
    const secrets = ["password", "passphrase", "secret", "token", "tokens", "api_key", "access_key", "private_key", "ssh_key_data", "authorization", "notification_configuration"];
    let hidden = 0;
    for (let round = 0; round < 3000; round++) {
      const parts = [pick(words), pick(words), ...pick(secrets).split("_"), pick(words)].slice(Math.floor(random() * 3), random() < 0.5 ? undefined : -1);
      const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
      const key = pick([parts.join("_"), parts.join("-"), parts.join("_").toUpperCase(), parts.map(capital).join(""), parts.join("")]);
      const value = pick<unknown>(["text", 647496, 0, 1.5, true, false, null, "", ["text", 7], { nested: 647496 }]);
      const matches = HIDDEN_BY_0_2.test(key);
      expect(redactValue({ [key]: value }), key).toEqual({ [key]: matches ? "***" : value });
      clearSecrets();
      if (matches) hidden++;
    }
    expect(hidden).toBeGreaterThan(1500);
  });

  it.each(DESCRIBED)("%s hides its text in an answer, a 400 field error and extra_vars", async (name) => {
    expect(await get({ [name]: "synthetic-value", echo: "copy synthetic-value" })).not.toContain("synthetic-value");
    const error = await runCli(["user", "show", "7"], { env: hosted, script: [{ status: 400, body: { [name]: ["synthetic-value"] } }] });
    expect(error.stdout).toContain(`${name}: ***`);
    for (const text of [`{"${name}":"synthetic-value"}`, `${name}: synthetic-value\nregion: eu\n`]) {
      expect(await get({ extra_vars: text })).toContain("extra_vars: ***");
    }
  });

  it("numbers and booleans inside a hidden value are hidden elsewhere too", async () => {
    const stdout = await get({ credential_type: 1, inputs: { pin: 647496, on: true, list: [81.5] }, echo: "647496 true 81.5 kept" });
    expect(stdout).toContain("inputs: ***");
    expect(stdout).toContain("echo: *** *** *** kept");
  });

  it("workflow node prompts hide every type, and a stored $encrypted$ takes what trails it along", async () => {
    const detail = exchange("workflow-template-node-detail");
    const body = { ...(detail.body as Record<string, unknown>), extra_data: "become_password: true\nvault_password: null\nmax_tokens: 3\ndb_password: $encrypted$\n", job_tags: "tag $encrypted$synthetic-tail" };
    const { stdout } = await runCli(["workflow", "template-node", "71"], {
      env: hosted, script: [{ ...detail, body }, "workflow-template-node-credentials", "workflow-template-node-success", "workflow-template-node-failure", "workflow-template-node-always"],
    });
    for (const name of ["become_password", "vault_password", "max_tokens", "db_password"]) expect(stdout).toContain(`${name}: ***`);
    expect(stdout).not.toContain("synthetic-tail");
  });

  it("numbers and whole extra_vars the caller sent are hidden where the controller echoes them", async () => {
    const extraVars = "{\"db_password\":\"synthetic-sent\",\"region\":\"eu\"}";
    const { stdout } = await runCli(["api", "post", "things/", "--body-file", privateFile({ pin_token: 647496, extra_vars: extraVars })], {
      env: hosted, script: [{ status: 400, body: { name: [`rejected 647496 in ${extraVars}`] } }],
    });
    expect(stdout).toContain("rejected *** in ***");
    expect(stdout).not.toMatch(/647496|region/);
  });

  it("showSecrets: false keeps the hosted rule, AWX_AXI_SHOW_SECRETS=1 lifts it, and nothing carries over to the next run", async () => {
    const body = { max_tokens: "synthetic-value", has_password: true };
    const config = privateFile({ version: 1, profiles: { p: { origin: plain.AWX_AXI_ORIGIN, token: { env: "TOKEN" }, showSecrets: false } } });
    const file = await runCli(["api", "get", "settings/ldap/", "--config", config, "--profile", "p"], { env: { AWX_AXI_HOSTED: "1", TOKEN: "synthetic-env-token" }, script: [{ status: 200, body }] });
    for (const stdout of [file.stdout, await get(body)]) {
      expect(stdout).toContain("max_tokens: ***");
      expect(stdout).toContain("has_password: ***");
    }
    for (const env of [plain, { ...hosted, AWX_AXI_SHOW_SECRETS: "1" }, plain]) {
      expect(await get(body, env)).toContain("max_tokens: synthetic-value");
      expect(await get(body)).toContain("max_tokens: ***");
    }
  });
});

describe("numbers under secret names outside a hosted run", () => {
  it.each(["password2", "dbPassword", "userPassword", "API_KEY_2", "APIKey2", "db-password", "DBPASSWORD", "token_count_secret", "max_password_value", "password"])("%s hides a number", (name) => {
    expect(redactValue({ [name]: 647496 })).toEqual({ [name]: "***" });
    expect(redact("echo 647496")).toBe("echo ***");
  });

  it.each(["token_count", "tokenCount", "max_tokens", "min_password_length", "minPasswordLength", "LOCAL_PASSWORD_MIN_DIGITS", "ACCESS_TOKEN_EXPIRE_SECONDS", "password_retries", "token_id"])("%s keeps a number readable", (name) => {
    expect(redactValue({ [name]: 12 })).toEqual({ [name]: 12 });
    expect(redact("echo 12")).toBe("echo 12");
  });

  it("described names keep their text readable", () => {
    for (const name of DESCRIBED) expect(isSensitiveKey(name), name).toBe(false);
  });
});

it("a refused write never echoes a secret of the same answer in its reason", async () => {
  for (const env of [plain, hosted]) for (const status of [401, 403]) {
    const { stdout } = await runCli(["api", "post", "things/"], { env, script: [{ status, body: { password: "synthetic-vendor-value", detail: "bad synthetic-vendor-value" } }] });
    expect(stdout).toContain("nothing was changed: bad ***");
  }
});
