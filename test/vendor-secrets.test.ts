import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import { requireCredential } from "../src/core/auth.js";
import { RecordedTransport, type RecordedExchange } from "../src/core/transport.js";
import { runCli } from "./support/run.js";

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "awx-secrets-"));
  directories.push(directory);
  return directory;
}
const NOTICE = "secrets: \"Secrets the controller returned are hidden as ***. Set showSecrets: true on the profile or AWX_AXI_SHOW_SECRETS=1 to show them\"";
const env = (): Record<string, string> => ({ AWX_AXI_ORIGIN: "https://awx.example.test", AWX_AXI_TOKEN: "synthetic-env-token" });
const shown = (): Record<string, string> => ({ ...env(), AWX_AXI_SHOW_SECRETS: "1" });
const notices = (stdout: string) => stdout.split("\n").filter((line) => line.includes("AWX_AXI_SHOW_SECRETS")).length;

/** The CLI with real credential resolution, so the tool's own token is registered as in production. */
async function runMain(argv: string[], runEnv: Record<string, string>, script: RecordedExchange[]): Promise<string> {
  const chunks: string[] = [];
  const previous = process.exitCode;
  await main({ argv, env: runEnv, stdout: { write: (chunk) => chunks.push(chunk) }, createTransport: (selected) => {
    requireCredential(selected);
    return new RecordedTransport(script, { env: selected });
  } });
  process.exitCode = previous;
  return chunks.join("");
}
const get = (body: unknown, runEnv = env()) => runCli(["api", "get", "settings/ldap/"], { env: runEnv, script: [{ status: 200, body }] });

describe("secrets the controller returns", () => {
  it.each([
    ["a string", "synthetic-vendor-secret", "synthetic-vendor-secret"],
    ["a number", 987654321, "987654321"],
    ["an object", { nested: "synthetic-nested-secret" }, "synthetic-nested-secret"],
    ["a list", ["synthetic-listed-secret"], "synthetic-listed-secret"],
  ])("%s under a secret field is hidden by default with one notice, and shown when the switch is on", async (_type, value, printed) => {
    const off = await get({ AUTH_LDAP_BIND_PASSWORD: value, elsewhere: `copy ${printed}` });
    expect(off.stdout).toContain("AUTH_LDAP_BIND_PASSWORD: ***");
    expect(off.stdout.replace(NOTICE, "")).not.toMatch(new RegExp(`\\b${printed}\\b`));
    expect(notices(off.stdout)).toBe(1);
    expect(off.stdout).toContain(NOTICE);
    const on = await get({ AUTH_LDAP_BIND_PASSWORD: value }, shown());
    expect(on.stdout).toContain(printed);
    expect(notices(on.stdout)).toBe(0);
  });

  it.each([["empty", ""], ["AWX's own marker", "$encrypted$"], ["the tool's marker", "***"]])("a secret field holding %s needs no notice", async (_type, value) => {
    const off = await get({ AUTH_LDAP_BIND_PASSWORD: value });
    expect(off.stdout).toContain("AUTH_LDAP_BIND_PASSWORD: ***");
    expect(notices(off.stdout)).toBe(0);
  });

  it.each([[true, "true"], [null, "null"]])("%s under a secret field stays readable with no notice", async (value, printed) => {
    const off = await get({ AUTH_LDAP_BIND_PASSWORD: value });
    expect(off.stdout).toContain(`AUTH_LDAP_BIND_PASSWORD: ${printed}`);
    expect(notices(off.stdout)).toBe(0);
  });

  it("text that only starts like AWX's marker is a real secret and is announced", async () => {
    const off = await get({ AUTH_LDAP_BIND_PASSWORD: "$encrypted$synthetic-tail" });
    expect(off.stdout).not.toContain("synthetic-tail");
    expect(notices(off.stdout)).toBe(1);
  });

  it("hiding only the tool's own token is not announced, and the token stays hidden with the switch on", async () => {
    for (const runEnv of [env(), shown()]) {
      const stdout = await runMain(["api", "get", "me/"], runEnv, [{ status: 200, body: { token: "synthetic-env-token", note: "uses synthetic-env-token", password: "synthetic-env-token" } }]);
      expect(stdout).not.toContain("synthetic-env-token");
      expect(notices(stdout)).toBe(0);
    }
  });

  it("access tokens the controller returns stay hidden with the switch on and are not announced", async () => {
    for (const runEnv of [env(), shown()]) {
      const run = await runCli(["api", "post", "users/3/personal_tokens/"], { env: runEnv, script: [{ status: 201, body: { id: 9, token: "synthetic-minted-token", refresh_token: "synthetic-refresh" } }] });
      expect(run.stdout).toContain("token: ***");
      expect(run.stdout).not.toMatch(/synthetic-minted-token|synthetic-refresh/);
      expect(notices(run.stdout)).toBe(0);
    }
  });

  it("an answer without a schema, a write result and serialized extra_vars follow the switch", async () => {
    const result = { id: 4, client_secret: "synthetic-app-secret", extra_vars: "{\"db_password\":\"synthetic-db-password\",\"env\":\"prod\"}" };
    const off = await runCli(["api", "post", "applications/"], { env: env(), script: [{ status: 201, body: result }] });
    expect(off.stdout).toContain("client_secret: ***");
    expect(off.stdout).toContain("extra_vars: ***");
    expect(off.stdout).not.toMatch(/synthetic-app-secret|synthetic-db-password/);
    expect(notices(off.stdout)).toBe(1);
    const on = await runCli(["api", "post", "applications/"], { env: shown(), script: [{ status: 201, body: result }] });
    expect(on.stdout).toContain("client_secret: synthetic-app-secret");
    expect(on.stdout).toContain("synthetic-db-password");
  });

  it("the caller's own echoed input stays hidden with the switch on", async () => {
    const file = join(scratch(), "body.json");
    writeFileSync(file, JSON.stringify({ username: "synthetic", password: "synthetic-caller-password" }), { mode: 0o600 });
    const on = await runCli(["api", "post", "users/", "--body-file", file], { env: shown(), script: [{ status: 201, body: { id: 5, password: "synthetic-caller-password", echo: "synthetic-caller-password" } }] });
    expect(on.stdout).not.toContain("synthetic-caller-password");
    expect(notices(on.stdout)).toBe(0);
  });

  it("an error with the controller's reason under a secret field follows the switch", async () => {
    const answer = { status: 400, body: { password: ["synthetic vendor reason about the value"] } };
    const off = await runCli(["api", "post", "users/"], { env: env(), script: [answer] });
    expect(off.stdout).toContain("password: ***");
    expect(off.stdout).not.toContain("synthetic vendor reason");
    expect(notices(off.stdout)).toBe(1);
    const on = await runCli(["api", "post", "users/"], { env: shown(), script: [answer] });
    expect(on.stdout).toContain("password: synthetic vendor reason about the value");
  });

  it("a secret the default fields leave out is neither printed nor announced", async () => {
    const page = { count: 1, next: null, previous: null, results: [{ id: 3, name: "infra", scm_type: "git", status: "successful", scm_url: "https://deploy:synthetic-pat@git.example.test/org/repo", password: "synthetic-row-secret" }] };
    const run = await runCli(["project", "list"], { env: env(), script: [{ status: 200, body: page }] });
    expect(run.stdout).toContain("infra");
    expect(run.stdout).not.toMatch(/synthetic-pat|synthetic-row-secret/);
    expect(notices(run.stdout)).toBe(0);
  });

  it("SCM userinfo in log text follows the switch, while private keys and JWTs stay hidden", async () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c3ludGhldGljLXNpZ25hdHVyZQ";
    const content = `cloning https://deploy:synthetic-pat@git.example.test/repo\n-----BEGIN OPENSSH PRIVATE KEY-----\nsynthetic\n-----END OPENSSH PRIVATE KEY-----\nbearer ${jwt}\n`;
    const script = () => [{ status: 200, body: { content, range: { start: 0, end: 4, absolute_end: 4 } } }];
    const off = await runCli(["job", "stdout", "7", "--type", "job"], { env: env(), script: script() });
    expect(off.stdout).toContain("https://***@git.example.test/repo");
    expect(notices(off.stdout)).toBe(1);
    const on = await runCli(["job", "stdout", "7", "--type", "job"], { env: shown(), script: script() });
    expect(on.stdout).toContain("https://deploy:synthetic-pat@git.example.test/repo");
    for (const stdout of [off.stdout, on.stdout]) {
      expect(stdout).not.toContain("synthetic\n-----END");
      expect(stdout).not.toContain(jwt);
    }
  });

  it("a write preview keeps hiding secrets with the switch on", async () => {
    const run = await runCli(["template", "create", "synthetic", "--inventory", "1", "--project", "2", "--playbook", "site.yml", "--extra-vars", "{\"vault_password\":\"synthetic-preview-secret\"}"], {
      env: shown(), script: [{ status: 200, body: { id: 1 } }, { status: 200, body: { id: 2 } }],
    });
    expect(run.stdout).toContain("dry_run:");
    expect(run.stdout).not.toContain("synthetic-preview-secret");
  });

  it("a file profile's showSecrets shows them, and AWX_AXI_SHOW_SECRETS overrides it", async () => {
    const config = join(scratch(), "config.json");
    writeFileSync(config, JSON.stringify({ version: 1, profiles: { lab: { origin: "https://awx.example.test", token: { env: "SYNTHETIC_TOKEN" }, showSecrets: true } } }), { mode: 0o600 });
    const profile = { AWX_AXI_CONFIG: config, SYNTHETIC_TOKEN: "synthetic-file-token" };
    expect((await get({ AUTH_LDAP_BIND_PASSWORD: "synthetic-vendor-secret" }, profile)).stdout).toContain("synthetic-vendor-secret");
    const overridden = await get({ AUTH_LDAP_BIND_PASSWORD: "synthetic-vendor-secret" }, { ...profile, AWX_AXI_SHOW_SECRETS: "false" });
    expect(overridden.stdout).not.toContain("synthetic-vendor-secret");
    writeFileSync(config, JSON.stringify({ version: 1, profiles: { lab: { origin: "https://awx.example.test", showSecrets: "yes" } } }), { mode: 0o600 });
    expect((await runCli(["profile", "list"], { env: profile })).stdout).toContain("showSecrets must be a boolean");
  });

  it("an environment profile without AWX_AXI_SHOW_SECRETS hides them", async () => {
    expect((await get({ AUTH_LDAP_BIND_PASSWORD: "synthetic-vendor-secret" })).stdout).not.toContain("synthetic-vendor-secret");
  });

  it("access tokens are stored like the tool's own token, so their base64 form is hidden too, also inside extra_vars with the switch on", async () => {
    const token = "synthetic-access-token-1234";
    const echoed = Buffer.from(`Bearer ${token}`).toString("base64");
    const listed = await get({ results: [{ token, note: `header ${echoed}` }] }, shown());
    expect(listed.stdout).toContain("***,header QmVhcmVyIH***");
    expect(listed.stdout).not.toContain(token);
    const vars = await get({ extra_vars: "access_token: synthetic-at-123\ntoken: synthetic-tk-456\nauthorization: synthetic-bearer-789\ndb_password: synthetic-shown" }, shown());
    expect(vars.stdout).toContain("synthetic-shown");
    for (const hidden of ["synthetic-at-123", "synthetic-tk-456", "synthetic-bearer-789"]) expect(vars.stdout).not.toContain(hidden);
  });

  it("serialized extra_vars holding only $encrypted$ or the caller's own secret need no notice", async () => {
    expect(notices((await get({ extra_vars: "db_password: $encrypted$\nrelease: next" })).stdout)).toBe(0);
    const run = await runCli(["api", "post", "job_templates/7/launch/", "--body-file", (() => {
      const file = join(scratch(), "body.json");
      writeFileSync(file, JSON.stringify({ extra_vars: "db_password: synthetic-caller-pass" }), { mode: 0o600 });
      return file;
    })()], { env: env(), script: [{ status: 201, body: { job: 5, extra_vars: "db_password: synthetic-caller-pass" } }] });
    expect(run.stdout).toContain("extra_vars: ***");
    expect(notices(run.stdout)).toBe(0);
  });

  it("stdout is redacted before --tail cuts it, and only a value hidden in the kept lines is announced", async () => {
    const stdout = (content: string, tail: string) => runCli(["ad-hoc", "stdout", "401", "--tail", tail], { env: env(), script: [{ status: 200, body: { content, range: { start: 0, end: 5, absolute_end: 5 } } }] });
    const key = await stdout("-----BEGIN RSA PRIVATE KEY-----\nSYNTHETICKEYBODY\n-----END RSA PRIVATE KEY-----\nlast line\n", "3");
    expect(key.stdout).not.toContain("SYNTHETICKEYBODY");
    expect(key.stdout).toContain("***\nlast line");
    expect(key.stdout).toContain("lines: 2-5 of 5");
    const url = "clone https://user:synthetic-scm-pass@git.example.test/repo";
    const cut = await stdout(`${url}\nsecond\nthird\n`, "2");
    expect(cut.stdout).toContain("second\nthird");
    expect(notices(cut.stdout)).toBe(0);
    const kept = await stdout(`first\n${url}\n`, "1");
    expect(kept.stdout).toContain("https://***@git.example.test/repo");
    expect(notices(kept.stdout)).toBe(1);
  });

  it.each([
    ["a repeated key", "release: 1\nrelease: 2\ntoken: synthetic-dup-token\nnote: synthetic-shown"],
    ["a block scalar", "token: |\n  synthetic-block-token\n  synthetic-block-line\nnote: synthetic-shown"],
    ["a single-quoted value with an escaped quote", "access_token: 'synthetic-quoted''token'\nnote: synthetic-shown"],
    ["a double-quoted value with a YAML escape", "authorization: \"synthetic\\x2djson-token\"\nnote: synthetic-shown"],
  ])("with the switch on, extra_vars hides an access token in %s and shows the rest", async (_kind, extraVars) => {
    const run = await get({ extra_vars: extraVars }, shown());
    expect(run.stdout).toContain("synthetic-shown");
    for (const part of ["synthetic-dup-token", "synthetic-block-token", "synthetic-block-line", "synthetic-quoted", "json-token"]) expect(run.stdout).not.toContain(part);
    expect(notices(run.stdout)).toBe(0);
  });

  it.each([
    ["an alias to a block scalar", "raw: &t |\n  synthetic-line-1\n  synthetic-line-2\ntoken: *t\n"],
    ["an alias inside the token's value", "raw: &t synthetic-line-1\ntoken:\n  a: *t\n"],
    ["an anchor named like the hidden marker", "raw: &** synthetic-line-1\ntoken: ***\n"],
    ["an escaped key name and an alias", "a: &x 1\nb: *x\n\"tok\\x65n\": synthetic-line-1\n"],
    ["an escaped key name and an error", "{\"auth\\u006frization\": \"synthetic-line-1\","],
    ["a key name split over two lines and an alias", "a: &x 1\nb: *x\n? \"tok\\\n  en\"\n: synthetic-line-1\n"],
    ["a key name split at a bare carriage return", "? \"tok\\\r  en\"\n: synthetic-line-1\n"],
    ["a binary key name and an alias", "a: &x 1\nb: *x\n!!binary dG9rZW4=: synthetic-line-1\n"],
    ["a binary key name behind a directive", "%TAG !b! tag:yaml.org,2002:bin\n---\na: &x 1\nb: *x\n!b!ary dG9rZW4=: synthetic-line-1\n"],
    ["a token after a comment that ends in a bare carriage return", "a: 1 # c\rtoken: synthetic-line-1\n"],
    ["a token value after a comment that ends in a next line character", "token: # c\u0085  synthetic-line-1\n"],
    ["a token inside a block scalar with a line separator", "a: |\n  x\u2028token: synthetic-line-1\n"],
    ["a binary key name with a stray sign", "!!binary dG9r-ZW4=: synthetic-line-1\n"],
    ["a question mark right before a quoted key", "{?\"token\":\"synthetic-line-1\"}"],
    ["a question mark right before a tagged key in a list", "[?!!binary dG9rZW4=: \"synthetic-line-1\"]"],
    ["an anchor glued to a key", "&a:token: synthetic-line-1\n"],
    ["a merge key", "raw: &r\n  k: synthetic-line-1\ntoken:\n  <<: *r\n"],
    ["an alias as the key", "name: &k token\n*k : synthetic-line-1\n"],
    ["a list as the key", "? [token, x]\n: synthetic-line-1\n"],
    ["more nesting than the parser takes", `${"[".repeat(3000)}token synthetic-line-1${"]".repeat(3000)}`],
  ])("with the switch on, extra_vars with %s are hidden whole", async (_kind, extraVars) => {
    const run = await get({ extra_vars: extraVars }, shown());
    expect(run.stdout).toContain("extra_vars: ***");
    expect(run.stdout).not.toContain("synthetic-line");
  });

  it("with the switch on, extra_vars with an alias and no token stay readable", async () => {
    expect((await get({ extra_vars: "raw: &t synthetic-shown\ncopy: *t" }, shown())).stdout).toContain("synthetic-shown");
  });

  it("with the switch on, extra_vars that do not parse are hidden whole when they name a token", async () => {
    expect((await get({ extra_vars: "token: [synthetic-broken-token" }, shown())).stdout).toContain("extra_vars: ***");
    expect((await get({ extra_vars: "release: [synthetic-broken-shown" }, shown())).stdout).toContain("synthetic-broken-shown");
  });

  it("a secret hidden only in a part that a budget cut away is not announced", async () => {
    const inspect = (variables: Record<string, string>) => runCli(["host", "inspect", "501"], { env: env(), script: ["host-detail", "host-groups", { status: 200, body: variables }, { status: 200, body: { facts: "x" } }] });
    const cut = await inspect({ notes: "x".repeat(30_000), password: "synthetic-cut-secret" });
    expect(cut.stdout).toContain("OUTPUT_BUDGET");
    expect(cut.stdout).not.toContain("***");
    expect(notices(cut.stdout)).toBe(0);
    const kept = await inspect({ password: "synthetic-kept-secret", notes: "x".repeat(30_000) });
    expect(kept.stdout).toContain("password: ***");
    expect(notices(kept.stdout)).toBe(1);
  });

});
