import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { clearSecrets, configureVendorSecrets, isSensitiveKey, redact, redactValue, registerSensitiveValues } from "../src/core/redact.js";
import { exchange } from "./support/fixtures.js";
import { runCli } from "./support/run.js";

const plain = { AWX_AXI_ORIGIN: "https://awx.example.test", AWX_AXI_TOKEN: "synthetic-env-token" };
const hosted = { ...plain, AWX_AXI_HOSTED: "1" };
const get = async (body: unknown, env: Record<string, string> = hosted) => (await runCli(["api", "get", "settings/ldap/"], { env, script: [{ status: 200, body }] })).stdout;

const post = async (status: number, body: unknown, env: Record<string, string>) => (await runCli(["api", "post", "things/"], { env, script: [{ status, body }] })).stdout;
const templateNode = async (prompts: Record<string, unknown>, env: Record<string, string> = hosted) => {
  const detail = exchange("workflow-template-node-detail");
  return (await runCli(["workflow", "template-node", "71"], { env, script: [
    { ...detail, body: { ...(detail.body as Record<string, unknown>), ...prompts } },
    "workflow-template-node-credentials", "workflow-template-node-success", "workflow-template-node-failure", "workflow-template-node-always",
  ] })).stdout;
};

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
    const stdout = await templateNode({ extra_data: "become_password: true\nvault_password: null\nmax_tokens: 3\ndb_password: $encrypted$\n", job_tags: "tag $encrypted$synthetic-tail" });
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

const jwt = (middle: string) => `eyJhbGc${middle}abc.eyJzdWIsynthetic${middle}X.c2lnbmF0dXJlsynthetic`;
const CONNECTION = "DefaultEndpointsProtocol=https;AccountName=x;AccountKey=abc=";

describe("a stored secret never takes away text a pattern needs", () => {
  it.each([
    ["a connection string that ends in the key", { storage_secret: CONNECTION }, `${CONNECTION},password=synthetic-X`],
    ["https before URL credentials", { token_type: "https" }, "https://bot:synthetic-X@git.example/r"],
    ["sig before a signature", { token_type: "sig" }, "https://b.example/x?sig=synthetic-X"],
    ["encrypted before a trailing value", { password_state: "encrypted" }, "$encrypted$synthetic-X"],
    ["true inside a JWT", { use_token: true }, jwt("-true-")],
    ["a number inside a JWT", { password2: 5 }, jwt("-5-")],
    ["a word of a private key marker", { key_token: "PRIVATE" }, "-----BEGIN RSA PRIVATE KEY----- synthetic-X\n-----END RSA PRIVATE KEY-----"],
    ["a space in URL credentials", { token_type: "https", db_password: "b c" }, "https://synthetic:b c@git.example/r"],
  ])("%s, in a prompt, an answer and a refused write", async (_kind, secrets, note) => {
    for (const env of [hosted, plain]) {
      for (const stdout of [
        await templateNode({ extra_data: JSON.stringify({ ...secrets, note }) }, env),
        await templateNode({ extra_data: JSON.stringify(secrets), job_tags: note }, env),
        await get({ ...secrets, note }, env),
        await post(403, { ...secrets, detail: note }, env),
      ]) expect(stdout).not.toContain("synthetic");
    }
  });

  it.each([
    [{ db_password: "AccountKey=abc=" }, "AccountKey=abc=,password=synthetic-X"],
    [{ password_state: "encrypted" }, "$encrypted$synthetic-X"],
  ])("a 403 with %j hides the rest of the pattern", async (secrets, detail) => {
    for (const env of [hosted, plain]) expect(await post(403, { ...secrets, detail }, env)).not.toContain("synthetic-X");
  });

  it.each([
    ["overlapping secrets that hold ://", { a_password: "//deploy-bot", b_password: "deploy-bot:pa/ss-word", url: "https://deploy-bot:pa/ss-wordTOPVALUE1@git.example/r" }],
    ["overlapping secrets that hold a slash", { a_path_token: "/bot", b_password: "bot:pa/ss", url: "https://bot:pa/ssTOPVALUE1@git.example/r" }],
    ["AccountKey", { settings_secret: { extra_vars: "password: AccountKey" }, password: "hunter22x", note: "hunter22xAccountKey=TOPVALUE1 end" }],
    ["the start of a JWT", { settings_secret: { extra_vars: "password: eyJhbGciOi" }, password: "hunter22x", note: "hunter22xeyJhbGciOi.eyJzdWIiOi.TOPVALUE1 end" }],
    ["a URL scheme", { settings_secret: { extra_vars: "password: \"https://\"" }, password: "pa/ss-word", note: "https://TOPVALUE1:pa/ss-word@host/x" }],
    ["BEGIN", { settings_secret: { extra_vars: "password: BEGIN" }, password: "my-own-key", note: "-----BEGIN my-own-key PRIVATE KEY-----TOPVALUE1-----END my-own-key PRIVATE KEY-----" }],
  ])("a stored secret that covers a keyword does not end its match: %s", async (_kind, body) => {
    for (const env of [hosted, plain]) {
      for (const stdout of [await get(body, env), await templateNode({ extra_data: JSON.stringify(body) }, env)]) {
        expect(stdout).toContain("***");
        expect(stdout).not.toContain("TOPVALUE1");
      }
    }
  });

  it("a keyword that a later host, prompt or answer brings as a secret does not end its match", async () => {
    const note = "hunter22xAccountKey=TOPVALUE1 end";
    const host = (id: number, variables: unknown) => [{ status: 200, body: { id, name: `h${id}`, inventory: 1, enabled: true } }, { status: 200, body: { count: 0, next: null, results: [] } }, { status: 200, body: variables }, { status: 200, body: {} }];
    for (const env of [hosted, plain]) {
      const outputs = [
        (await runCli(["host", "inspect", "1,2"], { env, script: [...host(1, { password: "hunter22x", note }), ...host(2, { password: "AccountKey" })] })).stdout,
        await templateNode({ extra_data: "db_password: AccountKey\n", survey_passwords: { a_password: "hunter22x" }, limit: note }, env),
      ];
      for (const status of [401, 403]) outputs.push((await runCli(["api", "post", "things/", "--body-file", privateFile({ password: "hunter22x", name: "n" })], { env, script: [{ status, body: { detail: note, password: "AccountKey" } }] })).stdout);
      for (const stdout of outputs) {
        expect(stdout).toContain("*** end");
        expect(stdout).not.toContain("TOPVALUE1");
      }
    }
  });

  it("one more secret never makes a hidden word visible, over 10000 seeded texts", () => {
    const random = mulberry32(129);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const glue = ["hunter22x", "x", "pa/ss", "a b", "x;y", "-", "5", "/", "@", " ", "&", ".", "\n", "\"", "my-own-key ", "RSA "];
    const keywords = ["https://", "://", "AccountKey=", "?sig=", "$encrypted$", "eyJa.b.c", "eyJa.b.", "eyJ", "-----BEGIN ", "-----END ", "PRIVATE KEY-----", "-----BEGIN RSA PRIVATE KEY-----", "-----END RSA PRIVATE KEY-----"];
    let hidden = 0;
    for (let round = 0; round < 10_000; round++) {
      let words = 0;
      const pieces = Array.from({ length: 2 + Math.floor(random() * 4) }, () => [random() < 0.5 ? `Z${words++}Z` : pick(glue), pick(keywords), random() < 0.7 ? `Z${words++}Z` : pick(glue)]).flat();
      const text = pieces.join("");
      // Mostly a keyword or the piece before it, alone or with what follows, so secrets overlap and cover keywords.
      const near = (at: number) => pieces.slice(at, at + 1 + Math.floor(random() * 2)).join("");
      const secret = () => random() < 0.2
        ? text.slice(Math.floor(random() * text.length)).slice(0, 1 + Math.floor(random() * 12))
        : near(3 * Math.floor(random() * pieces.length / 3) + (random() < 0.5 ? 0 : 1));
      const secrets = Array.from({ length: Math.floor(random() * 4) }, secret);
      const more = [...secrets];
      more.splice(Math.floor(random() * (secrets.length + 1)), 0, secret());
      const [before, after] = [secrets, more].map((known) => {
        clearSecrets();
        registerSensitiveValues({ password: known });
        return redact(text);
      }) as [string, string];
      for (let word = 0; word < words; word++) if (!before.includes(`Z${word}Z`)) {
        hidden++;
        if (after.includes(`Z${word}Z`)) expect.unreachable(JSON.stringify({ text, secrets, more, before, after }));
      }
    }
    expect(hidden).toBeGreaterThan(10_000);
  });

  it("an $encrypted$ value in URL credentials is hidden also when they are shown or a secret covers the scheme", () => {
    const url = "https://user:$encrypted$synthetic-X@host/repo";
    expect(redact(url)).toBe("https://***@host/repo");
    registerSensitiveValues({ password: "https" });
    expect(redact(url)).not.toContain("synthetic-X");
    clearSecrets();
    configureVendorSecrets(true, false);
    expect(redact(url)).not.toContain("synthetic-X");
  });

  it("a private key block with another key's dashed END in it still ends at its own", () => {
    const block = "-----BEGIN RSA PRIVATE KEY-----a-----END my-own-key PRIVATE KEY-----synthetic-X-----END RSA PRIVATE KEY----- kept";
    expect(redact(block)).toBe("*** kept");
    registerSensitiveValues({ password: "my-own-key" });
    expect(redact(block)).toBe("*** kept");
  });

  it("hides every word that replacing the stored secrets first, as 0.2 did, hides, over 4000 seeded texts", () => {
    configureVendorSecrets(false, false, true);
    const random = mulberry32(128);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const replacedInTurn = (text: string, secrets: readonly string[]) => [...new Set(secrets.flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)].map((form) => JSON.stringify([form, secret.length >= 8]))))]
      .map((entry) => JSON.parse(entry) as [string, boolean]).sort(([a], [b]) => b.length - a.length)
      .reduce((safe, [form, long]) => long ? safe.replaceAll(form, "***") : safe.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "gu"), "***"), text)
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, "***")
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "***")
      .replace(/\bAccountKey=[^;\s]+/gi, "AccountKey=***")
      .replace(/([?&]sig=)[^&\s]+/gi, "$1***")
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@")
      .replace(/\$encrypted\$[^\s"'&]*/g, "$encrypted$");
    const parts = ["https", "://", "@", "/", "?sig=", "sig", "&", "AccountKey=", "AccountKey", ";", "$encrypted$", "encrypted", "eyJ", ".", "-5-", "5", "true", " ", ",", "-", "\"", "\n", "-----BEGIN RSA PRIVATE KEY-----", "-----END RSA PRIVATE KEY-----", "PRIVATE", "a b", "x;y"];
    let hidden = 0;
    for (let round = 0; round < 4000; round++) {
      let words = 0;
      const text = Array.from({ length: 4 + Math.floor(random() * 10) }, () => random() < 0.4 ? `Z${words++}Z` : pick(parts)).join("");
      const secrets = Array.from({ length: Math.floor(random() * 4) }, () => random() < 0.3 ? text.slice(Math.floor(random() * text.length)).slice(0, 1 + Math.floor(random() * 12)) : pick(parts));
      clearSecrets();
      registerSensitiveValues({ password: secrets });
      const before = replacedInTurn(text, secrets);
      const now = redact(text);
      for (let word = 0; word < words; word++) if (!before.includes(`Z${word}Z`)) {
        hidden++;
        if (now.includes(`Z${word}Z`)) expect.unreachable(JSON.stringify({ text, secrets, before, now }));
      }
    }
    expect(hidden).toBeGreaterThan(2000);
  });
});

describe("every secret is known before anything is rendered", () => {
  it.each([
    ["a quoted scalar", "login: alpha12345\nvault_password: 'it''s-synthetic-X'\n", "alpha12345"],
    ["a block scalar", "login: alpha12345\nvault_password: |\n  synthetic-X\n  second synthetic-X\n", "alpha12345"],
  ])("a prompt hides echoed extra_vars text with %s whole", async (_kind, extraVars, part) => {
    const extraData = { extra_vars: extraVars, db_password: part };
    for (const env of [hosted, plain]) for (const prompts of [{ extra_data: JSON.stringify(extraData) }, { extra_data: extraData }, { survey_passwords: JSON.stringify(extraData) }, { char_prompts: JSON.stringify(extraData) }]) {
      const stdout = await templateNode({ ...prompts, job_tags: `sent ${extraVars}` }, env);
      expect(stdout).toMatch(/job_tags: "?sent \*\*\*/);
      expect(stdout).not.toContain("synthetic-X");
    }
  });

  it("a short secret of an earlier field or host never breaks a longer one that comes later", async () => {
    const sourceVars = JSON.stringify({ password2: 5, note: "synthetic 5 X", password: "synthetic 5 X" });
    const source = await runCli(["inventory-source", "show", "21"], { env: plain, script: [{ status: 200, body: { id: 21, name: "s", source: "scm", source_vars: sourceVars } }, { status: 200, body: { count: 0, next: null, results: [] } }] });
    expect(source.stdout).toContain("source_vars:");
    expect(source.stdout).not.toContain("synthetic");
    const host = (id: number, variables: unknown) => [{ status: 200, body: { id, name: `h${id}`, inventory: 1, enabled: true } }, { status: 200, body: { count: 0, next: null, results: [] } }, { status: 200, body: variables }, { status: 200, body: {} }];
    const inspect = await runCli(["host", "inspect", "501,502"], { env: plain, script: [...host(501, { password2: 5, note: "synthetic 5 X" }), ...host(502, { password: "synthetic 5 X" })] });
    expect(inspect.stdout).toContain("password2: ***");
    expect(inspect.stdout).not.toContain("synthetic");
  });

  it("extra_vars text inside a hidden value is read for its secrets, also when the caller sent it", async () => {
    for (const env of [hosted, plain]) for (const name of ["max_tokens", "db_password", "access_token"]) {
      const nested = { [name]: { extra_vars: "db_password: synthetic-X\n" } };
      expect(await get({ ...nested, note: "echo synthetic-X" }, env)).toContain("note: echo ***");
      const sent = await runCli(["api", "post", "things/", "--body-file", privateFile(nested)], { env, script: [{ status: 400, body: { name: ["echo synthetic-X"] } }] });
      expect(sent.stdout).toContain("echo ***");
    }
  });

  it("a refused write hides a sent text whole, although the answer holds a part of it as a secret", async () => {
    const extraVars = "ask password: |\n  synthetic-X line\n";
    const { stdout } = await runCli(["api", "post", "things/", "--body-file", privateFile({ extra_vars: extraVars })], { env: plain, script: [{ status: 403, body: { db_secret: "password", detail: `bad ${extraVars}` } }] });
    expect(stdout).toContain("nothing was changed: bad ***");
    expect(stdout).not.toContain("synthetic-X");
  });
});

it("a pattern secret is announced also when a stored one covers it, unless it is the caller's own", async () => {
  const url = "https://bot:synthetic-X@git.example/r";
  expect(await get({ token_type: "https", note: url }, plain)).toContain("secrets:");
  const sent = await runCli(["api", "post", "things/", "--body-file", privateFile({ password: "synthetic-X" })], { env: plain, script: [{ status: 200, body: { note: "AccountKey=synthetic-X" } }] });
  expect(sent.stdout).toContain("AccountKey=***");
  expect(sent.stdout).not.toContain("secrets:");
});
