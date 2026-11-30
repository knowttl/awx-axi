# Project agent memory

This file is the project's committed home for project-intrinsic agent knowledge: build, test, release, architecture, and sharp-edge notes that should travel with the code.

- `docs/design.md` is the accepted v1 design and is authoritative, except credential handling now follows the [AXI credential standard](https://github.com/knowttl/artium-axi/blob/main/docs/credential-standard.md).
  Do not edit the design to fit an implementation; escalate instead.
- `src/skill.ts` owns the shipped AWX skill; `skills/awx-axi/SKILL.md` and `.agents/skills/axi/SKILL.md` are generated copies checked by `test/skill.test.ts`.
- Commands: `npm run build`, `npm run typecheck`, `npm run lint`, `npm test`. Scripts are in `package.json`.
- Hosted PR test CI is not used; `.no-mistakes.yaml` declares `no_ci: true` and the local commands above are the required gate. Release automation remains in `.github/workflows/release-please.yml`.
- `axi-sdk-js` and `@toon-format/toon` are pinned to exact versions on purpose (design §12): the encoder's emitted syntax is observable output, so an upgrade must be a reviewed change with a snapshot diff.
- `axi-sdk-js@0.1.8` root-exports only `runAxiCli`, `AxiError`, `exitCodeForError`, `installSessionStartHooks`, `RESERVED_COMMANDS`, and the `update` helpers. The rendering helpers (`renderOutput`, `errorOutput`, `renderError`, `homeHeaderOutput`) and the `AxiRenderable` type are **not** importable: render by returning a value to the loop, report errors by throwing an `AxiError` at it.
- The captain's AWX controller is read-only by standing order: read-only GETs only, and minting a token is a POST and therefore also forbidden. Never read, print, or commit any value from `~/.config/awx-axi/live-smoke.env`.
- **All shipped domains are implemented** under `src/domains/` and registered in `DOMAINS` in `src/cli.ts`, which is the authoritative domain inventory. The approval domain (`src/domains/approval/index.ts`) is the reference for `defineDomain` shape, a resolve-then-read plan (`approval show <id|name>` via core `resolveId`), and a derived field built from a second read (`blocks` from the workflow's node list).
- **How a domain declares its requests:** a subcommand exports a `plan` generator (`src/core/registry.ts`) that yields request descriptions - `read`, `readPaged`, `readText`, `write`, `delay` - and is resumed with each result, so a later route may depend on an earlier response (`template launch <name>`) while the domain executes nothing itself. `runPlan` is the only place a request is issued. Write requests carry an optional `method` (`POST`|`PUT`|`PATCH`|`DELETE`) and a `safetyTag` controlling which environment-variable gate applies; `assertWritable` in the transport enforces safety gates before any mutation reaches the wire. See `test/write-safety.test.ts`.
- **Routes are base-relative and carry no leading slash** (`jobs/1839/`, not `/api/v2/jobs/1839/`): `HttpTransport` joins `baseUrl` with `ControllerConfig.apiBasePath` once, so `AWX_AXI_API_BASE_PATH` (design §4.2) reaches every request. A leading slash would escape the API base path. AWX's own `next` link is an absolute path and is followed as given.
- A subcommand declares its positional arity as `positionals` (a `PositionalSpec` of ordered argument `names` plus how many are `required`), and a domain result is either a `Renderable` or `withExitCode(renderable, code)` - the one channel for design §7.9's "exit 1 but still print the job block".
- AWX transport tests use `RecordedTransport` (domain level) or a fixture-serving `fetch` stub (`test/support/fixtures.ts`, the only way to assert `HttpTransport`'s own wire behavior). Every fixture carries `$tag`, `$source`, and `$note`; `test/fixtures.test.ts` enforces that.

Canonical source: knowttl/bstack revision feeccb1e6f1ae119bf4c74277c8bad328b05afe8, skills/verification/references/testing.md.
<!-- BEGIN canonical test-quality rules -->
**Test quality.** Write and review every test against these rules.
Tests are never required first; a change is verified end to end against the behaviour the user expects.

1. Trust upstream invariants: do not test states that types, schemas or database constraints already rule out.
   Test invalid input only at the boundary that validates it.
2. Assert outcomes from an agreed source (spec, domain rule, ground-truth fixture), never values copied from what the code returns today.
3. Mock only true external boundaries, with schema-valid or recorded payloads.
   Never mock in-process code.
   Delete tests that only check how a mock was set up or called, unless that call is the requirement.
4. Test through the public interface: no private helpers, internal state or internal call counts.
5. Every assertion must be able to fail when the behaviour breaks: no existence-, type- or constant-only assertions.

Exempt: validation-boundary tests, contract tests against an agreed schema or recording, and regression tests that cite the bug they reproduce.
<!-- END canonical test-quality rules -->

## External alignment and roadmap notes

- This repository should treat `https://docs.ansible.com/projects/awx/en/latest/rest_api/api_ref.html` as the current AWX reference, and `https://docs.ansible.com/projects/awx/en/24.6.1/rest_api/` plus existing `docs/design.md` and `$tag` checks as the compatibility anchor for behavior currently frozen in 24.6.1.
- All CLI output passes through the redaction choke point in `src/core/redact.ts`, and every secret must be registered with `registerSecret`; never add a print path that bypasses it. The guard `scripts/check-output.mjs`, run by `npm run build`, rejects console use, process stdout/stderr writes using literal, bracket, aliased, imported and destructured spellings, unknown computed process keys, and aliased TOON encoders; stream exceptions match per file by reference text and count rather than per operation, and process-module loads other than static imports are not tracked (see [issue #87](https://github.com/knowttl/awx-axi/issues/87)).
- Keep the safety-gate contract in place by preserving `src/core/registry.ts` request kinds, `test/write-safety.test.ts`, and the captain's controller boundary.
- The historical read-coverage audit is preserved on `archive/internal-docs`; `src/cli.ts` owns the current shipped domain inventory.
- Use `https://raw.githubusercontent.com/surgex-labs/awx-mcp-server/main/AWX_MCP_QUERY_REFERENCE.md` as the awx-mcp capability source, and treat sections 13, 14, 15, 16, and 17 in that file as local Ansible/workspace capabilities rather than AWX REST API resources.
- `AwxTransport` exports `post`, `put`, `patch`, `delete` guarded by `assertWritable` and safety environment variables (`AWX_AXI_READ_ONLY`, `AWX_AXI_ALLOW_CONFIG_WRITES`, `AWX_AXI_ALLOW_DELETES`, `AWX_AXI_ALLOW_SECURITY_WRITES`). Dedicated mutating subcommands default to `--dry-run` TOON preview unless `--confirm` is passed. The raw `api` write passthrough is deliberately ungated (owner decision 2026-11-30): it uses the `passthrough` risk tier, which skips preview, `--confirm`, the env gates and the journal, and only `AWX_AXI_READ_ONLY` refuses it; never route a dedicated command through that tier.
- The historical read-coverage sequence is retired; ad hoc command diagnostic depth and fine-grained role inspection remain roadmap priorities.
- Keep this AGENTS file high-level, and continue to point to authoritative files or sources rather than rewriting endpoint schemas.

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
