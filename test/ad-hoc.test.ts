import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import { redactResult } from "../src/core/redact.js";
import { HttpTransport } from "../src/core/transport.js";
import { runCli } from "./support/run.js";

interface FakeRequest {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

/**
 * Request-inspecting fake AWX controller over HttpTransport: validates
 * credentials and `POST /api/v2/ad_hoc_commands/` payloads dynamically so
 * tests prove which payload defects trigger 400/404 and which succeed.
 */
async function runAgainstFakeAwx(
  argv: string[],
  env: Record<string, string | undefined> = {},
): Promise<{ stdout: string; exitCode: number; requests: FakeRequest[]; journalLines: string[] }> {
  const knownCredentials = new Map<number, { id: number; name: string; kind: string }>([
    [101, { id: 101, name: "prod-ssh", kind: "ssh" }],
  ]);
  const requests: FakeRequest[] = [];

  const fakeFetch = (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string },
  ): Promise<Response> => {
    const parsedUrl = new URL(url);
    const parsedBody = init.body === undefined ? undefined : (JSON.parse(init.body) as Record<string, unknown>);
    requests.push({ method: init.method, url: parsedUrl.pathname + parsedUrl.search, body: parsedBody });

    const credDetailMatch = /^\/api\/v2\/credentials\/(\d+)\/$/.exec(parsedUrl.pathname);
    if (init.method === "GET" && credDetailMatch !== null) {
      const id = Number(credDetailMatch[1]);
      const found = knownCredentials.get(id);
      if (found === undefined) {
        return Promise.resolve(
          new Response(JSON.stringify({ detail: "Not found." }), {
            status: 404,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify(found), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }

    if (init.method === "GET" && parsedUrl.pathname === "/api/v2/credentials/") {
      const exact = parsedUrl.searchParams.get("name");
      const iexact = parsedUrl.searchParams.get("name__iexact");
      const matches = [...knownCredentials.values()].filter((c) =>
        exact !== null ? c.name === exact : iexact !== null ? c.name.toLowerCase() === iexact.toLowerCase() : true,
      );
      return Promise.resolve(
        new Response(JSON.stringify({ count: matches.length, next: null, previous: null, results: matches }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }

    if (init.method === "POST" && parsedUrl.pathname === "/api/v2/ad_hoc_commands/") {
      const body = parsedBody ?? {};
      if (body.credential === undefined || body.credential === null) {
        return Promise.resolve(
          new Response(JSON.stringify({ credential: ["This field cannot be blank."] }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (typeof body.credential !== "number" || !knownCredentials.has(body.credential)) {
        return Promise.resolve(
          new Response(JSON.stringify({ credential: [`Invalid pk "${String(body.credential)}" - object does not exist.`] }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (body.extra_vars !== undefined && typeof body.extra_vars !== "string") {
        return Promise.resolve(
          new Response(JSON.stringify({ extra_vars: ["Must be a JSON/YAML string."] }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (body.become_enabled !== undefined && typeof body.become_enabled !== "boolean") {
        return Promise.resolve(
          new Response(JSON.stringify({ become_enabled: ["Must be a boolean."] }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (
        body.verbosity !== undefined &&
        (typeof body.verbosity !== "number" || !Number.isInteger(body.verbosity) || body.verbosity < 0 || body.verbosity > 5)
      ) {
        return Promise.resolve(
          new Response(JSON.stringify({ verbosity: ["Must be an integer 0-5."] }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (
        body.forks !== undefined &&
        (typeof body.forks !== "number" || !Number.isInteger(body.forks) || body.forks < 0)
      ) {
        return Promise.resolve(
          new Response(JSON.stringify({ forks: ["Must be a non-negative integer."] }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ id: 403, status: "pending" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
      );
    }

    return Promise.resolve(
      new Response(JSON.stringify({ detail: `Unexpected ${init.method} ${parsedUrl.pathname}` }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );
  };

  const tempDir = mkdtempSync(join(tmpdir(), "awx-adhoc-test-"));
  const journalPath = join(tempDir, "writes.log");
  const effectiveEnv: Record<string, string | undefined> = {
    AWX_AXI_WRITE_LOG: journalPath,
    ...env,
  };

  const transport = new HttpTransport({
    baseUrl: "https://awx.example.com",
    apiBasePath: "/api/v2/",
    readOnly: effectiveEnv.AWX_AXI_READ_ONLY === "1",
    env: effectiveEnv,
    fetch: fakeFetch,
  });

  const chunks: string[] = [];
  const previousExitCode = process.exitCode;
  process.exitCode = 0;

  try {
    await main({
      argv,
      stdout: {
        write: (chunk) => {
          chunks.push(chunk);
        },
      },
      env: effectiveEnv,
      createTransport: () => transport,
      createBasicAuthTransport: () => transport,
      sleep: () => Promise.resolve(),
    });
    const journalLines = existsSync(journalPath)
      ? readFileSync(journalPath, "utf8").trim().split("\n").filter((line) => line.length > 0)
      : [];
    return {
      stdout: chunks.join(""),
      exitCode: Number(process.exitCode ?? 0),
      requests,
      journalLines,
    };
  } finally {
    process.exitCode = previousExitCode;
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("ad-hoc domain (design.md §7.2)", () => {
  it("ad-hoc list shows command run rows", async () => {
    const run = await runCli(["ad-hoc", "list"], {
      script: ["ad-hoc-list"],
    });

    expect(run.exitCode).toBe(0);
    expect(run.transport.requests[0]).toMatchObject({
      method: "GET",
      route: "ad_hoc_commands/",
      query: { page_size: 100 },
    });
    expect(run.stdout).toContain("count: 1 total");
    expect(run.stdout).toContain("ad_hoc_commands");
    expect(run.stdout).toContain("Gather host facts");
  });

  it("ad-hoc show displays command metadata", async () => {
    const run = await runCli(["ad-hoc", "show", "401"], {
      script: ["ad-hoc-show"],
    });

    expect(run.exitCode).toBe(0);
    expect(run.transport.requests[0]).toMatchObject({
      method: "GET",
      route: "ad_hoc_commands/401/",
    });
    expect(run.stdout).toContain("id: 401");
    expect(run.stdout).toContain("Gather host facts");
    expect(run.stdout).toContain("inventory: 5 (production)");
  });

  it("ad-hoc events lists command events", async () => {
    const run = await runCli(["ad-hoc", "events", "401"], {
      script: ["ad-hoc-events"],
    });

    expect(run.exitCode).toBe(0);
    expect(run.transport.requests[0]).toMatchObject({
      method: "GET",
      route: "ad_hoc_commands/401/events/",
      query: { page_size: 50 },
    });
    expect(run.stdout).toContain("events");
    expect(run.stdout).toContain("runner_on_ok");
  });

  it("ad-hoc stdout returns raw log with range header", async () => {
    const run = await runCli(["ad-hoc", "stdout", "401"], {
      script: ["ad-hoc-stdout"],
    });

    expect(run.exitCode).toBe(0);
    expect(run.transport.requests[0]).toMatchObject({
      method: "GET",
      route: "ad_hoc_commands/401/stdout/",
      query: {},
    });
    expect(run.stdout).toContain("ad_hoc_stdout:");
    expect(run.stdout).toContain("lines: 1-4 of 4");
    expect(run.stdout).toContain("PLAY [all]");
  });

  it("ad-hoc stdout supports line-range query", async () => {
    const run = await runCli(["ad-hoc", "stdout", "401", "--lines", "1-2"], {
      script: ["ad-hoc-stdout"],
    });

    expect(run.exitCode).toBe(0);
    expect(run.transport.requests[0]).toMatchObject({
      method: "GET",
      route: "ad_hoc_commands/401/stdout/",
      query: {
        start_line: 1,
        end_line: 2,
      },
    });
    expect(run.stdout).toContain("PLAY [all]");
  });

  it("ad-hoc stdout raises OUTPUT_TOO_LARGE on oversized apology", async () => {
    const run = await runCli(["ad-hoc", "stdout", "401"], {
      script: ["stdout-too-large"],
    });

    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain("code: OUTPUT_TOO_LARGE");
    expect(run.stdout).toContain("display limit");
  });

  it("ad-hoc launch defaults to dry run without --confirm", async () => {
    const run = await runCli(["ad-hoc", "launch", "5", "--module-name", "ping"], {
      script: [],
    });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("dry_run:");
    expect(run.stdout).toContain("would_send: POST ad_hoc_commands/");
    expect(run.stdout).toContain("help[1]: Re-run with --confirm to launch");
  });

  it("ad-hoc launch executes live mutation request when --confirm is passed", async () => {
    const run = await runCli(["ad-hoc", "launch", "5", "--module-name", "ping", "--confirm"], {
      script: [{ status: 201, body: { id: 402, status: "pending" } }],
    });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("id: 402");
    expect(run.transport.requests[0]).toMatchObject({
      method: "POST",
      route: "ad_hoc_commands/",
      body: { inventory: 5, module_name: "ping", module_args: "" },
    });
  });

  it("ad-hoc launch reproduces #100 rejection without --credential and succeeds with machine credential, extra vars, limit, become, verbosity, and forks", async () => {
    const rejected = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--module-name",
      "win_service",
      "--module-args",
      "name=Spooler",
      "--confirm",
    ]);

    expect(rejected.exitCode).toBe(2);
    expect(rejected.stdout).toContain("credential: This field cannot be blank.");
    expect(rejected.requests).toEqual([
      {
        method: "POST",
        url: "/api/v2/ad_hoc_commands/",
        body: { inventory: 5, module_name: "win_service", module_args: "name=Spooler" },
      },
    ]);

    const accepted = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--module-name",
      "win_service",
      "--module-args",
      "name=Spooler",
      "--limit",
      "web-01",
      "--extra-vars",
      '{"env":"prod","retries":2}',
      "--become",
      "--verbosity",
      "2",
      "--forks",
      "10",
      "--confirm",
    ]);

    expect(accepted.exitCode).toBe(0);
    expect(accepted.stdout).toContain("id: 403");
    expect(accepted.requests).toEqual([
      {
        method: "GET",
        url: "/api/v2/credentials/?name=prod-ssh",
        body: undefined,
      },
      {
        method: "POST",
        url: "/api/v2/ad_hoc_commands/",
        body: {
          inventory: 5,
          credential: 101,
          module_name: "win_service",
          module_args: "name=Spooler",
          limit: "web-01",
          extra_vars: '{"env":"prod","retries":2}',
          become_enabled: true,
          verbosity: 2,
          forks: 10,
        },
      },
    ]);
  });

  it("ad-hoc launch serializes inline JSON --extra-vars as a string at the AWX boundary using base-recognized flags", async () => {
    const run = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--module-name",
      "win_service",
      "--module-args",
      "name=Spooler",
      "--limit",
      "web-01",
      "--extra-vars",
      '{"env":"prod"}',
      "--confirm",
    ]);

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("id: 403");
    expect(run.requests).toEqual([
      {
        method: "GET",
        url: "/api/v2/credentials/?name=prod-ssh",
        body: undefined,
      },
      {
        method: "POST",
        url: "/api/v2/ad_hoc_commands/",
        body: {
          inventory: 5,
          credential: 101,
          module_name: "win_service",
          module_args: "name=Spooler",
          limit: "web-01",
          extra_vars: '{"env":"prod"}',
        },
      },
    ]);
  });

  it("ad-hoc launch preserves YAML mapping --extra-vars strings and redacts sensitive keys in preview", async () => {
    const live = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--module-name",
      "ping",
      "--extra-vars",
      "env: prod\nretries: 2",
      "--confirm",
    ]);

    expect(live.exitCode).toBe(0);
    expect(live.requests[1]).toEqual({
      method: "POST",
      url: "/api/v2/ad_hoc_commands/",
      body: {
        inventory: 5,
        credential: 101,
        module_name: "ping",
        module_args: "",
        extra_vars: "env: prod\nretries: 2",
      },
    });

    const preview = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--extra-vars",
      "env: prod\ndb_password: hunter2-secret-value",
    ]);

    expect(preview.exitCode).toBe(0);
    expect(preview.stdout).toContain("extra_vars: ***");
    expect(preview.stdout).not.toContain("hunter2-secret-value");
    expect(preview.requests.every((r) => r.method === "GET")).toBe(true);
    expect(preview.journalLines).toHaveLength(0);
  });

  it("ad-hoc launch rejects circular YAML --extra-vars without overflowing and redactResult tolerates cyclic YAML", async () => {
    const cyclic = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--extra-vars",
      "node: &node {child: *node}",
    ]);

    expect(cyclic.exitCode).toBe(2);
    expect(cyclic.stdout).toContain("code: VALIDATION_ERROR");
    expect(cyclic.stdout).toContain("circular YAML aliases");
    expect(cyclic.requests).toHaveLength(0);

    const redacted = redactResult({
      dry_run: { extra_vars: "node: &node {child: *node, password: hunter2-secret-value}" },
    });
    expect(redacted).toEqual({ dry_run: { extra_vars: "***" } });
  });

  it("ad-hoc launch rejects excessive nested YAML aliases before any request", async () => {
    const aliasBomb = [
      "a: &a [1, 2]",
      "b: &b [*a, *a]",
      "c: &c [*b, *b]",
      "d: &d [*c, *c]",
      "e: &e [*d, *d]",
      "f: &f [*e, *e]",
      "g: &g [*f, *f]",
      "h: &h [*g, *g]",
      "i: &i [*h, *h]",
      "j: &j [*i, *i]",
      "k: &k [*j, *j]",
      "l: [*k, *k]",
    ].join("\n");

    const res = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--extra-vars",
      aliasBomb,
    ]);

    expect(res.exitCode).toBe(2);
    expect(res.stdout).toContain("code: VALIDATION_ERROR");
    expect(res.requests).toHaveLength(0);
  });

  it("redactResult preserves repeated acyclic object references while redacting true cycles", () => {
    const shared = { region: "us-east-1", retries: 2 };
    const acyclic = redactResult({
      inventory_source: {
        source_vars: {
          defaults: shared,
          primary: shared,
          secondary: shared,
        },
      },
    });
    expect(acyclic).toEqual({
      inventory_source: {
        source_vars: {
          defaults: { region: "us-east-1", retries: 2 },
          primary: { region: "us-east-1", retries: 2 },
          secondary: { region: "us-east-1", retries: 2 },
        },
      },
    });

    const cyclicNode: Record<string, unknown> = { region: "us-east-1" };
    cyclicNode.self = cyclicNode;
    expect(redactResult({ node: cyclicNode })).toEqual({
      node: { region: "us-east-1", self: "***" },
    });
  });

  it("ad-hoc launch enforces all write gates and journals only confirmed live writes", async () => {
    const noConfirm = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--become",
    ]);
    expect(noConfirm.exitCode).toBe(0);
    expect(noConfirm.stdout).toContain("dry_run:");
    expect(noConfirm.requests.every((r) => r.method === "GET")).toBe(true);
    expect(noConfirm.journalLines).toHaveLength(0);

    const dryRunOverride = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--become",
      "--confirm",
      "--dry-run",
    ]);
    expect(dryRunOverride.exitCode).toBe(0);
    expect(dryRunOverride.stdout).toContain("dry_run:");
    expect(dryRunOverride.requests.every((r) => r.method === "GET")).toBe(true);
    expect(dryRunOverride.journalLines).toHaveLength(0);

    const readOnly = await runAgainstFakeAwx(
      ["ad-hoc", "launch", "5", "--credential", "prod-ssh", "--become", "--confirm"],
      { AWX_AXI_READ_ONLY: "1" },
    );
    expect(readOnly.exitCode).toBe(1);
    expect(readOnly.stdout).toContain("code: READ_ONLY_VIOLATION");
    expect(readOnly.requests.every((r) => r.method === "GET")).toBe(true);
    expect(readOnly.journalLines).toHaveLength(0);

    // Per docs/design.md:329-336 and docs/safety.md:5-6,14, awx-axi has no --execute flag;
    // passing --execute is rejected before any write.
    const unknownExecute = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--become",
      "--execute",
    ]);
    expect(unknownExecute.exitCode).toBe(2);
    expect(unknownExecute.requests).toHaveLength(0);
    expect(unknownExecute.journalLines).toHaveLength(0);

    const confirmed = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "prod-ssh",
      "--become",
      "--confirm",
    ]);
    expect(confirmed.exitCode).toBe(0);
    expect(confirmed.requests.some((r) => r.method === "POST")).toBe(true);
    expect(confirmed.journalLines).toHaveLength(1);
    expect(JSON.parse(confirmed.journalLines[0] as string)).toMatchObject({ method: "POST", status: 201 });
  });

  it("ad-hoc launch verifies numeric credential ID and fails before any write when missing", async () => {
    const missing = await runAgainstFakeAwx([
      "ad-hoc",
      "launch",
      "5",
      "--credential",
      "999",
      "--module-name",
      "ping",
      "--confirm",
    ]);

    expect(missing.exitCode).toBe(1);
    expect(missing.stdout).toContain("code: NOT_FOUND");
    expect(missing.requests).toEqual([
      {
        method: "GET",
        url: "/api/v2/credentials/999/",
        body: undefined,
      },
    ]);
  });

  it("ad-hoc launch sends credential, extra_vars, limit, become_enabled, verbosity, and forks", async () => {
    const run = await runCli(
      [
        "ad-hoc",
        "launch",
        "5",
        "--credential",
        "101",
        "--module-name",
        "shell",
        "--module-args",
        "uptime",
        "--limit",
        "web-01",
        "--extra-vars",
        '{"env":"prod","retries":2}',
        "--become",
        "--verbosity",
        "2",
        "--forks",
        "10",
        "--confirm",
      ],
      {
        script: ["credential-detail", { status: 201, body: { id: 403, status: "pending" } }],
      },
    );

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("id: 403");
    expect(run.transport.requests).toHaveLength(2);
    expect(run.transport.requests[0]).toMatchObject({
      method: "GET",
      route: "credentials/101/",
    });
    expect(run.transport.requests[1]).toMatchObject({
      method: "POST",
      route: "ad_hoc_commands/",
      tag: "operational",
      body: {
        inventory: 5,
        credential: 101,
        module_name: "shell",
        module_args: "uptime",
        limit: "web-01",
        extra_vars: '{"env":"prod","retries":2}',
        become_enabled: true,
        verbosity: 2,
        forks: 10,
      },
    });
  });

  it("ad-hoc launch preview shows credential, extra_vars, limit, become_enabled, verbosity, and forks without posting", async () => {
    const run = await runCli(
      [
        "ad-hoc",
        "launch",
        "5",
        "--credential",
        "101",
        "--module-name",
        "shell",
        "--module-args",
        "uptime",
        "--limit",
        "web-01",
        "--extra-vars",
        '{"env":"prod"}',
        "--become",
        "--verbosity",
        "2",
        "--forks",
        "10",
      ],
      { script: ["credential-detail"] },
    );

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("dry_run:");
    expect(run.stdout).toContain("credential: 101");
    expect(run.stdout).toContain("limit: web-01");
    expect(run.stdout).toContain('extra_vars: "{\\"env\\":\\"prod\\"}"');
    expect(run.stdout).toContain("become_enabled: true");
    expect(run.stdout).toContain("verbosity: 2");
    expect(run.stdout).toContain("forks: 10");
    expect(run.stdout).toContain("would_send: POST ad_hoc_commands/");
    expect(run.transport.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("ad-hoc launch preview redacts sensitive keys inside extra_vars", async () => {
    const run = await runCli(
      [
        "ad-hoc",
        "launch",
        "5",
        "--credential",
        "101",
        "--extra-vars",
        '{"env":"prod","db_password":"hunter2-secret-value"}',
      ],
      { script: ["credential-detail"] },
    );

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("extra_vars: ***");
    expect(run.stdout).not.toContain("hunter2-secret-value");
    expect(run.transport.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("ad-hoc launch resolves credential name before posting", async () => {
    const run = await runCli(
      [
        "ad-hoc",
        "launch",
        "5",
        "--credential",
        "prod-ssh",
        "--module-name",
        "ping",
        "--confirm",
      ],
      {
        script: [
          "credential-name-one",
          { status: 201, body: { id: 404, status: "pending" } },
        ],
      },
    );

    expect(run.exitCode).toBe(0);
    expect(run.transport.requests).toHaveLength(2);
    expect(run.transport.requests[0]).toMatchObject({
      method: "GET",
      route: "credentials/",
      query: { name: "prod-ssh" },
    });
    expect(run.transport.requests[1]).toMatchObject({
      method: "POST",
      route: "ad_hoc_commands/",
      body: {
        inventory: 5,
        credential: 101,
        module_name: "ping",
        module_args: "",
      },
    });
  });

  it("ad-hoc launch fails before any write when credential name is unknown", async () => {
    const run = await runCli(
      [
        "ad-hoc",
        "launch",
        "5",
        "--credential",
        "nonexistent-cred",
        "--module-name",
        "ping",
        "--confirm",
      ],
      {
        script: ["credential-name-none", "credential-name-none"],
      },
    );

    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain("code: NAME_NOT_FOUND");
    expect(run.transport.requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("ad-hoc launch rejects malformed --extra-vars, --verbosity, and --forks before any write", async () => {
    const badVars = await runCli(
      ["ad-hoc", "launch", "5", "--credential", "101", "--extra-vars", "not-json", "--confirm"],
      { script: [] },
    );
    expect(badVars.exitCode).toBe(2);
    expect(badVars.stdout).toContain("code: VALIDATION_ERROR");
    expect(badVars.transport.requests).toHaveLength(0);

    const badVerbosity = await runCli(
      ["ad-hoc", "launch", "5", "--credential", "101", "--verbosity", "9", "--confirm"],
      { script: [] },
    );
    expect(badVerbosity.exitCode).toBe(2);
    expect(badVerbosity.stdout).toContain("code: VALIDATION_ERROR");
    expect(badVerbosity.transport.requests).toHaveLength(0);

    const badForks = await runCli(
      ["ad-hoc", "launch", "5", "--credential", "101", "--forks", "-1", "--confirm"],
      { script: [] },
    );
    expect(badForks.exitCode).toBe(2);
    expect(badForks.stdout).toContain("code: VALIDATION_ERROR");
    expect(badForks.transport.requests).toHaveLength(0);
  });

  it("ad-hoc launch respects --dry-run even with --confirm and refuses writes under AWX_AXI_READ_ONLY=1", async () => {
    const dryRun = await runCli(
      ["ad-hoc", "launch", "5", "--credential", "101", "--become", "--confirm", "--dry-run"],
      { script: ["credential-detail"] },
    );
    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.stdout).toContain("dry_run:");
    expect(dryRun.stdout).toContain("become_enabled: true");
    expect(dryRun.transport.requests.every((r) => r.method === "GET")).toBe(true);

    const readOnly = await runCli(
      ["ad-hoc", "launch", "5", "--credential", "101", "--become", "--confirm"],
      { script: ["credential-detail"], env: { AWX_AXI_READ_ONLY: "1" } },
    );
    expect(readOnly.exitCode).toBe(1);
    expect(readOnly.stdout).toContain("code: READ_ONLY_VIOLATION");
    expect(readOnly.transport.requests.every((r) => r.method === "GET")).toBe(true);
  });
});
