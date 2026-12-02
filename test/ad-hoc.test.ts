import { describe, expect, it } from "vitest";

import { runCli } from "./support/run.js";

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

  it("ad-hoc launch surfaces AWX 400 when credential is omitted and required by controller", async () => {
    const run = await runCli(
      ["ad-hoc", "launch", "5", "--module-name", "win_service", "--module-args", "name=Spooler", "--confirm"],
      {
        script: [{ status: 400, body: { credential: ["This field cannot be blank."] } }],
      },
    );

    expect(run.exitCode).toBe(2);
    expect(run.stdout).toContain("credential: This field cannot be blank.");
    expect(run.transport.requests[0]).toMatchObject({
      method: "POST",
      route: "ad_hoc_commands/",
      body: { inventory: 5, module_name: "win_service", module_args: "name=Spooler" },
    });
  });

  it("ad-hoc launch sends credential, extra_vars, limit, become_enabled, verbosity, and forks", async () => {
    const run = await runCli(
      [
        "ad-hoc",
        "launch",
        "5",
        "--credential",
        "12",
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
        script: [{ status: 201, body: { id: 403, status: "pending" } }],
      },
    );

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("id: 403");
    expect(run.transport.requests).toHaveLength(1);
    expect(run.transport.requests[0]).toMatchObject({
      method: "POST",
      route: "ad_hoc_commands/",
      tag: "operational",
      body: {
        inventory: 5,
        credential: 12,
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
        "12",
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
      { script: [] },
    );

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("dry_run:");
    expect(run.stdout).toContain("credential: 12");
    expect(run.stdout).toContain("limit: web-01");
    expect(run.stdout).toContain('extra_vars: "{\\"env\\":\\"prod\\"}"');
    expect(run.stdout).toContain("become_enabled: true");
    expect(run.stdout).toContain("verbosity: 2");
    expect(run.stdout).toContain("forks: 10");
    expect(run.stdout).toContain("would_send: POST ad_hoc_commands/");
    expect(run.transport.requests).toHaveLength(0);
  });

  it("ad-hoc launch preview redacts sensitive keys inside extra_vars", async () => {
    const run = await runCli(
      [
        "ad-hoc",
        "launch",
        "5",
        "--credential",
        "12",
        "--extra-vars",
        '{"env":"prod","db_password":"hunter2-secret-value"}',
      ],
      { script: [] },
    );

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("extra_vars: ***");
    expect(run.stdout).not.toContain("hunter2-secret-value");
    expect(run.transport.requests).toHaveLength(0);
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
      ["ad-hoc", "launch", "5", "--credential", "12", "--extra-vars", "not-json", "--confirm"],
      { script: [] },
    );
    expect(badVars.exitCode).toBe(2);
    expect(badVars.stdout).toContain("code: VALIDATION_ERROR");
    expect(badVars.transport.requests).toHaveLength(0);

    const badVerbosity = await runCli(
      ["ad-hoc", "launch", "5", "--credential", "12", "--verbosity", "9", "--confirm"],
      { script: [] },
    );
    expect(badVerbosity.exitCode).toBe(2);
    expect(badVerbosity.stdout).toContain("code: VALIDATION_ERROR");
    expect(badVerbosity.transport.requests).toHaveLength(0);

    const badForks = await runCli(
      ["ad-hoc", "launch", "5", "--credential", "12", "--forks", "-1", "--confirm"],
      { script: [] },
    );
    expect(badForks.exitCode).toBe(2);
    expect(badForks.stdout).toContain("code: VALIDATION_ERROR");
    expect(badForks.transport.requests).toHaveLength(0);
  });

  it("ad-hoc launch respects --dry-run even with --confirm and refuses writes under AWX_AXI_READ_ONLY=1", async () => {
    const dryRun = await runCli(
      ["ad-hoc", "launch", "5", "--credential", "12", "--become", "--confirm", "--dry-run"],
      { script: [] },
    );
    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.stdout).toContain("dry_run:");
    expect(dryRun.stdout).toContain("become_enabled: true");
    expect(dryRun.transport.requests).toHaveLength(0);

    const readOnly = await runCli(
      ["ad-hoc", "launch", "5", "--credential", "12", "--become", "--confirm"],
      { script: [], env: { AWX_AXI_READ_ONLY: "1" } },
    );
    expect(readOnly.exitCode).toBe(1);
    expect(readOnly.stdout).toContain("code: READ_ONLY_VIOLATION");
    expect(readOnly.transport.requests).toHaveLength(0);
  });
});
