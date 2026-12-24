import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import { requireCredential } from "../src/core/auth.js";
import { assertWritable, HttpTransport, rawWriteTier, RecordedTransport, type RecordedExchange } from "../src/core/transport.js";
import { runCli } from "./support/run.js";

/** The CLI with the real credential resolution, so the tool's own token is registered as in production. */
async function runMain(argv: string[], env: Record<string, string>, script: RecordedExchange[]): Promise<string> {
  const chunks: string[] = [];
  const previous = process.exitCode;
  await main({ argv, env: { HOME: scratch(), ...env }, stdout: { write: (chunk) => chunks.push(chunk) }, createTransport: (runEnv) => {
    requireCredential(runEnv);
    return new RecordedTransport(script, { env: runEnv });
  } });
  process.exitCode = previous;
  return chunks.join("");
}

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "awx-access-"));
  directories.push(directory);
  return directory;
}
function bodyFile(body: unknown): string {
  const file = join(scratch(), "body.json");
  writeFileSync(file, JSON.stringify(body), { mode: 0o600 });
  return file;
}
function passwordsFile(): string {
  const file = join(scratch(), "passwords.json");
  writeFileSync(file, JSON.stringify({ ssh_password: "synthetic-ssh-password" }), { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}
const fileProfile = (): Record<string, string> => {
  const directory = scratch();
  const config = join(directory, "config.json");
  writeFileSync(config, JSON.stringify({ version: 1, profiles: { lab: { origin: "https://awx.example.test", token: { env: "SYNTHETIC_TOKEN" } } } }), { mode: 0o600 });
  return { AWX_AXI_CONFIG: config, SYNTHETIC_TOKEN: "synthetic-file-token" };
};
const envProfile = (): Record<string, string> => ({ AWX_AXI_ORIGIN: "https://awx.example.test", AWX_AXI_TOKEN: "synthetic-env-token" });
const hosted = { AWX_AXI_HOSTED: "1", AWX_AXI_READ_ONLY: "false" };
// The variables Artium's awx adapter sets for an allowed named write (src/server/adapters/awx.ts:110).
const artiumWrite = { ...hosted, AWX_AXI_ALLOW_CONFIG_WRITES: "1", AWX_AXI_ALLOW_SECURITY_WRITES: "1", AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS: "1" };

const named = [
  ["configuration", ["schedule", "edit", "30", "--disabled", "--confirm"], [{ status: 200, body: { id: 30, name: "nightly" } }], "CONFIG_WRITES_DISABLED", "AWX_AXI_ALLOW_CONFIG_WRITES"],
  ["delete", ["schedule", "delete", "30", "--confirm"], [{ status: 204 }], "DELETE_WRITES_DISABLED", "AWX_AXI_ALLOW_DELETES"],
  ["security", ["user", "token-revoke", "9", "--confirm"], [{ status: 204 }], "SECURITY_WRITES_DISABLED", "AWX_AXI_ALLOW_SECURITY_WRITES"],
] as const;

describe("one read and write choice", () => {
  it.each([["a file profile", fileProfile], ["an environment profile", envProfile]])("%s with no setting allows every kind of named write after --confirm", async (_name, profile) => {
    for (const [, argv, script] of named) {
      const run = await runCli([...argv], { env: profile(), script: [...script] });
      expect(run.exitCode, argv.join(" ")).toBe(0);
      expect(run.transport.requests.some((request) => request.method !== "GET")).toBe(true);
    }
  });

  it.each([["a file profile", fileProfile], ["an environment profile", envProfile]])("%s with no setting still previews without --confirm", async (_name, profile) => {
    const run = await runCli(["schedule", "delete", "30"], { env: profile() });
    expect(run.stdout).toContain("dry_run:");
    expect(run.transport.requests).toEqual([]);
  });

  it.each(named)("an explicit false refuses %s writes before sending, named and raw alike", async (_kind, argv, _script, code, name) => {
    const run = await runCli([...argv], { env: { ...envProfile(), [name]: "false" } });
    expect(run.stdout).toContain(`code: ${code}`);
    expect(run.transport.requests.filter((request) => request.method !== "GET")).toEqual([]);
  });

  it("AWX_AXI_READ_ONLY=true refuses every write even with every switch allowing it", async () => {
    const env = { ...envProfile(), AWX_AXI_READ_ONLY: "true", AWX_AXI_ALLOW_CONFIG_WRITES: "1", AWX_AXI_ALLOW_DELETES: "1", AWX_AXI_ALLOW_SECURITY_WRITES: "1" };
    for (const argv of [...named.map(([, args]) => [...args]), ["api", "post", "jobs/1/cancel/"]]) {
      const run = await runCli(argv, { env });
      expect(run.stdout).toContain("code: READ_ONLY_VIOLATION");
      expect(run.transport.requests.filter((request) => request.method !== "GET")).toEqual([]);
    }
  });

  it("a launch with credential passwords needs no setting, keeps the private file, and refuses when switched off", async () => {
    const preflight = { status: 200, body: { passwords_needed_to_start: ["ssh_password"], variables_needed_to_start: [] } };
    const args = ["template", "launch", "7", "--credential-passwords-file", passwordsFile(), "--confirm"];
    const sent = await runCli(args, { env: envProfile(), script: [preflight, { status: 201, body: { id: 81, job: 81, status: "pending" } }] });
    expect(sent.exitCode).toBe(0);
    expect(sent.transport.requests[1]).toMatchObject({ method: "POST", body: { credential_passwords: { ssh_password: "synthetic-ssh-password" } } });
    expect(sent.stdout).not.toContain("synthetic-ssh-password");
    const off = await runCli(args, { env: { ...envProfile(), AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS: "0" }, script: [preflight] });
    expect(off.stdout).toContain("LAUNCH_INPUT_REQUIRED");
    expect(off.stdout).toContain("Unset AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS or set it to 1");
    const noFile = await runCli(["template", "launch", "7", "--confirm"], { env: envProfile(), script: [preflight] });
    expect(noFile.stdout).toContain("Provide --credential-passwords-file <path> naming a private 0600 JSON file");
    expect([off, noFile].flatMap((run) => run.transport.requests.filter((request) => request.method !== "GET"))).toEqual([]);
  });
});

describe("hosted by Artium: a missing setting keeps today's behaviour", () => {
  it.each(named)("a hosted run without a setting refuses %s writes as before", async (_kind, argv, _script, code, name) => {
    const run = await runCli([...argv], { env: { ...envProfile(), ...hosted } });
    expect(run.stdout).toContain(`code: ${code}`);
    expect(run.stdout).toContain(`Set ${name}=1`);
    expect(run.transport.requests.filter((request) => request.method !== "GET")).toEqual([]);
  });

  it("the variables Artium sets for a named write still allow it, and deletes stay off without AWX_AXI_ALLOW_DELETES", async () => {
    for (const [kind, argv, script] of named) {
      const run = await runCli([...argv], { env: { ...envProfile(), ...artiumWrite }, script: [...script] });
      expect(run.exitCode, kind).toBe(kind === "delete" ? 1 : 0);
    }
  });

  it("a hosted raw write is sent without the narrowing switches, exactly as before", async () => {
    for (const argv of [["api", "delete", "credentials/5/"], ["api", "patch", "users/3/"]]) {
      const run = await runCli(argv, { env: { ...envProfile(), ...hosted }, script: [{ status: 204 }] });
      expect(run.exitCode).toBe(0);
      expect(run.transport.requests).toMatchObject([{ method: argv[1]!.toUpperCase() }]);
    }
  });

  it("a hosted run without AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS refuses credential passwords, named and raw", async () => {
    const preflight = { status: 200, body: { passwords_needed_to_start: ["ssh_password"], variables_needed_to_start: [] } };
    const launch = await runCli(["template", "launch", "7", "--credential-passwords-file", passwordsFile(), "--confirm"], { env: { ...envProfile(), ...hosted }, script: [preflight] });
    expect(launch.stdout).toContain("LAUNCH_INPUT_REQUIRED");
    expect(launch.stdout).toContain("Set AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=1");
    const raw = await runCli(["api", "post", "job_templates/7/launch/", "--body-file", bodyFile({ ssh_password: "synthetic" })], { env: { ...envProfile(), ...hosted } });
    expect(raw.stdout).toContain("LAUNCH_INPUT_REQUIRED");
    expect([launch, raw].flatMap((run) => run.transport.requests.filter((request) => request.method !== "GET"))).toEqual([]);
  });

  it("a hosted run announces no hidden secrets, as before", async () => {
    const run = await runCli(["api", "get", "settings/ldap/"], { env: { ...envProfile(), ...hosted }, script: [{ status: 200, body: { AUTH_LDAP_BIND_PASSWORD: "synthetic-vendor-secret" } }] });
    expect(run.stdout).toContain("AUTH_LDAP_BIND_PASSWORD: ***");
    expect(run.stdout).not.toContain("secrets:");
  });
});

describe("a definite 401 or 403 to a write", () => {
  it.each([
    [401, "AUTH_REQUIRED", { detail: "synthetic vendor reason" }, ": synthetic vendor reason"],
    [403, "FORBIDDEN", { detail: "synthetic vendor reason" }, ": synthetic vendor reason"],
  ])("HTTP %i is refused, nothing changed, with the redacted reason", async (status, code, body, reason) => {
    const run = await runCli(["api", "post", "jobs/1/cancel/"], { env: envProfile(), script: [{ status, body }] });
    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain(`code: ${code}`);
    expect(run.stdout).toContain(`the controller refused POST jobs/1/cancel/ with HTTP ${status} and nothing was changed${reason}`);
  });

  it.each([["plain text", "Forbidden by synthetic proxy\nsecond line"], ["an HTML proxy page", "<html><body>denied</body></html>"], ["a JSON list", ["denied"]]])("a 403 answered with %s is not claimed as refused and keeps the output main printed", async (_kind, body) => {
    const run = await runCli(["api", "post", "jobs/1/cancel/"], { env: envProfile(), script: [{ status: 403, body }] });
    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain("error: \"POST jobs/1/cancel/: this account is not permitted to do that\"");
    expect(run.stdout).not.toContain("nothing was changed");
    expect(run.stdout).not.toContain("html");
  });

  it("the reason never echoes the tool's token, in any encoded form", async () => {
    const token = "synthetic-env-token";
    const forms = [token, encodeURIComponent(token), ...[0, 1, 2].map((pad) => Buffer.from(`${"x".repeat(pad)}${token}tail`).toString("base64url"))];
    const stdout = await runMain(["api", "post", "jobs/1/cancel/"], envProfile(), [{ status: 403, body: { detail: `denied ${forms.join(" ")}` } }]);
    expect(stdout).toContain("nothing was changed: denied ***");
    for (const offset of [0, 1, 2]) {
      const core = Buffer.concat([Buffer.alloc(offset), Buffer.from(token)]).toString("base64").slice(Math.ceil(offset * 8 / 6), Math.floor((offset + token.length) * 8 / 6));
      expect(stdout).not.toContain(core.replaceAll("+", "-").replaceAll("/", "_"));
    }
    expect(stdout).not.toContain(token);
  });

  it("a long reason is cut only after redaction and never through a marker", async () => {
    const token = "synthetic-env-token";
    const stdout = await runMain(["api", "post", "jobs/1/cancel/"], envProfile(), [{ status: 403, body: { detail: `${"x".repeat(290)}${token}${"y".repeat(50)}` } }]);
    expect(stdout).toContain(`nothing was changed: ${"x".repeat(290)}***${"y".repeat(7)}...`);
    expect(stdout).not.toContain("synthetic");
    const marked = await runMain(["api", "post", "jobs/1/cancel/"], envProfile(), [{ status: 403, body: { detail: `${"x".repeat(299)}${token}` } }]);
    expect(marked).toContain(`nothing was changed: ${"x".repeat(299)}...`);
    expect(marked).not.toContain("synthetic");
  });

  it("a refusal after an earlier write of the same command changed something is not reported as nothing changed", async () => {
    const transport = new RecordedTransport([{ status: 201, body: {} }, { status: 403, body: { detail: "synthetic" } }], { env: {} });
    await transport.post("job_templates/7/labels/", { id: 1 });
    await expect(transport.post("job_templates/7/labels/", { id: 2 })).resolves.toMatchObject({ status: 403 });
  });

  it("a write that was not sent keeps the fact that an earlier step changed something", async () => {
    const answers = [new Response("{}", { status: 201 }), "unsent", new Response("{\"detail\":\"synthetic\"}", { status: 403 })];
    const http = new HttpTransport({ baseUrl: "https://awx.example.test", apiBasePath: "/api/v2/", readOnly: false, env: {},
      fetch: () => Promise.resolve(answers.shift() as Response) });
    await http.post("job_templates/7/labels/", { id: 1 });
    await expect(http.post("https://other.example.test/", {})).rejects.toMatchObject({ message: expect.stringContaining("was not sent") });
    answers.shift();
    await expect(http.post("job_templates/7/labels/", { id: 2 })).resolves.toMatchObject({ status: 403 });
  });

  it("an answer lost in the network is never reported as refused", async () => {
    const http = new HttpTransport({ baseUrl: "https://awx.example.test", apiBasePath: "/api/v2/", readOnly: false, env: { AWX_AXI_WRITE_LOG: join(scratch(), "writes.log") },
      fetch: () => Promise.reject(new Error("socket hang up")) });
    await expect(http.post("jobs/1/cancel/")).rejects.toMatchObject({ code: "CONTROLLER_UNREACHABLE" });
  });

  it("an error raised before the request is handed to the network is reported and journaled as not sent", async () => {
    const log = join(scratch(), "writes.log");
    const cancelled = new AbortController();
    cancelled.abort();
    let calls = 0;
    const http = new HttpTransport({ baseUrl: "https://awx.example.test", apiBasePath: "/api/v2/", readOnly: false, signal: cancelled.signal, env: { AWX_AXI_WRITE_LOG: log },
      fetch: () => { calls += 1; return Promise.resolve(new Response("{}")); } });
    await expect(http.post("jobs/1/cancel/")).rejects.toMatchObject({ code: "NOT_SENT", message: expect.stringContaining("POST jobs/1/cancel/ was not sent and nothing was changed") });
    expect(calls).toBe(0);
    expect(readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown)).toEqual([{ at: expect.any(String), method: "POST", sent: false }]);
  });

  it("a refusal through the HTTP transport is decided once the request was handed over", async () => {
    const http = new HttpTransport({ baseUrl: "https://awx.example.test", apiBasePath: "/api/v2/", readOnly: false, env: {},
      fetch: () => Promise.resolve(new Response("{\"detail\":\"synthetic reason\"}", { status: 403, headers: { "content-type": "application/json" } })) });
    await expect(http.post("jobs/1/cancel/")).rejects.toMatchObject({ code: "FORBIDDEN", message: "the controller refused POST jobs/1/cancel/ with HTTP 403 and nothing was changed: synthetic reason" });
    const proxy = new HttpTransport({ baseUrl: "https://awx.example.test", apiBasePath: "/api/v2/", readOnly: false, env: {},
      fetch: () => Promise.resolve(new Response("Forbidden by synthetic proxy", { status: 403 })) });
    await expect(proxy.post("jobs/1/cancel/")).resolves.toMatchObject({ status: 403 });
  });
});

describe("lessons from other reviews", () => {
  it("a hosted run prints no proxy text main never printed and keeps the detail main printed", async () => {
    for (const extra of [{}, { AWX_AXI_SHOW_SECRETS: "1" }]) {
      const plain = await runMain(["api", "post", "jobs/1/cancel/"], { ...envProfile(), ...hosted, ...extra }, [{ status: 403, body: "Forbidden by synthetic proxy" }]);
      expect(plain).toContain("error: \"POST jobs/1/cancel/: this account is not permitted to do that\"");
      expect(plain).not.toContain("synthetic proxy");
    }
    const detail = await runMain(["api", "post", "jobs/1/cancel/"], { ...envProfile(), ...hosted }, [{ status: 403, body: { detail: "synthetic vendor reason" } }]);
    expect(detail).toContain("nothing was changed: synthetic vendor reason");
  });

  it.each([500, 502, 503])("HTTP %i to a write has an unknown outcome", async (status) => {
    const stdout = await runMain(["api", "post", "jobs/1/cancel/"], envProfile(), [{ status, body: { detail: "busy" } }]);
    expect(stdout).toContain(`the controller answered POST jobs/1/cancel/ with HTTP ${status}, so whether the write changed anything is unknown`);
    expect(stdout).not.toContain("nothing was changed");
  });

  it.each(["AWX_AXI_READ_ONLY", "AWX_AXI_SHOW_SECRETS", "AWX_AXI_HOSTED", "AWX_AXI_ALLOW_DELETES"])("an invalid %s stops every command with either profile", async (name) => {
    for (const profile of [envProfile(), fileProfile()]) for (const argv of [["--help"], [], ["api", "get", "me/"], ["schedule", "delete", "30", "--confirm"]]) {
      const run = await runCli(argv, { env: { ...profile, [name]: "maybe" }, script: [{ status: 200, body: {} }, { status: 204 }] });
      expect(run.exitCode, argv.join(" ")).toBe(1);
      expect(run.stdout).toContain(name);
    }
  });

  it("a sent secret echoed in the controller's error is hidden also inside longer words, as on main", async () => {
    const body = { inputs: { password: "caller-pass" } };
    const run = await runCli(["api", "post", "credentials/", "--body-file", bodyFile(body)], { env: envProfile(), script: [{ status: 403, body: { detail: "denied caller-pass and caller-passing" } }] });
    expect(run.stdout).toContain("denied *** and ***ing");
  });

  it("an empty switch value counts as unset", async () => {
    const run = await runCli(["api", "post", "jobs/1/cancel/"], { env: { ...envProfile(), AWX_AXI_READ_ONLY: "", AWX_AXI_SHOW_SECRETS: "", AWX_AXI_HOSTED: "" }, script: [{ status: 202, body: {} }] });
    expect(run.exitCode).toBe(0);
  });

  it.each([["an empty object", {}], ["a proxy's error object", { error: "denied by synthetic proxy" }], ["a detail that is not a string", { detail: ["denied"] }]])("a 403 answered with %s keeps the output main printed", async (_kind, body) => {
    const run = await runCli(["api", "post", "jobs/1/cancel/"], { env: envProfile(), script: [{ status: 403, body }] });
    expect(run.stdout).toContain("error: \"POST jobs/1/cancel/: this account is not permitted to do that\"");
    expect(run.stdout).not.toContain("nothing was changed");
  });

  it("a 5xx answer to a write through the HTTP transport has an unknown outcome", async () => {
    const http = new HttpTransport({ baseUrl: "https://awx.example.test", apiBasePath: "/api/v2/", readOnly: false, env: {},
      fetch: () => Promise.resolve(new Response("{\"detail\":\"busy\"}", { status: 502 })) });
    await expect(http.post("jobs/1/cancel/")).rejects.toMatchObject({ code: "SERVER_BUSY", message: expect.stringContaining("whether the write changed anything is unknown") });
  });

  it.each([
    ["DELETE", "authorized_tokens/5/"], ["POST", "o/token/"], ["POST", "o/revoke_token/"], ["DELETE", "users/3/personal_tokens/"],
    ["POST", "inventories/%zz/"], ["DELETE", "o/token/"], ["PATCH", "credentials\\5/"], ["POST", "jobs/1/cancel/../../../credentials/"],
    ["POST", "Users.json/"], ["POST", "users%2E/"], ["POST", "%55sers/"], ["POST", "users%2c/"], ["POST", "users%20/"], ["POST", "teams?x=1"],
  ])("raw %s %s is a security write", (method, route) => {
    expect(rawWriteTier(method, route)).toBe("security");
  });

  it("a route trick never turns a refused kind into an allowed one or a write into an operational one", () => {
    const env = { AWX_AXI_ALLOW_SECURITY_WRITES: "false" };
    for (const route of ["authorized_tokens/5/", "o/token/", "inventories/%zz/"]) {
      expect(() => assertWritable(env, route.startsWith("auth") ? "DELETE" : "POST", route, "passthrough"), route).toThrow(expect.objectContaining({ code: "SECURITY_WRITES_DISABLED" }));
    }
    expect(rawWriteTier("POST", "jobs/1/cancel/../../../job_templates/7/")).toBe("config");
    expect(rawWriteTier("POST", "job_templates/7/launch.json/")).toBe("config");
  });

  it.each(["job_templates/7/launch.json/", "job_templates/7/launch./", "job_templates/7/launch%2C/", "job_templates/7/LAUNCH/"])("a raw launch through %s still needs the credential password switch", async (path) => {
    const run = await runCli(["api", "post", path, "--body-file", bodyFile({ ssh_password: "synthetic" })], { env: { ...envProfile(), AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS: "false" } });
    expect(run.stdout).toContain("LAUNCH_INPUT_REQUIRED");
    expect(run.transport.requests).toEqual([]);
  });

  it("a hosted refusal always says to set the switch, also when it is set to false", async () => {
    const run = await runCli(["schedule", "edit", "30", "--disabled", "--confirm"], { env: { ...envProfile(), ...hosted, AWX_AXI_ALLOW_CONFIG_WRITES: "false" }, script: [{ status: 200, body: { id: 30, name: "nightly" } }] });
    expect(run.stdout).toContain("Set AWX_AXI_ALLOW_CONFIG_WRITES=1 to allow configuration writes");
    expect(run.stdout).not.toContain("Unset");
    const preflight = { status: 200, body: { passwords_needed_to_start: ["ssh_password"], variables_needed_to_start: [] } };
    const launch = await runCli(["template", "launch", "7", "--credential-passwords-file", passwordsFile(), "--confirm"], { env: { ...envProfile(), ...hosted, AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS: "false" }, script: [preflight] });
    expect(launch.stdout).toContain("Set AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=1 and provide");
    expect(launch.stdout).not.toContain("Unset");
  });

  it("a compound secret name in a launch body is a security write, so the switch refuses it", async () => {
    const run = await runCli(["api", "post", "job_templates/7/launch/", "--body-file", bodyFile({ next_token_secret: "synthetic" })], { env: { ...envProfile(), AWX_AXI_ALLOW_SECURITY_WRITES: "false" } });
    expect(run.stdout).toContain("SECURITY_WRITES_DISABLED");
    expect(run.transport.requests).toEqual([]);
  });

  it("a refusal with an empty detail does not end in a colon", async () => {
    const run = await runCli(["api", "post", "jobs/1/cancel/"], { env: envProfile(), script: [{ status: 403, body: { detail: "" } }] });
    expect(run.stdout).toContain("error: the controller refused POST jobs/1/cancel/ with HTTP 403 and nothing was changed\n");
  });

  it.each(["tokens%00/", "jobs/1/cancel;x/", "users%3b/"])("raw POST %s is a security write", (route) => {
    expect(rawWriteTier("POST", route)).toBe("security");
  });

  it("a body that cannot be serialized was not sent", async () => {
    const log = join(scratch(), "writes.log");
    let calls = 0;
    const http = new HttpTransport({ baseUrl: "https://awx.example.test", apiBasePath: "/api/v2/", readOnly: false, env: { AWX_AXI_WRITE_LOG: log },
      fetch: () => { calls += 1; return Promise.resolve(new Response("{}")); } });
    await expect(http.post("jobs/1/cancel/", { size: 1n })).rejects.toMatchObject({ code: "NOT_SENT" });
    expect(calls).toBe(0);
  });
});
