import { beforeEach, describe, expect, it } from "vitest";

import { clearSecrets, isSensitiveKey, redact, redactFrom, redactValue, registerCallerSecret, registerSecret, registerSentValues } from "../src/core/redact.js";

// The forms main used, kept here to prove the linear forms hide at least as much.
const oldPem = (text: string) => text.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, "***");
const oldJwt = (text: string) => text.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "***");

// Seeded so a failure is reproducible.
function random(seed: number) { return () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; }
const pieces = ["eyJ", "eyJa", ".", "-", "_", "a", "Z", "9", " ", "\n", "-----BEGIN RSA PRIVATE KEY-----", "-----END RSA PRIVATE KEY-----",
  "-----BEGIN PRIVATE KEY-----", "-----END OPENSSH PRIVATE KEY-----", "-----BEGIN CERTIFICATE-----", "x"];
function sample(next: () => number): string {
  return Array.from({ length: 1 + Math.floor(next() * 40) }, () => pieces[Math.floor(next() * pieces.length)]!).join("");
}

beforeEach(() => clearSecrets());

describe("redaction of private key blocks and JWTs", () => {
  it("hides at least what main hid, over 5000 random strings", () => {
    const next = random(20261223);
    for (let run = 0; run < 5000; run++) {
      const text = sample(next);
      const now = redact(text);
      expect(oldPem(oldJwt(now)), JSON.stringify(text)).toBe(now);
      // Key blocks are matched exactly as before.
      expect(redact(oldJwt(text)).length).toBeLessThanOrEqual(oldPem(oldJwt(text)).length);
    }
  });

  it.each([
    ["key blocks without an END", (n: number) => "-----BEGIN RSA PRIVATE KEY-----".repeat(n)],
    ["JWT prefixes with no dots", (n: number) => "-eyJ".repeat(n)],
    ["one long dot-free JWT run", (n: number) => `eyJ${"a".repeat(n * 4)}`],
  ])("stays linear on %s", (_name, build) => {
    // The fastest of three runs keeps a busy machine from deciding the result.
    const time = (n: number) => {
      const text = build(n);
      return Math.min(...[0, 1, 2].map(() => { const start = performance.now(); redact(text); return performance.now() - start; }));
    };
    time(1000);
    const small = time(5_000);
    // A quadratic form takes about 100 times longer for 10 times the input; linear takes about 10.
    expect(time(50_000)).toBeLessThan(Math.max(100, small * 40));
  });

  it("redacts 1 MB of hostile text per pattern in under a second, also with long periodic secrets", () => {
    registerSecret("a".repeat(4000));
    registerSecret("ab");
    registerSecret("synthetic/own+token=value");
    registerCallerSecret("aaaaaaaaab");
    registerCallerSecret("zz");
    const sized = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
    const once = (text: string) => { const start = performance.now(); redactFrom(text, text.length / 2); return performance.now() - start; };
    for (const unit of ["-----BEGIN RSA PRIVATE KEY-----", "-eyJ", "https://", "a://x@", "AccountKey=", "?sig=", "$encrypted$", "%2fab", "a", "ab", "zz ", "synthetic%2fown%2b"]) {
      const whole = sized(unit, 2 ** 20);
      const quarter = sized(unit, 2 ** 18);
      // Runs alternate so load hits both sizes alike, and the fastest of each counts.
      let wholeTime = Infinity;
      let quarterTime = Infinity;
      for (let run = 0; run < 5 && wholeTime >= 1000; run++) {
        wholeTime = Math.min(wholeTime, once(whole));
        quarterTime = Math.min(quarterTime, once(quarter));
      }
      // On a busy machine the second is kept only by staying linear: four times the text, about four times the time, where quadratic is sixteen.
      if (wholeTime >= 1000) expect(wholeTime, unit).toBeLessThan(12 * quarterTime);
    }
  });

  it("caches the ordered secrets, so many registered secrets stay fast", () => {
    for (let index = 0; index < 2000; index++) registerSecret(`synthetic-registered-secret-${index}`);
    const text = "plain text with synthetic-registered-secret-1999 inside ".repeat(20);
    const start = performance.now();
    for (let call = 0; call < 200; call++) redact(text);
    expect(performance.now() - start).toBeLessThan(10_000);
    expect(redact("x synthetic-registered-secret-1999 y")).toBe("x *** y");
    registerSecret("synthetic-registered-late");
    expect(redact("synthetic-registered-late")).toBe("***");
  });
});

describe("SCM userinfo", () => {
  it.each([
    ["https://user:p@ss@host/repo", "https://***@host/repo"],
    ["https://user:p@ss@word@host/repo x https://a@b/c", "https://***@host/repo x https://***@b/c"],
    ["https://host/path@v1", "https://host/path@v1"],
  ])("hides a password that contains @: %s", (input, expected) => {
    expect(redact(input)).toBe(expected);
  });
});

describe("the tool's own secrets in encoded forms", () => {
  it("hides plain, URL-encoded, JSON-escaped, base64 and base64url forms at three alignments", () => {
    const secret = "synthetic+secret/with\"quote";
    registerSecret(secret);
    const forms = [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)];
    for (const pad of [0, 1, 2]) {
      const encoded = Buffer.from(`${"x".repeat(pad)}${secret}tail`).toString("base64");
      forms.push(encoded, encoded.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""));
    }
    const text = redact(forms.join(" "));
    for (const offset of [0, 1, 2]) {
      const core = Buffer.concat([Buffer.alloc(offset), Buffer.from(secret)]).toString("base64").slice(Math.ceil(offset * 8 / 6), Math.floor((offset + secret.length) * 8 / 6));
      expect(text).not.toContain(core);
      expect(text).not.toContain(core.replaceAll("+", "-").replaceAll("/", "_"));
    }
    expect(text).not.toContain("synthetic");
  });

  it("registers no encoded forms below eight characters, so ordinary output survives", () => {
    registerSecret("abcdefg");
    expect(redact(Buffer.from("abcdefg").toString("base64"))).toBe(Buffer.from("abcdefg").toString("base64"));
  });
});

describe("own credential forms and readable numbers", () => {
  beforeEach(() => clearSecrets());

  it("percent escapes match in lower, upper and mixed case, also right after a percent sign", () => {
    const secret = "synthetic/own+token=value";
    registerSecret(secret);
    const upper = encodeURIComponent(secret);
    const lower = upper.replace(/%([0-9A-F]{2})/g, (_, hex: string) => `%${hex.toLowerCase()}`);
    for (const form of [upper, lower, upper.replace("%2F", "%2f")]) for (const before of ["", "%", "%2", "%2f", "%%", "100%a"]) {
      expect(redact(`${before}${form}!`)).toBe(`${before}***!`);
    }
    const symbols = "synthetic??>>key~~";
    registerSecret(symbols);
    const encoded = encodeURIComponent(Buffer.from(symbols).toString("base64"));
    expect(encoded).toMatch(/%2[BF]/);
    expect(redact(encoded.replace(/%([0-9A-F]{2})/g, (_, hex: string) => `%${hex.toLowerCase()}`))).toBe("***");
  });

  it("numbers are hidden only under a real secret name and a boolean or null never is", () => {
    expect(redactValue({ has_password: true, token_count: 3, password: 5, become_password: true, client_secret: false, api_key: null, name: "kept" }))
      .toEqual({ has_password: true, token_count: 3, password: "***", become_password: true, client_secret: false, api_key: null, name: "kept" });
  });

  it("the own credential is hidden with an escaped slash and in its RFC 3986 percent form", () => {
    registerSecret("synthetic/own!token(x)");
    expect(redact("a synthetic\\/own!token(x) b")).toBe("a *** b");
    expect(redact("a synthetic%2Fown%21token%28x%29 b")).toBe("a *** b");
    expect(redact("a synthetic%2fown%21token%28x%29 b")).toBe("a *** b");
  });

  it("a caller secret is hidden as main hid it, inside longer text and encoded, but has no base64 forms", () => {
    registerCallerSecret("caller/pass");
    expect(redact(`x caller/pass y caller/passing ${encodeURIComponent("caller/pass")} ${JSON.stringify("caller/pass")}`)).toBe('x *** y ***ing *** "***"');
    expect(redactValue({ note: "caller/pass", other: "uses caller/pass" })).toEqual({ note: "***", other: "uses ***" });
    expect(redact(Buffer.from("caller/pass").toString("base64"))).toBe(Buffer.from("caller/pass").toString("base64"));
    registerCallerSecret("short");
    expect(redact("short shorter")).toBe("*** shorter");
  });

  it("only a plain described name differs from main, over a prefix, base and suffix table", () => {
    const mainHides = (key: string) => /(password|api[-_]?key|access[-_]?key|private[-_]?key|ssh[-_]?key[-_](?:data|unlock)|secret|token|passphrase|notification[-_]configuration|authorization$)/i.test(key);
    const flags = ["has", "is", "can", "use", "allow", "ask", "show", "need", "needs", "require", "requires", "max", "min", "num", "total", "count"];
    const cursors = ["next", "prev", "previous", "sync", "page", "continuation", "cursor"];
    const secrets = ["password", "passphrase", "secret", "token", "api_key", "access_key", "private_key", "tokens", "passwords"];
    const plainPrefixes = ["", "db_", "next_", "has_"];
    const bases = [...[...flags, ...cursors].flatMap((describer) => secrets.map((secret) => `${describer}_${secret}`)), "password", "token", "secret", "api_key"];
    // The plain described shape, written out: an optional prefix without a secret word, then one describing word and one secret word.
    const shape = new RegExp(`^(?:(?:db|next|has)_)?(?:(?:${flags.join("|")})_(?:${secrets.join("|")})|(?:${cursors.join("|")})_tokens?)$`);
    let differs = 0;
    for (const prefix of [...plainPrefixes, "secret_", "password_", "my_token_", "x"]) for (const base of bases) for (const suffix of ["", "_secret", "_value", "_hash", "_password", "_token", "_id", "_count"]) {
      const key = `${prefix}${base}${suffix}`;
      const plain = shape.test(key);
      expect(isSensitiveKey(key), key).toBe(mainHides(key) && !plain);
      if (plain) differs++;
    }
    expect(differs).toBeGreaterThan(400);
    for (const key of ["next_token_secret", "next_token_value", "sync_token_password", "has_password_hash", "use_password_value", "secret_sync_token", "password_has_token", "prev_password", "sync_secret"]) expect(isSensitiveKey(key), key).toBe(true);
    for (const key of ["nextPageToken", "hasPassword", "max_tokens"]) expect(isSensitiveKey(key), key).toBe(false);
  });

  it("serialized extra_vars the caller sends that do not parse are registered whole, as on main", () => {
    registerSentValues({ extra_vars: "db_password: [synthetic-unparsed" });
    expect(redact("echo db_password: [synthetic-unparsed end")).toBe("echo *** end");
  });

  it("redactValue stores an access token as an own credential, so a later field hides its base64 form", () => {
    const token = "synthetic-later-token-5678";
    const encoded = Buffer.from(`x${token}`).toString("base64");
    expect(redactValue({ token, note: `b64 ${encoded}` })).toEqual({ token: "***", note: "b64 eH***" });
  });

  it("describing words before the secret word stay readable", () => {
    for (const key of ["next_token", "prev_token", "sync_token", "has_password", "is_secret"]) expect(isSensitiveKey(key), key).toBe(false);
    for (const key of ["token", "db_password", "client_secret", "become_password"]) expect(isSensitiveKey(key), key).toBe(true);
  });
});
