# Contributing

Use Node.js 20 or newer and install the locked dependencies with `npm ci`.
Run the local checks before opening a pull request:

```sh
npm run build
npm run typecheck
npm run lint
npm test
npm run docs:commands -- --check
```

Local validation is the required gate for changes; hosted PR test CI is not used.
`npm run test:selective` runs a clean `npm ci --ignore-scripts` install and then all five checks above in that order.
Release automation remains separate and retains tags in the `awx-axi-vX.Y.Z` format.
To publish an existing release tag, run the `release-please` workflow manually with the tag name as its required `tag` input.
The workflow builds that tag and publishes it to npm with trusted publishing and provenance.
Both for a new release and for an existing tag, the workflow publishes only after its `verify` job runs `npm run test:selective` on the exact commit being released and passes.
That job has read-only repository access and no publishing identity.
If `verify` fails, nothing is published.
Re-run the failed jobs when the failure came from the runner rather than the code.
Otherwise fix the cause on `main` and release a new version, because an existing tag always verifies the same commit.

The default test suite uses offline transports and synthetic fixtures and excludes `test/live/`.
`npm test` fails when any discovered test is skipped, pending, todo or focused (`.only`), including colocated tests under `src/` and the Node test in `test/`.
Vitest enforces this through `vitest.config.ts` (`allowOnly: false` plus `scripts/vitest-strict-reporter.ts`) and Node through `scripts/node-test-strict-reporter.mjs`.
A name-filtered local run such as `npx vitest run -t <name>` skips by design and still passes.
The installed-package tests in `test/package.test.ts` install a packed tarball with `npm install --prefer-offline`, reusing cached dependencies but permitting registry access when needed.
An empty npm cache therefore requires registry access for `npm test`.
Run tests with temporary HOME, XDG_CONFIG_HOME, XDG_STATE_HOME, XDG_CACHE_HOME, APPDATA, and LOCALAPPDATA directories so existing local profiles and legacy files cannot affect fixture tests.
Do not contact real controllers, read local credentials, or exercise live mutations as part of ordinary validation.
Reuse the existing fixtures and test helpers when changing behavior.
`test/skill.test.ts`, included in `npm test`, verifies both generated skill copies against `src/skill.ts`.
After command changes, run `npm run build` and `npm run docs:commands` to regenerate the full command table and help in `docs/commands.md` from the built CLI registry.
The README carries a hand-maintained group overview; update it when command groups or their scope change.

Keep pull requests focused and describe the problem, resulting behavior, scope, and local validation.

## Agent and architecture notes

The accepted v1 design in `docs/design.md` is authoritative, except credential handling, which follows the [AXI credential standard](https://github.com/knowttl/artium-axi/blob/main/docs/credential-standard.md).
Do not edit the design to fit an implementation; escalate instead.
`src/skill.ts` owns the shipped AWX skill, and `skills/awx-axi/SKILL.md` and `.agents/skills/axi/SKILL.md` are generated copies checked by `test/skill.test.ts`.

### Dependencies

`axi-sdk-js` and `@toon-format/toon` are pinned to exact versions on purpose (design section 12).
The encoder's emitted syntax is observable output, so an upgrade must be a reviewed change with a snapshot diff.
`axi-sdk-js@0.1.8` root-exports only `runAxiCli`, `AxiError`, `exitCodeForError`, the session hook helpers such as `installSessionStartHooks` and `computeSessionStartHookUpdate`, `RESERVED_COMMANDS` and the `update` helpers.
The rendering helpers (`renderOutput`, `errorOutput`, `renderError`, `homeHeaderOutput`) and the `AxiRenderable` type are not importable.
Render by returning a value to the loop, and report errors by throwing an `AxiError` at it.

### Controller safety

The project controller is read-only by standing order: read-only GETs only, and minting a token is a POST and therefore also forbidden.
Never read, print or commit any value from the live smoke env file in the user config directory.
`AwxTransport` guards every write with `assertWritable` and honors `AWX_AXI_READ_ONLY=1`.
Dedicated mutations preview by default and need `--confirm`, and with no setting the controller's permissions decide.
The configuration, deletion, security and credential-password switches are optional restrictions: absent allows, `false` refuses, and a hosted run (`AWX_AXI_HOSTED=1`) keeps the earlier closed default.
The `passthrough` tier belongs exclusively to raw `api` writes and skips preview, `--confirm` and the journal.
Outside a hosted run `rawWriteTier` gives it the kind whose switch applies.
The raw API domain requires a private body file for credential passwords on launch, ad hoc command creation, and relaunch of jobs or ad hoc commands.
Keep the safety contract by preserving the request kinds in `src/core/registry.ts` and the tables in `test/write-safety.test.ts` and `test/access-contract.test.ts`.

### Output redaction

All CLI output passes through the redaction choke point in `src/core/redact.ts`, the tool's own credentials must be registered with `registerSecret`, and a secret the caller sends with `registerCallerSecret`.
Secrets the controller returns follow the `showSecrets` switch, so route a new one through `redactValue` or `vendorSecret` so the notice and the switch apply.
Never add a print path that bypasses it.
The guard `scripts/check-output.mjs`, run by `npm run build`, rejects console use, process stdout and stderr writes in literal, bracket, aliased, imported and destructured spellings, unknown computed process keys, and aliased TOON encoders.
Stream exceptions match per file by reference text and count rather than per operation, and process-module loads other than static imports are not tracked (see [issue #87](https://github.com/knowttl/awx-axi/issues/87)).

### Domains and requests

`DOMAINS` in `src/cli.ts` is the authoritative inventory of shipped domains, all under `src/domains/`.
The approval domain in `src/domains/approval/index.ts` is the reference for the `defineDomain` shape, a resolve-then-read plan (`approval show <id|name>` via core `resolveId`), and a derived field built from a second read (`blocks` from the workflow's node list).
A subcommand exports a `plan` generator (`src/core/registry.ts`) that yields request descriptions (`read`, `readPaged`, `readText`, `write`, `delay`) and is resumed with each result, so a later route may depend on an earlier response (`template launch <name>`).
The domain executes nothing itself, and `runPlan` is the only place a request is issued.
Write requests carry an optional `method` (`POST`, `PUT`, `PATCH` or `DELETE`) and a `safetyTag` selecting the optional environment-variable restriction, and `assertWritable` enforces it before any mutation reaches the wire.
Routes are base-relative and carry no leading slash (`jobs/1839/`, not `/api/v2/jobs/1839/`), because `HttpTransport` joins `baseUrl` with `ControllerConfig.apiBasePath` once so `AWX_AXI_API_BASE_PATH` (design section 4.2) reaches every request.
AWX's own `next` link is an absolute path and is followed as given.
A subcommand declares its positional arity as `positionals` (a `PositionalSpec` of ordered argument `names` plus how many are `required`).
A domain result is either a `Renderable` or `withExitCode(renderable, code)`, the one channel for design section 7.9's "exit 1 but still print the job block".

### Test support

AWX transport tests use `RecordedTransport` (domain level) or a fixture-serving `fetch` stub (`test/support/fixtures.ts`, the only way to assert `HttpTransport`'s own wire behavior).
Every fixture carries `$tag`, `$source` and `$note`, and `test/fixtures.test.ts` enforces that.

### External references

Treat the [current AWX REST API reference](https://docs.ansible.com/projects/awx/en/latest/rest_api/api_ref.html) as the reference, and the [24.6.1 REST API docs](https://docs.ansible.com/projects/awx/en/24.6.1/rest_api/) plus `docs/design.md` and `$tag` checks as the compatibility anchor for behavior frozen in 24.6.1.
Use the [awx-mcp query reference](https://raw.githubusercontent.com/surgex-labs/awx-mcp-server/main/AWX_MCP_QUERY_REFERENCE.md) as the awx-mcp capability source, and treat its sections 13 to 17 as local Ansible and workspace capabilities rather than AWX REST API resources.
The historical read-coverage audit is preserved on the `archive/internal-docs` branch.
Ad hoc command diagnostic depth and fine-grained role inspection remain roadmap priorities.
