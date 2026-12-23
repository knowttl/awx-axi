import { execFileSync, fork, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as ts from "typescript";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { PrivateFiles } from "../src/core/private-file.js";
import { configPath, credentialsPath, loadCredentials, writeLogPath, type Env } from "../src/core/profiles.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "awx-state-concurrency-"));
const compiled = join(temporary, "compiled");
const files = new PrivateFiles();

beforeAll(() => {
  const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  ts.createProgram([
    join(root, "src/commands/auth.ts"), join(root, "src/core/transport.ts"),
  ], { ...parsed.options, outDir: compiled }).emit();
  files.write(join(compiled, "package.json"), JSON.stringify({ type: "module" }));
  symlinkSync(join(root, "node_modules"), join(compiled, "node_modules"), "junction");
});
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

function environment(): Env {
  const home = mkdtempSync(join(temporary, "home-"));
  return {
    HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_STATE_HOME: join(home, "state"),
    XDG_CACHE_HOME: join(home, "cache"), APPDATA: join(home, "appdata"), LOCALAPPDATA: join(home, "localappdata"),
    AWX_AXI_USERNAME: "operator", AWX_AXI_PASSWORD: "synthetic-password",
    AWX_AXI_ALLOW_DELETES: "1", AWX_AXI_ALLOW_SECURITY_WRITES: "1",
  };
}

async function concurrent(env: Env, commands: readonly string[]): Promise<void> {
  const workers = commands.map((command) => {
    const child = fork(fileURLToPath(new URL("support/state-worker.ts", import.meta.url)), [compiled], {
      execArgv: [], env: { ...process.env, ...env }, silent: true,
    });
    let stderr = "";
    child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const ready = once(child, "message");
    const done = once(child, "exit").then(([code]) => {
      if (code !== 0) throw new Error(`state worker failed: ${stderr}`);
    });
    return { child, ready, done, command };
  });
  try {
    await Promise.all(workers.map((worker) => Promise.race([
      worker.ready, worker.done.then(() => { throw new Error("state worker exited before ready"); }),
    ])));
    for (const worker of workers) worker.child.send({ env, command: worker.command });
    await Promise.all(workers.map((worker) => worker.done));
  } finally {
    for (const worker of workers) if (worker.child.exitCode === null) worker.child.kill();
  }
}

function exitedOwner(): { pid: number; startTime: number } {
  return JSON.parse(execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify({pid:process.pid,startTime:Date.now()}))"], { encoding: "utf8" })) as { pid: number; startTime: number };
}

function lockScript(body: string): string[] {
  return ["--input-type=module", "-e", `
    import { existsSync, writeFileSync } from "node:fs";
    import { PrivateFiles } from ${JSON.stringify(pathToFileURL(join(compiled, "core/private-file.js")).href)};
    const [path, argument] = process.argv.slice(1);
    const append = (files, line) => files.write(path, (files.read(path, true) ?? "") + line + "\\n");
    ${body}`];
}

/** Runs a contender that never sleeps, so a held lock reports "blocked" immediately. */
function contend(path: string): string {
  return execFileSync(process.execPath, [...lockScript(`
    const files = new PrivateFiles({ wait: () => {} });
    try {
      files.withLock(path, () => append(files, "contender"));
      process.stdout.write("entered");
    } catch (error) {
      if (error.code !== "CONFIG_INVALID" || !error.message.includes("timed out")) throw error;
      process.stdout.write("blocked");
    }`), path], { encoding: "utf8" });
}

function pauseUntil(condition: () => boolean): void {
  const deadline = Date.now() + 10000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("paused process was never released");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}

afterEach(() => { vi.restoreAllMocks(); });

describe("stale lock reclamation across processes", () => {
  // The liveness probe is the last step of the stale-owner check, so intercepting it pauses this process there.
  function onProbe(observe: (pid: number) => void): void {
    const kill = process.kill.bind(process);
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      try { return kill(pid, signal); } finally { if (signal === 0) observe(pid); }
    });
  }

  it("never moves a live lock taken while a reclaimer is paused after its stale-owner check", async () => {
    const path = join(mkdtempSync(join(temporary, "paused-")), "state");
    const lock = `${path}.lock`;
    const release = `${path}.release`;
    const stale = exitedOwner();
    files.write(lock, JSON.stringify(stale));
    const states: string[] = [];
    const contenders: string[] = [];
    let holder: ReturnType<typeof spawn> | undefined;
    let done: Promise<unknown> | undefined;
    let inode: number | undefined;
    const observe = (): void => {
      if (!existsSync(lock)) states.push("missing");
      else if (statSync(lock).ino !== inode) states.push("replaced");
      else states.push((JSON.parse(readFileSync(lock, "utf8")) as { pid: number }).pid === holder!.pid ? "held" : "changed owner");
    };
    onProbe((pid) => {
      if (!holder && pid === stale.pid) {
        holder = spawn(process.execPath, [...lockScript(`
          const files = new PrivateFiles();
          files.withLock(path, () => {
            const before = files.read(path, true) ?? "";
            writeFileSync(argument + ".ready", "");
            while (!existsSync(argument)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
            files.write(path, before + "holder\\n");
          });`), path, release], { stdio: "inherit" });
        done = once(holder, "exit");
        pauseUntil(() => existsSync(`${release}.ready`));
        inode = statSync(lock).ino;
      } else if (holder && !existsSync(release)) {
        observe();
        contenders.push(contend(path));
        observe();
      }
    });
    const reclaimer = new PrivateFiles({ wait: () => {
      if (!existsSync(release)) {
        observe();
        writeFileSync(release, "");
      }
      pauseUntil(() => !existsSync(lock));
    } });
    try {
      reclaimer.withLock(path, () => files.write(path, `${files.read(path, true) ?? ""}reclaimer\n`));
    } finally {
      writeFileSync(release, "");
      await done;
    }
    expect(states.length).toBeGreaterThan(0);
    expect(new Set(states)).toEqual(new Set(["held"]));
    expect(new Set(contenders)).toEqual(new Set(["blocked"]));
    expect(readFileSync(path, "utf8")).toBe("holder\nreclaimer\n");
    expect(readdirSync(join(path, "..")).sort()).toEqual(["state", "state.release", "state.release.ready"]);
  });

  it("excludes every contender while a reclaimer is paused immediately before removal", () => {
    const path = join(mkdtempSync(join(temporary, "removal-")), "state");
    const stale = exitedOwner();
    files.write(`${path}.lock`, JSON.stringify(stale));
    let probes = 0;
    const contenders: string[] = [];
    onProbe((pid) => {
      if (pid !== stale.pid || ++probes !== 2) return;
      contenders.push(contend(path), contend(path));
      expect(JSON.parse(readFileSync(`${path}.lock`, "utf8"))).toEqual(stale);
    });
    files.withLock(path, () => files.write(path, "reclaimed"));
    expect(contenders).toEqual(["blocked", "blocked"]);
    expect(files.read(path, true)).toBe("reclaimed");
    expect(readdirSync(join(path, ".."))).toEqual(["state"]);
  });

  it("recovers after successive processes die while reclaiming", async () => {
    const env = environment();
    const path = join(env.XDG_STATE_HOME!, "reclamation");
    const stale = exitedOwner();
    files.write(`${path}.lock`, JSON.stringify(stale));
    for (let crashes = 1; crashes <= 2; crashes += 1) {
      const child = spawn(process.execPath, [...lockScript(`
        const kill = process.kill.bind(process);
        let probes = 0;
        process.kill = (pid, signal) => {
          if (pid === Number(argument) && ++probes === 2) kill(process.pid, "SIGKILL");
          return kill(pid, signal);
        };
        new PrivateFiles().withLock(path, () => {});`), path, String(stale.pid)], { stdio: "inherit" });
      const [code, signal] = await once(child, "exit") as [number | null, string | null];
      expect(code === 0 ? "survived" : signal ?? "terminated").not.toBe("survived");
      expect(JSON.parse(readFileSync(`${path}.lock`, "utf8"))).toEqual(stale);
      expect(readdirSync(join(path, "..")).filter((name) => name.endsWith(".reclaim"))).toHaveLength(crashes);
    }
    await concurrent(env, ["reclaim", "reclaim", "reclaim"]);
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(60);
    expect(readdirSync(join(path, "..")).filter((name) => /\.(?:lock|reclaim)$/.test(name))).toEqual([]);
  }, 15000);

  it.each([1, 2, 3, 4, 5])("keeps every write from six processes contending for one stale lock, batch %s", async () => {
    const env = environment();
    const path = join(env.XDG_STATE_HOME!, "reclamation");
    files.write(`${path}.lock`, JSON.stringify(exitedOwner()));
    await concurrent(env, Array.from({ length: 6 }, () => "reclaim"));
    const entries = readFileSync(path, "utf8").trim().split("\n");
    expect(entries).toHaveLength(120);
    expect(new Set(entries).size).toBe(6);
    expect(readdirSync(join(path, ".."))).toEqual(["reclamation"]);
  }, 15000);
});

describe("state transactions across CLI processes", () => {
  it("prevents credential replacement during a security-checked read", () => {
    const env = environment();
    const path = credentialsPath(env);
    const original = { version: 1, profiles: { production: { origin: "https://awx.example.com", token: "original-pat", id: 1 } } };
    files.write(path, JSON.stringify(original));
    let outcome: string | undefined;
    const reader = new PrivateFiles({ platform: "win32", acl: (target, action) => {
      if (target !== path || action !== "check") return;
      outcome = execFileSync(process.execPath, ["--input-type=module", "-e", `
        import { PrivateFiles } from ${JSON.stringify(pathToFileURL(join(compiled, "core/private-file.js")).href)};
        const files = new PrivateFiles({ platform: "win32", acl: () => {}, wait: () => {} });
        try {
          files.withLock(process.argv[1], () => files.write(process.argv[1], process.argv[2]));
          process.stdout.write("replaced");
        } catch (error) {
          if (error.code !== "CONFIG_INVALID" || !error.message.includes("timed out")) throw error;
          process.stdout.write("blocked");
        }
      `, path, JSON.stringify({ version: 1, profiles: {} })], { encoding: "utf8", env: { ...process.env, ...env } });
    } });
    expect(loadCredentials(env, reader)).toEqual(original);
    expect(outcome).toBe("blocked");
  });

  it.each([1, 2, 3, 4, 5])("retains credentials and journals from thirty simultaneous logins, batch %s", async () => {
    const env = environment();
    const names = Array.from({ length: 30 }, (_, index) => `login-${index}`);
    files.write(configPath(env), JSON.stringify({ version: 1, profiles: Object.fromEntries(
      names.map((name) => [name, { origin: "https://awx.example.com" }]),
    ) }));
    await concurrent(env, names.map((name) => `login:${name}`));
    expect(loadCredentials(env).profiles).toEqual(Object.fromEntries(
      names.map((name) => [name, { origin: "https://awx.example.com", token: `synthetic-pat-${name}`, id: 1 }]),
    ));
    const entries = readFileSync(writeLogPath(env), "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as { method: string; status: number });
    expect(entries.map(({ method, status }) => ({ method, status })))
      .toEqual(Array.from({ length: 30 }, () => ({ method: "POST", status: 201 })));
  }, 15000);

  it("serializes two stale-lock reclaimers with complete owner records", async () => {
    const env = environment();
    const path = join(env.XDG_STATE_HOME!, "reclamation");
    const owner = execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify({pid:process.pid,startTime:Date.now()}))"], { encoding: "utf8", env: { ...process.env, ...env } });
    files.write(`${path}.lock`, owner);
    await concurrent(env, ["reclaim", "reclaim"]);
    const entries = readFileSync(path, "utf8").trim().split("\n");
    expect(entries).toHaveLength(40);
    expect(new Set(entries).size).toBe(2);
  }, 15000);

  it("retains every journal entry from two concurrent processes", async () => {
    const env = environment();
    await concurrent(env, ["journal", "journal"]);
    const entries = readFileSync(writeLogPath(env), "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as { method: string; status: number });
    expect(entries).toHaveLength(40);
    expect(entries.map(({ method, status }) => ({ method, status })))
      .toEqual(Array.from({ length: 40 }, () => ({ method: "POST", status: 204 })));
  }, 15000);

  it("retains concurrent logins and removes concurrent logouts for different profiles", async () => {
    const env = environment();
    const profiles = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [
      [`login-${index}`, { origin: "https://awx.example.com" }],
      [`logout-${index}`, { origin: "https://awx.example.com" }],
    ]).flat());
    files.write(configPath(env), JSON.stringify({ version: 1, profiles }));
    files.write(credentialsPath(env), JSON.stringify({ version: 1, profiles: Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`logout-${index}`, { origin: "https://awx.example.com", token: `old-pat-${index}`, id: index + 1 }]),
    ) }));
    await concurrent(env, ["login", "logout"]);
    expect(loadCredentials(env).profiles).toEqual(Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`login-${index}`, { origin: "https://awx.example.com", token: `synthetic-pat-${index}`, id: index + 1 }]),
    ));
  }, 15000);
});
