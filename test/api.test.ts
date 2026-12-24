import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runCli } from "./support/run.js";

async function withBody(body: string, run: (file: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "awx-axi-api-"));
  try {
    const file = join(dir, "body.json");
    writeFileSync(file, body, { mode: 0o600 });
    await run(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("api domain", () => {
  it("get reads the API root using a dot path", async () => {
    const run = await runCli(["api", "get", ".", "--query", "format=json"], {
      script: [{ status: 200, body: { jobs: "/api/v2/jobs/" } }],
    });
    expect(run.exitCode).toBe(0);
    expect(run.transport.requests).toEqual([{ method: "GET", route: ".", query: { format: "json" } }]);
    expect(run.stdout).toContain("/api/v2/jobs/");
  });

  it("get reads a base-relative path with its query and redacts sensitive keys", async () => {
    const run = await runCli(["api", "get", "jobs/1839/", "--query", "page_size=5&status=failed"], {
      script: [{ status: 200, body: { id: 1839, token: "abcdefghijkl", name: "deploy" } }],
    });

    expect(run.exitCode).toBe(0);
    expect(run.transport.requests).toEqual([
      { method: "GET", route: "jobs/1839/", query: { page_size: "5", status: "failed" } },
    ]);
    expect(run.stdout).toContain("status: 200");
    expect(run.stdout).toContain("name: deploy");
    expect(run.stdout).not.toContain("abcdefghijkl");
  });

  it("get maps a non-2xx response to its error code", async () => {
    const run = await runCli(["api", "get", "jobs/999999/"], { script: [{ status: 404, body: { detail: "Not found." } }] });

    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain("NOT_FOUND");
  });

  it.each([
    ["/api/v2/jobs/"],
    ["../admin/"],
    ["jobs/../../admin/"],
    ["./jobs/"],
    ["jobs/%2e%2e/admin/"],
    ["inventories/1//ad_hoc_commands/"],
    ["jobs/%2F1839/"],
    ["%2Fjobs/"],
    ["jobs/?page=2"],
    ["https://evil.example/"],
  ])("rejects the unsafe path %s before any request", async (path) => {
    const run = await runCli(["api", "get", path]);

    expect(run.exitCode).toBe(2);
    expect(run.transport.requests).toEqual([]);
  });

  it.each(["post", "put", "patch", "delete"])("%s rejects a dot path", async (verb) => {
    const run = await runCli(["api", verb, "."]);
    expect(run.exitCode).toBe(2);
    expect(run.transport.requests).toEqual([]);
  });

  it.each([
    ["post", "inventories/1//ad_hoc_commands/"],
    ["post", "job_templates/7//launch/"],
    ["post", "jobs/1839/%2Frelaunch/"],
    ["post", "bulk//job_launch/"],
    ["put", "hosts//7/"],
    ["patch", "hosts/7//"],
    ["delete", "hosts%2F%2F7/"],
  ])("%s rejects empty segments in %s before any request", async (verb, path) => {
    const run = await runCli(["api", verb, path]);
    expect(run.exitCode).toBe(2);
    expect(run.stdout).toContain("path contains an empty segment");
    expect(run.transport.requests).toEqual([]);
  });

  it.each([
    ["post", "POST", "hosts/", { name: "host1", inventory: 1 }, { status: 201, body: { id: 7, name: "host1", inventory: 1 } }],
    ["put", "PUT", "hosts/7/", { name: "host1", inventory: 1 }, { status: 200, body: { id: 7, name: "host1", inventory: 1 } }],
    ["patch", "PATCH", "hosts/7/", { enabled: false }, { status: 200, body: { id: 7, enabled: false } }],
    ["delete", "DELETE", "hosts/7/", undefined, { status: 204 }],
    ["post", "POST", "bulk/host_delete/", { hosts: [7] }, { status: 201, body: { hosts: { 7: "The host host1 was deleted" } } }],
    ["post", "POST", "credentials/", { name: "machine", credential_type: 1, organization: 1 }, {
      status: 201, body: { id: 3, name: "machine", credential_type: 1, organization: 1, inputs: {} },
    }],
    ["post", "POST", "job_templates/7/credentials/", { id: 3 }, { status: 204 }],
    ["post", "POST", "job_templates/7/launch/", undefined, { status: 201, body: { id: 1844, job: 1844, ignored_fields: {} } }],
    ["post", "POST", "ad_hoc_commands/", { inventory: 5, credential: 13, module_name: "ping" }, {
      status: 201, body: { id: 401, inventory: 5, credential: 13, module_name: "ping" },
    }],
    ["post", "POST", "users/3/roles/", { id: 5 }, { status: 204 }],
  ] as const)("%s sends %s %s immediately with no write gate, preview or confirmation", async (verb, method, path, body, response) => {
    const args = ["api", verb, path];
    const options = { env: {}, script: [response] };
    const check = async (argv: string[]) => {
      const run = await runCli(argv, options);
      expect(run.exitCode).toBe(0);
      expect(run.transport.requests).toEqual([{ method, route: path, query: {}, body, tag: "passthrough" }]);
      expect(run.stdout).toContain(`status: ${response.status}`);
      expect(run.stdout).not.toContain("dry_run");
    };
    if (body === undefined) await check(args);
    else await withBody(JSON.stringify(body), (file) => check([...args, "--body-file", file]));
  });

  it.each([["post", "hosts/"], ["put", "hosts/7/"], ["patch", "hosts/7/"], ["delete", "hosts/7/"]])(
    "%s is refused when AWX_AXI_READ_ONLY is explicitly set", async (verb, path) => {
      for (const value of ["1", "true"]) {
        const run = await runCli(["api", verb, path], { env: { AWX_AXI_READ_ONLY: value } });
        expect(run.exitCode).toBe(1);
        expect(run.stdout).toContain("READ_ONLY_VIOLATION");
        expect(run.transport.requests).toEqual([]);
      }
    },
  );

  it("sends a write when AWX_AXI_READ_ONLY is explicitly false", async () => {
    const run = await runCli(["api", "delete", "hosts/7/"], { env: { AWX_AXI_READ_ONLY: "0" }, script: [{ status: 204 }] });
    expect(run.exitCode).toBe(0);
    expect(run.transport.requests).toMatchObject([{ method: "DELETE", route: "hosts/7/" }]);
  });

  it.each(["--confirm", "--dry-run"])("rejects the retired %s flag before any request", async (flag) => {
    const run = await runCli(["api", "post", "jobs/1/cancel/", flag]);

    expect(run.exitCode).toBe(2);
    expect(run.transport.requests).toEqual([]);
  });

  it("post reads the body from a private file and rejects a group-readable one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "awx-axi-api-"));
    try {
      const file = join(dir, "body.json");
      writeFileSync(file, '{"name":"from-file","organization":1}');
      chmodSync(file, 0o600);
      const ok = await runCli(["api", "post", "labels/", "--body-file", file], {
        script: [{ status: 201, body: { id: 7, name: "from-file", organization: 1 } }],
      });
      expect(ok.transport.requests[0]?.body).toEqual({ name: "from-file", organization: 1 });

      chmodSync(file, 0o644);
      const insecure = await runCli(["api", "post", "labels/", "--body-file", file]);
      expect(insecure.exitCode).toBe(1);
      expect(insecure.stdout).toContain("CONFIG_INSECURE");
      expect(insecure.transport.requests).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["post", "put", "patch"])("%s rejects inline bodies", async (verb) => {
    const run = await runCli(["api", verb, "labels/", "--body", "{}"]);
    expect(run.exitCode).toBe(2);
    expect(run.transport.requests).toEqual([]);
  });

  it("delete takes no body", async () => {
    const run = await runCli(["api", "delete", "hosts/7/", "--body", "{}"]);

    expect(run.exitCode).toBe(2);
  });

  it.each([
    ["job_templates/1/launch/", { credential_passwords: { ssh_password: "sensitive-value" } }],
    ["job_templates/1/launch/", { ssh_password: "sensitive-value" }],
    ["jobs/1843/relaunch/", { credential_passwords: { ssh_password: "sensitive-value" } }],
    ["jobs/1843/relaunch/", { ssh_key_unlock: "sensitive-value" }],
    ["jobs/1843/relaunch/", { become_password: "sensitive-value" }],
    ["jobs/1843/relaunch/", { vault_password: "sensitive-value" }],
    ["jobs/1843/relaunch/", { "vault_password.prod": "sensitive-value" }],
    ["controller/v2/jobs/1843/relaunch/", { ssh_password: "sensitive-value" }],
  ] as const)("requires a private file and refuses when credential passwords are switched off, for %s with %j", async (path, body) => {
    await withBody(JSON.stringify(body), async (file) => {
      const args = ["api", "post", path, "--body-file", file];
      const refused = await runCli(args, { env: { AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS: "0" } });
      expect(refused.exitCode).toBe(2);
      expect(refused.stdout).toContain("LAUNCH_INPUT_REQUIRED");
      expect(refused.transport.requests).toEqual([]);

      const allowed = await runCli(args, {
        env: {},
        script: [{ status: 201, body: { id: 1844, job: 1844, description: "sensitive-value" } }],
      });
      expect(allowed.exitCode).toBe(0);
      expect(allowed.transport.requests).toMatchObject([
        { method: "POST", route: path, body },
      ]);
      expect(allowed.stdout).toContain("description: ***");
      expect(allowed.stdout).not.toContain("sensitive-value");
    });
  });

  it.each(["ad_hoc_commands/401/relaunch/", "controller/v2/ad_hoc_commands/401/relaunch/"])(
    "refuses credential passwords for POST to %s only when switched off", async (path) => {
      const body = { ssh_password: "sensitive-value" };
      await withBody(JSON.stringify(body), async (file) => {
        const args = ["api", "post", path, "--body-file", file];
        const refused = await runCli(args, { env: { AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS: "0" } });
        expect(refused.exitCode).toBe(2);
        expect(refused.stdout).toContain("LAUNCH_INPUT_REQUIRED");
        expect(refused.transport.requests).toEqual([]);

        const allowed = await runCli(args, {
          env: {},
          script: [{ status: 201, body: { id: 402, ad_hoc_command: 402, inventory: 5, credential: 12, module_name: "ping" } }],
        });
        expect(allowed.exitCode).toBe(0);
        expect(allowed.transport.requests).toMatchObject([{ method: "POST", route: path, body }]);
        expect(allowed.stdout).toContain("id: 402");
      });
    },
  );

  it.each(["workflow_jobs/42/relaunch/", "controller/v2/workflow_jobs/42/relaunch/"])(
    "forwards POST to %s without password opt-in", async (path) => {
      const body = { credential_passwords: { ssh_password: "sensitive-value" } };
      await withBody(JSON.stringify(body), async (file) => {
        const run = await runCli(["api", "post", path, "--body-file", file], {
          script: [{ status: 201, body: { id: 43, type: "workflow_job", status: "pending" } }],
        });
        expect(run.exitCode).toBe(0);
        expect(run.transport.requests).toMatchObject([{ method: "POST", route: path, body }]);
        expect(run.stdout).toContain("id: 43");
      });
    },
  );

  it.each([
    ["ad_hoc_commands/", { inventory: 5, credential: 12, ssh_password: "ad-hoc-secret" }],
    ["inventories/5/ad_hoc_commands/", { credential: 12, ssh_password: "ad-hoc-secret" }],
    ["groups/6/ad_hoc_commands/", { credential: 12, ssh_password: "ad-hoc-secret" }],
    ["hosts/7/ad_hoc_commands/", { credential: 12, ssh_password: "ad-hoc-secret" }],
    ["controller/v2/ad_hoc_commands/", { inventory: 5, credential: 12, ssh_password: "ad-hoc-secret" }],
    ["controller/v2/inventories/5/ad_hoc_commands/", { credential: 12, ssh_password: "ad-hoc-secret" }],
    ["controller/v2/groups/6/ad_hoc_commands/", { credential: 12, ssh_password: "ad-hoc-secret" }],
    ["controller/v2/hosts/7/ad_hoc_commands/", { credential: 12, ssh_password: "ad-hoc-secret" }],
    ["inventories/prod++Default/ad_hoc_commands/", { credential: 12, ssh_password: "ad-hoc-secret" }],
    ["groups/west++prod++Default/ad_hoc_commands/", { credential: 12, ssh_password: "ad-hoc-secret" }],
    ["hosts/web++prod++Default/ad_hoc_commands/", { credential: 12, ssh_password: "ad-hoc-secret" }],
  ] as const)("refuses credential passwords for POST to %s only when switched off", async (path, inputs) => {
    const body = { ...inputs, module_name: "ping" };
    await withBody(JSON.stringify(body), async (file) => {
      const args = ["api", "post", path, "--body-file", file];
      const mount = path.startsWith("controller/") ? { AWX_AXI_API_BASE_PATH: "/api/" } : {};
      const refused = await runCli(args, { env: { ...mount, AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS: "false" } });
      expect(refused.exitCode).toBe(2);
      expect(refused.stdout).toContain("LAUNCH_INPUT_REQUIRED");
      expect(refused.transport.requests).toEqual([]);

      const allowed = await runCli(args, {
        env: mount,
        script: [{ status: 201, body: { id: 401, inventory: 5, credential: body.credential, module_name: "ping" } }],
      });
      expect(allowed.exitCode).toBe(0);
      expect(allowed.transport.requests).toMatchObject([{ method: "POST", route: path, body }]);
      expect(allowed.stdout).toContain("id: 401");
    });
  });

  it("forwards nested ad hoc passwords without a setting and surfaces AWX's missing password error", async () => {
    const body = {
      inventory: 5, credential: 12, module_name: "ping",
      credential_passwords: { ssh_password: "ad-hoc-secret" },
    };
    await withBody(JSON.stringify(body), async (file) => {
      const args = ["api", "post", "ad_hoc_commands/", "--body-file", file];
      const refused = await runCli(args, { env: { AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS: "0" } });
      expect(refused.exitCode).toBe(2);
      expect(refused.stdout).toContain("LAUNCH_INPUT_REQUIRED");
      expect(refused.transport.requests).toEqual([]);

      const allowed = await runCli(args, {
        env: {},
        script: [{ status: 400, body: { passwords_needed_to_start: ["ssh_password"] } }],
      });
      expect(allowed.transport.requests).toMatchObject([{ method: "POST", route: "ad_hoc_commands/", body }]);
      expect(allowed.exitCode).toBe(2);
      expect(allowed.stdout).toContain("passwords_needed_to_start: ***");
    });
  });

  it.each(["organizations/5/ad_hoc_commands/", "groups/west/ad_hoc_commands/"])(
    "leaves unsupported ad hoc collection path %s to the controller", async (path) => {
      const body = { credential: 12, module_name: "ping", ssh_password: "ad-hoc-secret" };
      await withBody(JSON.stringify(body), async (file) => {
        const run = await runCli(["api", "post", path, "--body-file", file], {
          script: [{ status: 404, body: { detail: "Not found." } }],
        });
        expect(run.transport.requests).toMatchObject([{ method: "POST", route: path, body }]);
        expect(run.exitCode).toBe(1);
        expect(run.stdout).toContain("NOT_FOUND");
      });
    },
  );

  it("masks custom credential inputs in controller responses", async () => {
    const body = { name: "custom", organization: 1, credential_type: 42, inputs: { custom_field: "sensitive-value" } };
    await withBody(JSON.stringify(body), async (file) => {
      const run = await runCli(["api", "post", "credentials/", "--body-file", file], {
        script: [{ status: 201, body: { id: 7, ...body } }],
      });
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("inputs: ***");
      expect(run.stdout).not.toContain("sensitive-value");
    });
  });

  it.each(["bulk/job_launch/", "Bulk/Job_Launch", "v2/bulk/job_launch/", "v2/%62ulk/job_launch/"])("sends POST %s with a bulk launch warning", async (path) => {
    await withBody('{"jobs":[{"unified_job_template":7},{"unified_job_template":8}]}', async (file) => {
      const run = await runCli(["api", "post", path, "--body-file", file], { script: [{ status: 201, body: { id: 90, type: "workflow_job" } }] });
      expect(run.exitCode).toBe(0);
      expect(run.transport.requests).toEqual([{ method: "POST", route: path, query: {}, body: { jobs: [{ unified_job_template: 7 }, { unified_job_template: 8 }] }, tag: "passthrough" }]);
      expect(run.stdout).toContain("status: 201");
      expect(run.stdout).toContain("starts every listed job at once inside one workflow job");
    });
  });

  it("passes on the controller's refusal of a bulk launch", async () => {
    await withBody('{"jobs":[{"unified_job_template":7}]}', async (file) => {
      const run = await runCli(["api", "post", "bulk/job_launch/", "--body-file", file], { script: [{ status: 403, body: { detail: "You do not have permission to perform this action." } }] });
      expect(run.exitCode).toBe(1);
      expect(run.transport.requests).toHaveLength(1);
      expect(run.stdout).toContain("You do not have permission to perform this action.");
    });
  });

  it("refuses a bulk launch in read-only mode and credential passwords inside bulk jobs when switched off", async () => {
    await withBody('{"jobs":[{"unified_job_template":7}]}', async (file) => {
      const run = await runCli(["api", "post", "bulk/job_launch/", "--body-file", file], { env: { AWX_AXI_READ_ONLY: "1" } });
      expect(run.stdout).toContain("READ_ONLY_VIOLATION");
      expect(run.transport.requests).toEqual([]);
    });
    await withBody('{"jobs":[{"unified_job_template":7,"credential_passwords":{"ssh_password":"hunter2"}}]}', async (file) => {
      const run = await runCli(["api", "post", "bulk/job_launch/", "--body-file", file], { env: { AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS: "0" } });
      expect(run.stdout).toContain("LAUNCH_INPUT_REQUIRED");
      expect(run.transport.requests).toEqual([]);
    });
  });

  it.each([
    ["JSON", '{"extra_vars":"{\\"password\\":\\"hunter2\\"}"}'],
    ["YAML", '{"extra_vars":"password: hunter2\\nenv: prod"}'],
  ])("masks serialized %s extra_vars secrets in controller responses", async (_format, body) => {
    await withBody(body, async (file) => {
      const run = await runCli(["api", "post", "job_templates/7/launch/", "--body-file", file], { script: [{ status: 400, body: { detail: "hunter2" } }] });
      expect(run.exitCode).toBe(2);
      expect(run.stdout).toContain("job_templates/7/launch/: ***");
      expect(run.stdout).not.toContain("hunter2");
    });
  });

  it("keeps non-secret serialized extra_vars visible in controller responses", async () => {
    await withBody('{"extra_vars":"{\\"env\\":\\"prod\\"}"}', async (file) => {
      const run = await runCli(["api", "post", "job_templates/7/launch/", "--body-file", file], { script: [{ status: 201, body: { extra_vars: '{"env":"prod"}' } }] });
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain("prod");
    });
  });

  it.each([
    ["post", "POST", "job_templates/"],
    ["put", "PUT", "job_templates/7/"],
    ["patch", "PATCH", "job_templates/7/"],
  ])("masks malformed serialized extra_vars in %s validation errors", async (verb, method, path) => {
    const extraVars = "{password: hunter2";
    await withBody(JSON.stringify({ extra_vars: extraVars }), async (file) => {
      const failure = await runCli(["api", verb, path, "--body-file", file], {
        script: [{
          status: 400,
          body: {
            extra_vars: [
              "Cannot parse as JSON (error: Expecting property name enclosed in double quotes) or YAML " +
                `(error: while parsing a flow mapping\n    ${extraVars}\nexpected '}' but got end of stream).`,
            ],
          },
        }],
      });
      expect(failure.exitCode).toBe(2);
      expect(failure.transport.requests).toMatchObject([{ method, route: path, body: { extra_vars: extraVars } }]);
      expect(failure.stdout).toContain("extra_vars: Cannot parse as JSON");
      expect(failure.stdout).toContain("***");
      expect(failure.stdout).not.toContain("hunter2");
    });
  });

  it("masks credential inputs with unrecognized field names in GET collections and write responses", async () => {
    const body = { name: "machine", organization: 1, credential_type: 1, inputs: { username: "svc-account" } };
    const credential = { id: 1, ...body };
    const read = await runCli(["api", "get", "workflow_job_template_nodes/1/credentials/"], {
      script: [{ status: 200, body: { count: 1, results: [credential] } }],
    });
    await withBody(JSON.stringify(body), async (file) => {
      const write = await runCli(["api", "post", "credentials/", "--body-file", file], { script: [{ status: 201, body: credential }] });
      expect(write.exitCode).toBe(0);
      expect(write.stdout).toContain("inputs: ***");
      expect(write.stdout).not.toContain("svc-account");
    });
    expect(read.exitCode).toBe(0);
    expect(read.stdout).toContain("***");
    expect(read.stdout).not.toContain("svc-account");
  });

  it("keeps inputs visible on resources that are not credentials", async () => {
    const run = await runCli(["api", "get", "credential_types/1/"], {
      script: [{ status: 200, body: { id: 1, kind: "cloud", inputs: { fields: [{ id: "host" }] } } }],
    });
    expect(run.stdout).toContain("host");
  });

  it.each([
    ['{"inputs":{"custom_field":"abc123"}}', "abc123"],
    ['{"credential_passwords":{"ssh":"xyz456"}}', "xyz456"],
    ['{"notification_configuration":{"headers":{"Authorization":"short"}}}', "short"],
    ['{"headers":{"Proxy-Authorization":"brief"}}', "brief"],
    ['{"password":"abc123"}', "abc123"],
    ['{"nested":{"access_token":"tiny"}}', "tiny"],
    ['{"api_key":"key123"}', "key123"],
  ])("masks sensitive body values in responses: %s", async (fields, secret) => {
    const body = { name: "test", organization: 1, credential_type: 42, description: secret, ...JSON.parse(fields) };
    await withBody(JSON.stringify(body), async (file) => {
      const args = ["api", "post", "credentials/", "--body-file", file];
      const success = await runCli(args, {
        script: [{ status: 201, body: { id: 1, name: body.name, credential_type: 42, description: secret } }],
      });
      expect(success.stdout).not.toContain(secret);
      expect(success.exitCode).toBe(0);
      expect(success.stdout).toContain("description: ***");
    });
    await withBody(JSON.stringify({ ...JSON.parse(fields), inventory: 5, credential: 13, module_name: secret }), async (file) => {
      const failure = await runCli(["api", "post", "ad_hoc_commands/", "--body-file", file], {
        env: {},
        script: [{ status: 400, body: { module_name: [`"${secret}" is not a valid choice.`] } }],
      });
      expect(failure.stdout).not.toContain(secret);
      expect(failure.exitCode).toBe(2);
      expect(failure.stdout).toContain("is not a valid choice.");
      expect(failure.stdout).toContain("***");
    });
  });

  it("masks a private notification body in errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "awx-axi-api-"));
    try {
      const file = join(dir, "body.json");
      writeFileSync(file, '{"notification_configuration":{"headers":{"Authorization":"abc123"}}}', { mode: 0o600 });
      const failure = await runCli(["api", "post", "notification_templates/", "--body-file", file], { script: [{ status: 400, body: { detail: "abc123" } }] });
      expect(failure.stdout).not.toContain("abc123");
      expect(failure.exitCode).toBe(2);
      expect(failure.stdout).toContain("notification_templates/: ***");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    { headers: { Authorization: "stored-header" } },
    { results: [{ headers: { "Proxy-Authorization": "stored-header" } }] },
  ])("redacts stored authorization headers from GET responses", async (body) => {
    const run = await runCli(["api", "get", "notification_templates/"], { script: [{ status: 200, body }] });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).not.toContain("stored-header");
    expect(run.stdout).toContain("***");
  });

  it("redacts stored authorization headers from write responses", async () => {
    const changes = { name: "renamed-webhook" };
    const body = {
      id: 1, ...changes, organization: 1, notification_type: "webhook",
      notification_configuration: {
        url: "https://example.test", http_method: "POST", disable_ssl_verification: false,
        headers: { Authorization: "stored-header" },
      },
    };
    await withBody(JSON.stringify(changes), async (file) => {
      const run = await runCli(["api", "patch", "notification_templates/1/", "--body-file", file], {
        script: [{ status: 200, body }],
      });
      expect(run.exitCode).toBe(0);
      expect(run.transport.requests).toMatchObject([{ method: "PATCH", route: "notification_templates/1/", body: changes }]);
      expect(run.stdout).toContain("name: renamed-webhook");
      expect(run.stdout).not.toContain("stored-header");
      expect(run.stdout).toContain("notification_configuration: ***");
    });
  });

  it("preserves error details and response keys containing short secrets", async () => {
    const body = { name: "enabled", description: "e", credential_type: 1, organization: 1, inputs: { password: "e" } };
    await withBody(JSON.stringify(body), async (file) => {
      const args = ["api", "post", "credentials/", "--body-file", file];
      const failure = await runCli(args, { script: [{ status: 403, body: { detail: "You do not have permission to perform this action." } }] });
      const success = await runCli(args, { script: [{ status: 201, body: { id: 1, ...body, inputs: { password: "$encrypted$" } } }] });
      expect(failure.exitCode).toBe(1);
      expect(failure.stdout).toContain("You do not have permission to perform this action.");
      expect(success.exitCode).toBe(0);
      expect(success.stdout).toContain("name: enabled");
      expect(success.stdout).toContain("description: ***");
    });
  });

  it("preserves repeated query values and reads text", async () => {
    const run = await runCli(["api", "get", "jobs/1/stdout/", "--query", "format=txt&chain__name=a&chain__name=b"], { script: [{ status: 200, body: "hello world" }] });
    expect(run.transport.requests[0]?.query).toEqual({ format: "txt", chain__name: ["a", "b"] });
    expect(run.stdout).toContain("hello world");
  });

  it("write maps a non-2xx response to its error code", async () => {
    const run = await runCli(["api", "post", "labels/"], {
      script: [{ status: 403, body: { detail: "You do not have permission." } }],
    });

    expect(run.exitCode).toBe(1);
    expect(run.stdout).toContain("FORBIDDEN");
  });
});
