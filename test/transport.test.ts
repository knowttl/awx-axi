import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { PrivateFiles } from "../src/core/private-file.js";

import {
  HttpTransport,
  RecordedTransport,
  interpretText,
} from "../src/core/transport.js";
import { assertNoCountDisabled } from "../src/core/paginate.js";
import { formatError } from "../src/core/errors.js";
import { exchange, fixtureFetch, loadFixture } from "./support/fixtures.js";

const BASE = "https://awx.example.com";

describe("invalid successful responses", () => {
  it.each(["get", "post", "put", "patch", "delete"] as const)("rejects a non-JSON 2xx from %s without exposing its body", async (method) => {
    const { transport: http } = transport(["login-page"]);
    const error = await http[method]("jobs/1/").catch((error: unknown) => error);
    expect(formatError(error)).toEqual({
      exitCode: 1,
      output: "error: the controller returned a non-JSON response\ncode: INVALID_RESPONSE\nstatus: 200\ncontentType: text/plain\nshape[1]{path,type}:\n  $,string\nshapeTruncated: false\n",
    });
  });

  it.each([null, {}, { results: "synthetic-private-response" }])("rejects an invalid list envelope %j", async (body) => {
    const http = new RecordedTransport([{ status: 200, body }]);
    await expect(http.getPaged("jobs/", {}, 20)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("preserves a valid empty collection", async () => {
    const { transport: http } = transport(["home-empty"]);
    await expect(http.getPaged("jobs/", {}, 20)).resolves.toMatchObject({ rows: [], count: 0 });
  });

  it("refuses an HTML page served in place of stdout", async () => {
    const { transport: http } = transport(["login-page"]);
    await expect(http.getText("jobs/1/stdout/")).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});

const journals: string[] = [];
afterEach(() => journals.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })));

describe("mutation journal failures", () => {
  it.each(["post", "put", "patch", "delete"] as const)("keeps both journal entries for overlapping %s operations", async (method) => {
    const directory = mkdtempSync(join(tmpdir(), "awx-journal-"));
    journals.push(directory);
    const path = join(directory, "writes.log");
    const fixture = fixtureFetch(["job-detail-terminal", "job-detail-terminal"]);
    const pending: (() => void)[] = [];
    const http = new HttpTransport({ baseUrl: BASE, apiBasePath: "/api/v2/", readOnly: false,
      env: { AWX_AXI_WRITE_LOG: path, AWX_AXI_ALLOW_CONFIG_WRITES: "1", AWX_AXI_ALLOW_DELETES: "1" },
      fetch: async (url, init) => {
        await new Promise<void>((resolve) => pending.push(resolve));
        return fixture.fetch(url, init);
      } });
    const first = http[method]("jobs/1/");
    const second = http[method]("jobs/2/");
    pending[0]!();
    await first;
    pending[1]!();
    await second;
    const entries = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown);
    expect(entries).toEqual([
      { at: expect.any(String), method: method.toUpperCase(), status: 200 },
      { at: expect.any(String), method: method.toUpperCase(), status: 200 },
    ]);
  });

  it.each(["post", "put", "patch", "delete"] as const)("refuses %s before sending when the journal is insecure", async (method) => {
    const directory = mkdtempSync(join(tmpdir(), "awx-journal-"));
    journals.push(directory);
    const path = join(directory, "writes.log");
    new PrivateFiles().write(path, "");
    chmodSync(path, 0o640);
    const { fetch, calls } = fixtureFetch([]);
    const http = new HttpTransport({ baseUrl: BASE, apiBasePath: "/api/v2/", readOnly: false, fetch,
      env: { AWX_AXI_WRITE_LOG: path, AWX_AXI_ALLOW_CONFIG_WRITES: "1", AWX_AXI_ALLOW_DELETES: "1" } });
    await expect(http[method]("jobs/1/")).rejects.toMatchObject({ code: "CONFIG_INSECURE" });
    expect(calls).toHaveLength(0);
  });

  it.each(["post", "put", "patch", "delete"] as const)("preserves %s response when journal writing fails after sending", async (method) => {
    const directory = mkdtempSync(join(tmpdir(), "awx-journal-"));
    journals.push(directory);
    const path = join(directory, "writes.log");
    const fixture = fixtureFetch(["job-detail-terminal"]);
    const http = new HttpTransport({ baseUrl: BASE, apiBasePath: "/api/v2/", readOnly: false,
      env: { AWX_AXI_WRITE_LOG: path, AWX_AXI_ALLOW_CONFIG_WRITES: "1", AWX_AXI_ALLOW_DELETES: "1" },
      fetch: async (url, init) => {
        const response = await fixture.fetch(url, init);
        rmSync(path);
        mkdirSync(path);
        return response;
      } });
    const result = await http[method]("jobs/1/");
    expect(result.status).toBe(200);
    expect(result.body).toEqual(loadFixture("job-detail-terminal").body);
    expect(fixture.calls).toHaveLength(1);
  });
});

describe("passthrough writes", () => {
  const mutations = [
    ["post", "POST", "hosts/", { name: "host1", inventory: 1 }, { status: 201, body: { id: 7, name: "host1", inventory: 1 } }],
    ["put", "PUT", "hosts/7/", { name: "host1", inventory: 1 }, { status: 200, body: { id: 7, name: "host1", inventory: 1 } }],
    ["patch", "PATCH", "hosts/7/", { enabled: false }, { status: 200, body: { id: 7, enabled: false } }],
    ["delete", "DELETE", "hosts/7/", undefined, { status: 204 }],
  ] as const;
  const send = (http: HttpTransport, method: typeof mutations[number][0], route: string, body: unknown) =>
    method === "delete" ? http.delete(route, "passthrough") : http[method](route, body, "passthrough");

  it.each(mutations)("sends %s without write gates and without touching an insecure journal", async (method, verb, route, body, response) => {
    const directory = mkdtempSync(join(tmpdir(), "awx-journal-"));
    journals.push(directory);
    const path = join(directory, "writes.log");
    new PrivateFiles().write(path, "");
    chmodSync(path, 0o640);
    const { fetch, calls } = fixtureFetch([response]);
    const http = new HttpTransport({ baseUrl: BASE, apiBasePath: "/api/v2/", readOnly: false, fetch, env: { AWX_AXI_WRITE_LOG: path } });
    const result = await send(http, method, route, body);
    expect(result.status).toBe(response.status);
    expect(calls.map((call) => [call.method, call.url.href, call.body])).toEqual([
      [verb, `${BASE}/api/v2/${route}`, body === undefined ? undefined : JSON.stringify(body)],
    ]);
    expect(readFileSync(path, "utf8")).toBe("");
  });

  it.each(mutations)("refuses %s when AWX_AXI_READ_ONLY is set", async (method, _verb, route, body) => {
    const { fetch, calls } = fixtureFetch([]);
    const http = new HttpTransport({ baseUrl: BASE, apiBasePath: "/api/v2/", readOnly: true, fetch, env: { AWX_AXI_READ_ONLY: "1" } });
    await expect(send(http, method, route, body)).rejects.toMatchObject({ code: "READ_ONLY_VIOLATION" });
    expect(calls).toHaveLength(0);
  });
});

function transport(
  fixtures: readonly string[],
  options: { readOnly?: boolean; apiBasePath?: string } = {},
): { transport: HttpTransport; calls: ReturnType<typeof fixtureFetch>["calls"] } {
  const { fetch, calls } = fixtureFetch(fixtures);
  return {
    transport: new HttpTransport({
      baseUrl: BASE,
      apiBasePath: options.apiBasePath ?? "/api/v2/",
      authorization: "Bearer test",
      readOnly: options.readOnly ?? false,
      fetch,
    }),
    calls,
  };
}

describe("getPaged (design.md §4.3 cases 1-3)", () => {
  it("rejects cross-origin pagination links before sending an authorization header", async () => {
    const { transport: http, calls } = transport([]);
    await expect(http.get("https://other.example.com/api/v2/jobs/")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(calls).toHaveLength(0);
  });
  it("follows the envelope's next link rather than inferring page boundaries", async () => {
    const { transport: http, calls } = transport([
      "unified-jobs-page-1",
      "unified-jobs-page-2",
      "unified-jobs-page-3",
    ]);

    const result = await http.getPaged("unified_jobs/", { type: "job" }, 450);

    // The client asked for 450 rows in one page; AWX capped page_size at 200
    // and said so only through the next link, so three reads are required.
    expect(calls).toHaveLength(3);
    expect(calls[0]?.url.searchParams.get("page_size")).toBe("450");
    expect(calls[1]?.url.searchParams.get("page_size")).toBe("200");
    expect(calls[1]?.url.searchParams.get("page")).toBe("2");
    expect(result.rows).toHaveLength(450);
    expect(result.count).toBe(512);
    // The base-relative route landed under the API base path, and AWX's own
    // next link - an absolute path - still resolved to the same collection.
    expect(calls[0]?.url.pathname).toBe("/api/v2/unified_jobs/");
    expect(calls[2]?.url.pathname).toBe("/api/v2/unified_jobs/");
  });

  it("walks pages under an AWX_AXI_API_BASE_PATH override too (§4.2)", async () => {
    const { transport: http, calls } = transport(
      ["unified-jobs-page-1", "unified-jobs-page-2"],
      { apiBasePath: "/api/controller/v2/" },
    );

    const result = await http.getPaged("unified_jobs/", {}, 400);

    // The first route was composed with the override; the second came from the
    // envelope's own link, which is followed as given rather than rebuilt.
    expect(calls[0]?.url.pathname).toBe("/api/controller/v2/unified_jobs/");
    expect(calls[1]?.url.pathname).toBe("/api/v2/unified_jobs/");
    expect(calls[1]?.url.searchParams.get("page")).toBe("2");
    expect(result.rows).toHaveLength(400);
  });

  it("reports the server's own count, never one inferred from the rows", async () => {
    const { transport: http } = transport(["unified-jobs-page-1"]);

    const result = await http.getPaged("unified_jobs/", {}, 200);

    expect(result.rows).toHaveLength(200);
    expect(result.count).toBe(512);
  });

  it("never sends count_disabled", async () => {
    const { transport: http, calls } = transport([
      "unified-jobs-page-1",
      "unified-jobs-page-2",
      "unified-jobs-page-3",
    ]);

    await http.getPaged("unified_jobs/", { type: "job" }, 450);

    for (const call of calls) {
      expect(call.url.search).not.toContain("count_disabled");
    }
  });

  it("refuses a caller that tries to send count_disabled", () => {
    expect(() => assertNoCountDisabled({ count_disabled: true })).toThrow(
      /count_disabled is never sent/,
    );
  });

  it("sends page_size and never limit, so an event list keeps its count", async () => {
    const { transport: http, calls } = transport(["job-events-page"]);

    const result = await http.getPaged(
      "jobs/1839/job_events/",
      { failed: true },
      50,
    );

    expect(calls[0]?.url.searchParams.get("page_size")).toBe("50");
    expect(calls[0]?.url.searchParams.has("limit")).toBe(false);
    expect(result.count).toBe(231);
  });
});

describe("getText (design.md §4.3 case 4)", () => {
  it("surfaces the oversized-output apology as a typed condition, not as content", async () => {
    const { transport: http } = transport(["stdout-too-large"]);

    const text = await http.getText("jobs/1839/stdout/", {
      format: "json",
      start_line: 0,
    });

    // The controller answered 200, which is exactly the trap.
    expect(text.status).toBe(200);
    expect(text.tooLarge).toBe(true);
    expect(text.sizeBytes).toBe(3_355_443);
    expect(text.displayLimitBytes).toBe(1_048_576);
    // The apology never survives as content, so it cannot be printed as output.
    expect(text.content).toBe("");
    expect(text.absoluteEnd).toBe(1);
  });

  it("passes an ordinary ranged read through untouched", async () => {
    const { transport: http } = transport(["stdout-ranged"]);

    const text = await http.getText("project_updates/1846/stdout/");

    expect(text.tooLarge).toBe(false);
    expect(text.rangeStart).toBe(4013);
    expect(text.absoluteEnd).toBe(4212);
    expect(text.content).toContain("PLAY RECAP");
  });

  it("recognizes the apology whatever range the caller asked for", () => {
    const fixture = loadFixture("stdout-too-large");

    const text = interpretText({
      status: fixture.status,
      headers: new Headers(),
      body: fixture.body,
    });

    expect(text.tooLarge).toBe(true);
  });
});

describe("status codes (design.md §3.2)", () => {
  it("preserves a 405 on the response rather than throwing", async () => {
    const { transport: http } = transport(["cancel-405"]);

    const response = await http.post("jobs/1839/cancel/");

    expect(response.status).toBe(405);
  });

  it("preserves a 403 body for translation rather than swallowing it", async () => {
    const { transport: http } = transport(["error-detail"]);

    const response = await http.get("job_templates/12/");

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      detail: "You do not have permission to perform this action.",
    });
  });
});

describe("the read-only boundary (design.md §6.5)", () => {
  it("refuses a POST and issues nothing at all", async () => {
    const { transport: http, calls } = transport(["launch-201-ignored-fields"], {
      readOnly: true,
    });

    await expect(
      http.post("job_templates/12/launch/", { limit: "db-02" }),
    ).rejects.toMatchObject({
      code: "READ_ONLY_VIOLATION",
      message: expect.stringContaining("POST job_templates/12/launch/"),
    });

    // The proof is here, not in the thrown error: nothing reached the wire.
    expect(calls).toHaveLength(0);
  });

  it("still allows reads while the boundary is in force", async () => {
    const { transport: http, calls } = transport(["job-detail-terminal"], {
      readOnly: true,
    });

    const response = await http.get("jobs/1839/");

    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("refuses on the recorded transport too, and records no request", async () => {
    const recorded = new RecordedTransport([exchange("cancel-405")], {
      readOnly: true,
    });

    await expect(
      recorded.post("jobs/1841/cancel/"),
    ).rejects.toMatchObject({ code: "READ_ONLY_VIOLATION" });
    expect(recorded.requests).toHaveLength(0);
  });
});

describe("network failures (design.md §9.1)", () => {
  it("maps a refused connection to CONTROLLER_UNREACHABLE", async () => {
    const http = new HttpTransport({
      baseUrl: BASE,
      apiBasePath: "/api/v2/",
      readOnly: false,
      fetch: () =>
        Promise.reject(
          Object.assign(new TypeError("fetch failed"), {
            cause: Object.assign(new Error("connect ECONNREFUSED"), {
              code: "ECONNREFUSED",
            }),
          }),
        ),
    });

    await expect(http.get("ping/")).rejects.toMatchObject({
      code: "CONTROLLER_UNREACHABLE",
    });
  });

  it("maps a certificate failure to TLS_UNTRUSTED", async () => {
    const http = new HttpTransport({
      baseUrl: BASE,
      apiBasePath: "/api/v2/",
      readOnly: false,
      fetch: () =>
        Promise.reject(
          Object.assign(new TypeError("fetch failed"), {
            cause: Object.assign(new Error("self signed certificate"), {
              code: "DEPTH_ZERO_SELF_SIGNED_CERT",
            }),
          }),
        ),
    });

    await expect(http.get("ping/")).rejects.toMatchObject({
      code: "TLS_UNTRUSTED",
    });
  });
});
