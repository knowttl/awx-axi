# awx-axi v1 design

[Purpose and scope](#1-purpose-and-scope) · [Scope boundaries](#2-scope-boundaries-for-v1) · [Backend](#3-backend-choice-the-awx-rest-api-v2) · [Compatibility](#4-target-version-and-version-sensitive-surface) · [Credentials](#5-auth-model-and-credential-handling) · [Writes](#6-write-surface-and-risk-posture) · [Commands](#7-command-surface) · [Output](#8-output-format) · [Errors](#9-errors-and-exit-codes) · [Modules](#10-module-boundaries-and-the-stable-core) · [Testing](#11-offline-testability-and-the-live-smoke-seam) · [Stack](#12-implementation-stack) · [Integration](#13-session-integration-and-skill) · [Comparison](#14-external-comparison) · [Judgment calls](#15-deliberate-judgment-calls) · [Sources](#16-sources-consulted)

Status: accepted v1 technical design, with commands implemented under `src/domains/`.
The registry in `src/cli.ts` and README describe the current shipped surface.
Unimplemented targets remain proposals.
Historical process notes and audits are preserved on `archive/internal-docs`.

Target controller: **Ansible AWX 24.6.1**.
Every API behavior asserted here was read from `github.com/ansible/awx` at tag `24.6.1` and is cited to a file
and line in §16.
Where a behavior is version-sensitive, §4 says so explicitly.

## 1. Purpose and scope

`awx-axi` is an agent-facing CLI for operating an AWX controller from the shell, built to the AXI standard
(the user-level `axi` skill).

The original v1 core focused on six operational domains.
The shipped implementation also covers configuration and security resources listed in README.

**v1 core:**

1. **Jobs.**
   The unified run surface: list, inspect, read output, read events, host rollups, cancel, relaunch, and watch
   to completion.
   This covers playbook jobs, workflow jobs, project updates, inventory updates, ad hoc commands, and system
   jobs through one set of verbs, because AWX models all of them as unified jobs.
2. **Workflows.**
   Workflow job templates, launching them, per-node rollups for a running or finished workflow, and the
   approval inbox: list, show, approve, deny.
3. **Ad hoc commands.**
   Inspect historical command runs by id, including show, events, and stdout reads.
4. **Projects.**
   List, inspect, trigger an SCM sync, list playbooks, and list recent syncs.
5. **Schedules.**
   List and inspect scheduled unified-job runs.
6. **Execution environments.**
   List and inspect container images so template runtime is visible before launch.

**Supporting reads (enablers, not a product surface of their own):**

Job templates exist in v1 only because a job cannot be launched without one.
`template list`, `template show`, `template launch`, and `template survey` are the launch enabler, not a job
template management surface.
Template create, edit, copy, and delete are accepted into v1 (§6.1).

## 2. Scope boundaries for v1

Most of this section is what v1 deliberately does not do.
Two entries record the opposite - a capability that **is** in v1 and needs its limits stated plainly - because
the boundary matters more than the heading's symmetry.

- **The configuration and mutation surface v1 ships.**
  The controller's permissions decide what an account may change, and this list only says which operations have dedicated commands.
  v1 ships the AWX 24.6.1 operations validated for templates, workflows, projects, inventories, hosts, groups, inventory sources, schedules, organizations, execution environments, notification templates, credentials, users, teams, and roles.
  This includes supported copies, workflow topology, bulk host operations, and resource associations.
  The `api` domain exposes raw reads and writes beyond that list, subject to the passthrough policy in §6.1.
  It does not imply CRUD for every AWX noun: notification, activity-stream, and system-job records are generated history, so notifications and activity-stream entries remain read-only and system jobs support only their genuine cancel lifecycle action.
  Built-in system-job-template definitions are also read-only; only their genuine launch action is exposed.
- **Dedicated domain mutations default to dry-run and require explicit confirmation.**
  See §6.2 for previews and §6.5 for read-only enforcement.
- **Ordinary configuration, deletes, and security-sensitive writes have separate optional restrictions.**
  With no setting each kind is allowed. `AWX_AXI_ALLOW_CONFIG_WRITES=false` refuses configuration-tagged requests, `AWX_AXI_ALLOW_DELETES=false` refuses delete-tagged requests, and `AWX_AXI_ALLOW_SECURITY_WRITES=false` refuses security-tagged requests, for named commands and raw `api` writes alike.
  The security switch covers credentials, roles, tokens, identity membership, and other operations that carry or confer sensitive access.
  The delete switch covers resource deletion, including bulk host deletion.
  In a run hosted by Artium (`AWX_AXI_HOSTED=1`) an absent switch keeps its earlier meaning and refuses its kind, because Artium decides access there.
- **Ad hoc command execution is in v1, and it is the sharpest command in the tool.**
  `ad-hoc launch` runs arbitrary modules against arbitrary hosts with no template review - with `shell` or
  `command` it is arbitrary remote execution across every host in the chosen inventory.
  That reasoning once made it a non-goal; it was accepted into v1 by maintainer decision because the
  inbox is useless without it, and the reasoning survives here because it is why the command deserves care.
  §7.9 documents it and §6.1 places it in a risk tier.
- **No dedicated bulk job launch command.**
  `/api/v2/bulk/job_launch` wraps its jobs in a workflow job that a non-admin cannot see in the UI job list,
  which is a confusing enough side effect that a dedicated command needs its own design pass.
  Raw `api post bulk/job_launch/` sends it, warns about that side effect in its response and leaves the decision to AWX's permissions.
  AWX's direct bulk host create and delete endpoints are part of inventory management.
- **No websocket streaming.**
  `job watch` polls (§7.10). AWX's event websocket is a separate transport with its own auth handshake.

## 3. Backend choice: the AWX REST API v2

### 3.1 Decision

**awx-axi speaks the AWX REST API v2 directly from Node, using HTTPS by default.
It does not shell out to the `awx` CLI (awxkit).**

Plain HTTP is supported only with explicit per-profile opt-in, as configured in [configuration](configuration.md#selection-and-tls).

Both backend approaches were considered.
This section is the justification, and §3.4 is the honest statement of what that choice costs.

### 3.2 Why the REST API rather than wrapping awxkit

**HTTP status codes are load-bearing semantics in AWX, and a CLI wrapper throws them away.**

This is the decisive reason, not a stylistic preference.
AWX signals several distinct outcomes purely through the status code:

- Cancel on a job that already finished returns **405 Method Not Allowed**, via `http_method_not_allowed`.
  Not 400, not 409.
- Project sync on a project with no SCM source returns the **same 405**.
- Cancel that succeeds returns **202** with an empty body.
- Approve and deny that succeed return **204** with an empty body.
- Launch that succeeds returns **201**; launch that needs credential passwords returns **400** and deletes the
  half-created job.

AXI §6 requires that an already-satisfied intent be a no-op with exit 0 and that everything else carry an
actionable translated error.
Distinguishing "already finished, nothing to do" from "this project can never be synced" requires seeing the
405 and then reading the object's state.
Wrapping a CLI reduces all of that to text on stderr and a process exit code.

Four supporting reasons:

- **Runtime dependency.**
  awxkit is a Python package installed with `pip`, version-coupled to the controller.
  The development machine for v1 has neither `awx` nor Python's awxkit installed.
  awx-axi ships as a Node CLI alongside `gh-axi`, `tasks-axi`, and `quota-axi`, with no second language
  runtime.
- **Interactive behavior.**
  `awx login` writes a config file and awxkit is built around a human at a terminal.
  AXI §6 forbids interactive prompts outright.
  Suppressing prompts from a wrapped tool is strictly more work than not having them.
- **Error translation.**
  AXI §6 forbids leaking dependency output and forbids naming the underlying tool.
  A wrapper's raw material is prose on stderr; the API's raw material is a status code plus a typed JSON body
  (`{"field": ["message"]}` for field errors, `__all__` for non-field errors, `detail` for permission errors).
  The second translates cleanly into a stable error code table (§9.1); the first is pattern-matching on
  English.
- **Partial output.**
  The stdout endpoint accepts `start_line` and `end_line` and returns `absolute_end`, the total line count.
  That is exactly the truncation contract AXI §3 asks for: a preview plus how much is missing.
  awxkit's stdout commands print the whole body and nothing else.

### 3.3 What "not reimplementing" means here

The backend should reuse existing auth, pagination, and job-polling behavior where practical.
awx-axi consumes AWX's own mechanisms rather than inventing parallel ones:

- **Auth** is AWX's OAuth2 personal access token, minted by AWX at `POST /api/v2/tokens/` and presented as a
  bearer token.
  Protected credential storage now follows [the credential migration](credentials.md).
  awx-axi does not implement a token format or a refresh protocol.
- **Pagination** is AWX's `{count, next, previous, results}` envelope.
  awx-axi follows the server-provided `next` URL and reports the server-provided `count`.
  It does not compute offsets or guess at totals.
- **Polling** reads AWX's own `status` field against AWX's own documented status set, including AWX's
  `CAN_CANCEL` definition of which states are still active.
  awx-axi does not model job lifecycle independently.

### 3.4 What this choice costs, stated plainly

awx-axi owns an HTTP client, a retry policy, a pagination walk, and a poll loop.
Those are real code that a wrapper would not have written.
The mitigation is that all four live behind one interface (`AwxTransport`, §10.3), are written once, and are
the most heavily tested part of the offline suite (§11.2).

awx-axi also takes on version coupling to the API surface rather than to a CLI.
§4 is the answer to that.

### 3.5 Configuration compatibility with the official CLI

The credential migration supersedes the original awxkit-compatible configuration.
See [README configuration](../README.md#configuration) for supported environment variables and the deprecated vendor aliases.
`AWX_AXI_LIVE` and `AWX_AXI_RECORD` remain test controls, and `AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS` remains the §6.3 optional restriction.
The one exception is `AWX_AXI_API_BASE_PATH` for the §4.2 gateway case, which deliberately mirrors awxkit's own
`AWXKIT_API_BASE_PATH` under our prefix rather than reading a variable named for another tool.

## 4. Target version and version-sensitive surface

### 4.1 Verified against 24.6.1

The compatibility anchor is AWX 24.6.1.
Every fact in this document was read from that tag.
The values that the design hard-codes or asserts:

| Fact | Value at 24.6.1 |
| --- | --- |
| API root | `/api/v2/` |
| Default page size | 25 |
| `MAX_PAGE_SIZE` | 200 |
| Job statuses | `new`, `pending`, `waiting`, `running`, `successful`, `failed`, `error`, `canceled` |
| Active states | `new`, `pending`, `waiting`, `running` |
| Displayable stdout cap | 1048576 bytes |
| Per-event stdout cap | 1024 bytes |
| Token endpoint | `POST /api/v2/tokens/` |

Note the American single-`l` `canceled` on the status value, alongside the `canceled_on` timestamp field.
awx-axi never emits `cancelled`.

### 4.2 The surfaces that move between versions

- **Auth and base path.**
  24.6.1 authenticates directly against the controller and mints tokens at `/api/v2/tokens/`.
  AAP 2.5 and later front the controller with a platform gateway, move the controller API under
  `/api/controller/v2/`, and move token issuance to the gateway; this is why awxkit grew
  `AWXKIT_API_BASE_PATH`.
  awx-axi handles this by **probing `GET /api/`** for the advertised version list on the first home invocation and caching the resolved base path, with `AWX_AXI_API_BASE_PATH` as an explicit override that skips this request.
  Discovery also reads **`GET <resolved-api-base-path>ping/`** for the controller *release*, because
  `GET /api/` advertises the API version list and never the release, and the home header in §8.1 names the
  release.
  Both values are cached together, so the release costs one request on first use and nothing afterwards; at
  24.6.1 `ping` requires no authentication, so the probe also works before credentials are resolved.
  Both discovery reads are unauthenticated.
  The cache lives in `controllers/` under the tool's [state directory](../README.md#configuration), keyed separately by origin and API-path override.
  Explicit commands reuse the cached API path without performing discovery; before discovery they fall back to `/api/v2/` unless overridden.
  There is no automatic expiry or refresh; remove the corresponding cache file to rediscover metadata on the next home invocation after a controller upgrade or API-path change.
  Only 24.6.1 is verified and tested; a gateway-fronted controller is best-effort until someone runs the live
  suite against one.
- **`MAX_PAGE_SIZE` is operator-tunable.**
  It is a Django setting an administrator can raise in `/etc/awx/conf.d/`.
  awx-axi never assumes 200 is the ceiling; it requests the page size it wants and trusts the envelope, because
  AWX silently caps an oversized `page_size` rather than rejecting it (§4.3).
- **`/api/v2/dashboard/` is deprecated at 24.6.1.**
  The view carries `deprecated = True`.
  awx-mcp's `get_dashboard_stats` targets it.
  awx-axi computes its aggregates from filtered list counts instead (§8.1), so nothing in v1 depends on a
  deprecated endpoint.
- **Named URL formats are controller-specific and grow over time.**
  `NAMED_URL_FORMATS` is read-only and advertised at `/api/v2/settings/named-url/`.
  awx-axi resolves names by filtered query rather than by constructing named URLs (§7.3), which sidesteps the
  format entirely.

### 4.3 API behaviors the design must route around

These are not bugs to report; they are properties the client must handle.
Each is a named offline test in §11.2.

1. **An oversized `page_size` is silently capped, not rejected.**
   `Pagination.cap_page_size` rewrites the value in the `next` and `previous` links.
   A client that asks for 1000 and assumes it got 1000 will silently under-read.
   awx-axi therefore always paginates from the envelope's `next` link and never infers page boundaries.
2. **`?count_disabled` destroys the total count.**
   Its paginator hardcodes `count` to 200 and `num_pages` to 1, and the response omits `count`, `next`, and
   `previous` entirely.
   awx-axi **never sends it**, because the free total count is the whole basis of the `count: N of M total`
   line AXI §4 requires.
3. **On event endpoints, `limit` and `count` are mutually exclusive.**
   Passing `?limit=N` to a job-event list switches AWX to `LimitPagination`, which returns bare
   `{"results": [...]}` with no count at all.
   `job events` therefore uses `page_size`, not `limit`, so the total stays available.
4. **Oversized stdout returns HTTP 200 with an apology sentence as the body.**
   Above the 1 MiB display cap the endpoint returns 200 whose content is the English text
   "Standard Output too large to display (N bytes), only download supported for sizes over M bytes."
   For `format=json` that sentence arrives in `content` with `range` `{start: 0, end: 1, absolute_end: 1}`.
   A client that trusts the status code prints the apology as though it were playbook output.
   awx-axi detects the shape and raises `OUTPUT_TOO_LARGE` with a pointer to `--download` (§9.1).
5. **A named-URL lookup turns 403 into 404.**
   `api_exception_handler` rewrites a 403 to `Not found.` for any request that arrived through a named URL, to
   avoid leaking resource existence.
   So a named lookup cannot distinguish "does not exist" from "you cannot see it".
   §7.3's resolution strategy avoids named URLs partly for this reason, and §9.1's `NAME_NOT_FOUND` help text
   names permission as a possible cause.
6. **Launch silently drops fields the template does not prompt for.**
   Any field submitted without the matching `ask_*_on_launch` enabled is discarded and reported in
   `ignored_fields`, and the job runs anyway with different behavior than requested.
   This is the single most dangerous behavior for an agent, and §7.5 is the response to it.
7. **There are no sparse fieldsets.**
   No `?fields=` support exists anywhere in the API.
   Every list response carries the full serializer payload regardless of what awx-axi prints.
   awx-axi's minimal schemas save agent tokens, not controller bandwidth, and the design does not claim
   otherwise.
8. **Every URI without a trailing slash gets a 301.**
   All routes in awx-axi are written with the trailing slash so no request is ever redirected.

## 5. Auth model and credential handling

### 5.1 Resolution order

The credential migration supersedes the original environment-then-token-file resolution order.
See [configuration](configuration.md#selection-and-tls) for profile selection and SecretRefs, and [credentials](credentials.md#usernamepassword-login) for origin-bound storage.

Basic auth is **never** used for ordinary requests, even when login credentials are set.
It is used by `auth login` alone, to mint a token.
This keeps the password out of the request path of every other command, and it degrades gracefully on
controllers where an administrator has disabled basic auth.

The read-only live suite requires an externally supplied token in `AWX_AXI_TOKEN` and sends it as Bearer authentication for GET requests.
Minting a token is a `POST /api/v2/tokens/`, which the live-instance boundary forbids.
The live suite therefore never calls `auth login`; §6.5's transport enforcement refuses every non-GET request.

### 5.2 `auth login` is non-interactive

See [credentials](credentials.md#usernamepassword-login) for login credentials and [configuration](configuration.md) for profile setup and state storage.
It **never prompts**, per AXI §6.
With the variables unset it exits 2 and says which ones are missing.

The token value is never echoed to stdout, not even truncated.

Two version notes surface here as help text rather than silent failure: `ALLOW_OAUTH2_FOR_EXTERNAL_USERS` is
false by default, so an SSO-provisioned user cannot mint a token and gets a 403 with an explanation pointing at
an externally supplied PAT instead; and AWX's default token lifetime is effectively unbounded, so awx-axi does
not implement refresh.

### 5.3 No secret is ever a command-line argument

This rule is enforced structurally: **`core/flags.ts` rejects any flag
declaration whose name matches the secret pattern** (`token`, `password`, `secret`, `key`, `passphrase`) at
module load, so a future contributor cannot add `--token` without the CLI failing its own unit test.

Secrets reach awx-axi through the environment or through a `0600` file, never through `argv`, because `argv` is
visible in `ps` output, shell history, and agent transcripts.

See [configuration](configuration.md#named-profiles-and-secretrefs) for the current `auth status` contract.

## 6. Write surface and risk posture

Unlike a read-only tool, awx-axi v1 has writes.
This section is the framing that keeps them defensible.

### 6.1 Write risk tiers

**Tier 1 - operational writes. Previewed by default.**

`job cancel`, `job relaunch`, `template launch`, `workflow launch`, `project sync`, `inventory sync`,
`ad-hoc launch`, `approval approve`, `approval deny`, `system-job cancel`, `system-job-template launch`, and
`notification-template test`.

These are the actions an operator takes during an incident.
Each is reversible or repeatable in the ordinary course of operations.
A canceled job can be relaunched, a launched job can be canceled, and a sync can be re-run.
They change no AWX configuration, so the controller's own state is the same shape afterwards.
By default, these commands perform a dry run unless `--confirm` is explicitly passed.

Approvals deserve a note: approving a workflow step is *operationally* consequential because it releases
downstream automation, and it cannot be un-approved.
It stays in tier 1 anyway, because refusing it would make the approval inbox read-only and therefore useless,
and because AWX's own permission model already gates it to users with approval rights.

`ad-hoc launch` deserves the same note, more sharply. It runs an operator-supplied module with
operator-supplied arguments against an inventory, so unlike every other tier-1 command it is not bounded by a
reviewed job template. Three things stand between a mistake and a fleet-wide command run, and they are all
listed here because there is no fourth: it previews by default, it acts only when `--confirm` is passed without
`--dry-run`, and `AWX_AXI_READ_ONLY=1` refuses it at the transport seam before anything is sent. **Unlike the
tier-2 configuration writes, no narrowing switch restricts it** - the write is tagged `operational`,
so `AWX_AXI_ALLOW_CONFIG_WRITES=false` does not apply to it. That asymmetry is a deliberate decision of 2026-07-31,
not an omission.

awx-axi's contribution is to make the decision informed rather than blind: `approval show` prints what the step
gates and which workflow it belongs to before anyone approves it.

**Tier 2 - configuration writes. Restricted on request in core transport.**

The configuration-tagged surface includes create and edit for templates, workflows, projects, inventories, hosts, groups, inventory sources, schedules, organizations, execution environments, and non-secret notification-template changes.
It also includes template and workflow copies, workflow nodes and edges, bulk host creation, schedule enable and disable, group topology, and supported label, instance-group, execution-environment, and notification-template associations.
Configuration-tagged requests may use `POST`, `PUT`, or `PATCH`, and the risk tag, not the HTTP method, decides that `AWX_AXI_ALLOW_CONFIG_WRITES=false` refuses them.

These commands carry the same safety contract as tier 1: each prints the §6.2 preview instead of mutating by default, each mutates only with `--confirm`, and `AWX_AXI_READ_ONLY=1` still refuses it at the transport seam (§6.5).
With no setting the controller's permissions decide, and `AWX_AXI_ALLOW_CONFIG_WRITES=false` turns the whole tier off.

**Tier 3 - destructive and security-sensitive writes. Restricted on request in core transport.**

Delete-tagged operations include deletion of templates, workflows and workflow nodes, projects, inventories, hosts and bulk host sets, groups, inventory sources, schedules, organizations, execution environments, notification templates, credentials, users, and teams.
`AWX_AXI_ALLOW_DELETES=false` refuses them even when AWX implements the delete operation as `POST`, as with bulk host deletion.

Security-tagged operations include credential create, edit, and copy; secret-bearing notification-template changes; user and team management; token creation and revocation; role grants and revocations; user, admin, team, and credential associations; and copies that can preserve sensitive configuration.
`AWX_AXI_ALLOW_SECURITY_WRITES=false` refuses them regardless of HTTP method.
Both classes retain the mandatory default dry-run behavior and require `--confirm`, and `AWX_AXI_READ_ONLY=1` overrides every switch.

**The raw `api` passthrough**

The maintainer decision of 2026-11-30 reserves the `passthrough` risk tag for raw `api post|put|patch|delete` requests.
`HttpTransport` applies the read-only check to this tag and skips journal handling.
Outside a hosted run it also applies the switch for the raw write's kind, derived from its method, path and body, so raw and named writes obey the same setting.
A hosted run keeps only the read-only check for raw writes, as before, because Artium grants them.
See [raw API writes](safety.md#raw-api-writes) for the user-facing policy.

### 6.2 Dedicated mutations preview by default

Dedicated domain mutations default to a dry run unless `--confirm` is explicitly passed.
`--dry-run` forces a preview even with `--confirm`.
The dry run prints exactly what would be sent, resolving names to ids, without issuing the mutation:

```
$ awx-axi template launch "Deploy web tier" --limit db-02
dry_run:
  action: launch
  template: 12 (Deploy web tier)
  inventory: 3 (Production)
  limit: db-02
  would_send: POST job_templates/12/launch/
help[1]: Re-run with --confirm to launch
```

This exists because an agent that resolved the wrong template by name should discover that before starting a playbook.

### 6.3 Credential passwords: a private file, restricted on request

Some templates need a credential password at launch: a vault password, an SSH key unlock, a become password.
AWX reports these in `passwords_needed_to_start`.

Without a private passwords file v1 **refuses to launch such a template**, with `LAUNCH_INPUT_REQUIRED` and an explanation.
Supplying the value would mean carrying a secret, and §5.3 forbids the obvious channel.

The private channel, mirroring awx-mcp's approach:

- `AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=false` refuses credential passwords. With no setting they are allowed, except in a hosted run, which keeps the earlier requirement of `AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=1`.
- Values are read from a `0600` file named by `--credential-passwords-file <path>`, as a JSON object keyed by
  the password names AWX asked for.
- The file path is a flag; the values never are.
- awx-axi verifies the file's mode before reading it and refuses a world-readable or group-readable file.
- The values are never echoed, not in `--dry-run`, not in an error, not in a suggestion.

### 6.4 Redaction of log output

AWX applies `UriCleaner.remove_sensitive` to project-update output **only on the download renderer**, not on
the ordinary `txt`, `ansi`, or `json` stdout paths that awx-axi reads.
awx-axi therefore applies its own redaction (`core/redact.ts`) to every log body it prints, replacing
credentials embedded in SCM URLs and anything matching AWX's own `$encrypted$` marker.
Those SCM, `AccountKey=` and `sig=` values, and values under secret-named fields, are secrets the controller returned: they stay hidden unless `showSecrets: true` or `AWX_AXI_SHOW_SECRETS=1` shows them, as [safety](safety.md#credentials-and-data-flow) describes.
Redaction is applied on the way to stdout, and the redaction pass is unit-tested against a fixture containing a
`https://user:token@github.com/...` remote.

### 6.5 The live-instance boundary: read-only, enforced in code

Ordinary validation uses synthetic fixtures and follows §11.1's offline boundary: no traffic to any AWX controller or other vendor endpoint, except installing the packed package and its declared dependencies from the public npm registry in the package test.
See [CONTRIBUTING.md](../CONTRIBUTING.md) for the package-install network requirement.
Live smoke tests, when separately authorized, are restricted to GET requests.
Minting a token is a POST and is also forbidden under that boundary; §5.1 describes the supplied-token authentication.

`AWX_AXI_READ_ONLY=1` makes `HttpTransport` refuse every non-GET request before issuing it, raising `READ_ONLY_VIOLATION`.
The live harness sets this variable unconditionally.
The transport enforces the optional configuration, deletion and security restrictions for their risk tags.
The raw API domain checks the [passthrough request safeguards](safety.md#raw-api-writes) before handing a write to the transport.
Tests verify write refusal and that the live suite issues no non-GET requests.
Credentials and controller-specific values must never appear in fixtures, logs, reports, or committed files.

## 7. Command surface

### 7.1 Top level

```
awx-axi                              home view: what is running, what needs a decision, what broke
awx-axi job        <subcommand>       the unified run surface
awx-axi template   <subcommand>       job templates: the launch enabler
awx-axi workflow   <subcommand>       workflow job templates and node rollups
awx-axi approval   <subcommand>       the workflow approval inbox
awx-axi ad-hoc     <subcommand>       inspect and launch ad hoc commands
awx-axi project    <subcommand>       projects and SCM syncs
awx-axi inventory  <subcommand>       inventories, groups, hosts, sources, updates
awx-axi system-job-template <subcommand>  maintenance job templates
awx-axi system-job <subcommand>         system job runs and related details
awx-axi auth       login|status|logout
awx-axi setup      hooks
awx-axi update                        reserved by axi-sdk-js
```

11 nouns.
`job` carries the most weight deliberately, per §7.2.

### 7.2 `job` - one noun for everything AWX runs

AWX models playbook jobs, workflow jobs, project updates, inventory updates, ad hoc commands, and system jobs
as subclasses of one unified job, listed together at `/api/v2/unified_jobs/`.
awx-axi exposes that as one noun rather than six.

```
awx-axi job list                     [--status] [--type] [--template] [--failed] [--since] [--limit] [--fields]
awx-axi job show <id>                [--type]
awx-axi job stdout <id>              [--tail N | --lines A-B] [--full] [--download <path>] [--ansi] [--type]
awx-axi job events <id>              [--failed] [--host] [--task] [--limit] [--type]
awx-axi job hosts <id>               per-host ok/changed/failed/unreachable rollup
awx-axi job cancel <id>              [--dry-run] [--type]
awx-axi job relaunch <id>            [--failed-only] [--dry-run] [--type]
awx-axi job watch <id>               [--timeout 600] [--interval 5] [--type]
```

`--type` accepts `job` (default for `list`), `workflow`, `project-update`, `inventory-update`, `ad-hoc`,
`system`, and `all`.

**Type resolution.**
`/api/v2/unified_jobs/` has no detail endpoint, so `job show 1839` cannot GET a unified job directly; it needs
the concrete type to pick `/api/v2/jobs/1839/` versus `/api/v2/workflow_jobs/1839/`.
awx-axi resolves it with one filtered list request (`/api/v2/unified_jobs/?id=1839`), reads `type` from the
single result, and then GETs the typed endpoint.
Passing `--type` skips that request.
The cost is documented in §7.11 rather than hidden.

This collapse is what lets one command answer a question that spans kinds.
`awx-axi job list --type all --failed --since 2h` answers "what broke in the last two hours" across playbook
jobs, workflow runs, and SCM syncs in a single call, which is not expressible in awx-mcp without four separate
list tools and a client-side merge.

`--status` matches **one exact AWX status**, or `all`; an unrecognized value is a `VALIDATION_ERROR` (§9.1)
rather than a silent empty result.
`--failed` is a separate flag precisely because it is **not** a status: it maps to AWX's own `?failed=true`,
which matches the whole failed family and so covers both `failed` and `error`.
Keeping them separate is what makes `--status` predictable enough to reject unknown values.

It also means there is exactly one log command, one cancel command, and one watch command in the whole CLI.
A project sync's output is `job stdout <sync-id>`, not a separate `project logs`.

### 7.3 Resolving objects by name

Every command that takes an object accepts a numeric id or a name.

Names resolve by **filtered query**, not by named URL: `?name=<value>` for an exact match, falling back to
`?name__iexact=<value>`.
Two reasons, both from §4.3: a named-URL 403 is indistinguishable from a 404, and named URL formats vary by
controller and grow between releases.
A filtered query returns a count, which lets awx-axi tell the three cases apart honestly:

- exactly one match: proceed.
- zero matches: `NAME_NOT_FOUND`, exit 1, with a help line suggesting the matching `list --search` command and
  noting that a name invisible to this user looks identical to a name that does not exist.
- more than one match: `AMBIGUOUS_NAME`, exit 2, printing the candidates with their ids and organizations so
  the correction takes one turn.

```
$ awx-axi template launch "Deploy web tier"
error: 2 job templates are named "Deploy web tier"
code: AMBIGUOUS_NAME
candidates[2]{id,name,organization}:
  12,Deploy web tier,Production
  41,Deploy web tier,Staging
help[1]: Re-run with the id, e.g. `awx-axi template launch 12`
```

AWX's own compatibility behavior here is worth not copying: a legacy bare-name named URL for a job template
returns the **oldest** match on a collision.
awx-axi refuses instead, because silently picking one of two production templates is exactly the failure AXI §6
exists to prevent.

### 7.4 `template` - the launch enabler

```
awx-axi template list                [--project] [--search] [--limit] [--fields]
awx-axi template show <id|name>
awx-axi template survey <id|name>
awx-axi template launch <id|name>    [--limit] [--tags] [--skip-tags] [--extra-vars] [--inventory]
                                     [--scm-branch] [--verbosity] [--job-type] [--diff]
                                     [--wait] [--timeout] [--dry-run]
```

`template show` reports what the template will and will not accept at launch, because that is the question
asked immediately before launching:

```
$ awx-axi template show 12
template:
  id: 12
  name: Deploy web tier
  project: 4 (infra-playbooks)
  playbook: deploy/web.yml
  inventory: 3 (Production)
  last_run: 1841 running
  credentials[2]{id,name,kind}:
    5,ssh-prod,ssh
    9,vault-main,vault
  notifications_started[1]: 11 (email-ops)
  notifications_success: []
  notifications_error[1]: 11 (email-ops)
  extra_var_names[2]: environment,db_password
  prompts_on_launch[3]: limit,job_tags,extra_vars
  survey: enabled, 2 required questions
  needs_at_launch: none
help[2]: Run `awx-axi template survey 12` for the survey questions,Run `awx-axi template launch 12 --limit <hosts>` to launch
```

`prompts_on_launch` is the derived list of fields whose `ask_*_on_launch` is true.
It is the field that makes §7.5 possible, and it is in the default schema rather than behind `--fields`
precisely because launching without it is how an agent gets silently wrong behavior.

### 7.5 Launch preflight: the answer to silently ignored fields

AWX's launch endpoint discards any submitted field the template does not prompt for, reports it in
`ignored_fields`, and runs the job anyway.
An agent that passes `--limit db-02` to a template with `ask_limit_on_launch` disabled gets a **successful
launch against every host in the inventory**.

AXI §6 requires failing loud on input that will not take effect.
So every launch does a **preflight `GET .../launch/`** first, which reports `can_start_without_user_input`,
`passwords_needed_to_start`, `variables_needed_to_start`, and the `ask_*` flags.
awx-axi compares the caller's flags against that and **refuses before any side effect**:

```
$ awx-axi template launch 18 --limit db-02
error: template 18 does not accept --limit at launch; the job would run against the whole inventory
code: LAUNCH_WOULD_IGNORE_INPUT
ignored[1]{flag,reason}:
  --limit,ask_limit_on_launch is disabled on this template
help[2]: Run `awx-axi template launch 18` to launch with the template's own limit,Run `awx-axi template show 18` to see which flags this template accepts
```

Exit 2, since this is a usage error against this particular template.
The preflight is not optional and there is no flag to skip it: one cheap GET is worth strictly less than one
wrong playbook run, and an agent given the choice will skip it.

The preflight also catches the two cases that would otherwise cost a wasted round trip: a required survey
variable that was not supplied becomes `LAUNCH_INPUT_REQUIRED` before the POST, and a template needing a
credential password hits the §6.3 refusal before the POST.

**The race still gets handled.**
If someone toggles an `ask_*` flag between the preflight and the POST, the response can still carry a non-empty
`ignored_fields`.
At that point the job is running, so awx-axi exits **0** and reports it prominently rather than exiting
non-zero:

```
$ awx-axi template launch 18 --limit db-02
job:
  id: 1844
  template: 18 (Nightly patch)
  status: pending
warning: 1 field was ignored by the controller and the job is running without it
ignored[1]{field,submitted}:
  limit,db-02
help[2]: Run `awx-axi job cancel 1844` if this is not what you wanted,Run `awx-axi job watch 1844` to follow it to completion
```

Exiting non-zero here would be worse than the warning: an agent that reads a failure exit code while a job is
actually running is liable to launch it again.
The first help line is the cancel command for exactly that reason.

### 7.6 `workflow`

```
awx-axi workflow list                [--search] [--limit] [--fields]
awx-axi workflow show <id|name>
awx-axi workflow survey <id|name>
awx-axi workflow launch <id|name>    [--extra-vars] [--limit] [--scm-branch] [--wait] [--timeout] [--dry-run]
awx-axi workflow nodes <run-id>      the full node graph for one workflow run
```

Workflow **runs** live under `job` (§7.2), so there is no singular/plural pair like `workflow job` next to
`workflow jobs` for an agent to confuse.
`job show <workflow-run-id>` carries the node rollup inline (§8.3), and `workflow nodes` is the escape hatch
for the full graph with the success, failure, and always edges.

### 7.7 `approval` - an inbox, at top level

```
awx-axi approval list                [--include-decided] [--limit]
awx-axi approval show <id>
awx-axi approval approve <id>        [--confirm] [--dry-run]
awx-axi approval deny <id>           [--confirm] [--dry-run]
```

Approvals are promoted to a top-level noun rather than living under `workflow` because they are the one thing in
AWX that is *waiting on a human decision*, which makes them an inbox.
`approval list` defaults to pending only; `--include-decided` includes decided ones.
See [migration guidance](configuration.md#migration) for the former `--all` spelling.
The home view surfaces the pending count for the same reason.

`approval show` prints what the step gates before anyone decides:

```
$ awx-axi approval show 57
approval:
  id: 57
  name: Prod release gate
  workflow: 1840 (Release pipeline)
  status: pending
  requested: 2026-07-27T14:02:11Z
  timeout: 3600
  expires: 2026-07-27T15:02:11Z
  blocks[2]{node,template}:
    9,Deploy web tier
    10,Smoke test
help[2]: Run `awx-axi approval approve 57` to preview releasing the 2 downstream steps,Run `awx-axi approval deny 57` to preview failing the workflow at this step
```

Both suggestions name the bare command deliberately: it prints the §6.2 preview rather than deciding the gate,
and the preview's own suggestion is to re-run with `--confirm`. Approving is irreversible, so the informed path
is preview first and opt in second.

`blocks` comes from the workflow job's node list, and it is the difference between an informed approval and a
blind one.

### 7.8 `project`

```
awx-axi project list                 [--search] [--limit] [--fields]
awx-axi project show <id|name>
awx-axi project playbooks <id|name>
awx-axi project updates <id|name>    [--limit]
awx-axi project roles <id|name>
awx-axi project sync <id|name>       [--wait] [--timeout] [--dry-run]
```

The verb is `sync`, not `update`, so it cannot be read as "modify the project record".
A sync's log is `job stdout <sync-id>` (§7.2), and its progress is `job watch <sync-id>`.

### 7.9 `ad-hoc` - inspect and run ad hoc commands

```
awx-axi ad-hoc list                  [--search] [--limit]
awx-axi ad-hoc show <id>
awx-axi ad-hoc events <id>           [--host] [--task] [--limit]
awx-axi ad-hoc stdout <id>           [--tail N | --lines A-B]
awx-axi ad-hoc launch [<inventory>]  [--inventory <i|name>] [--module-name <m>] [--module-args <a>]
                                     [--credential <c|name>] [--limit <hosts>] [--extra-vars '<json>']
                                     [--verbosity 0-5] [--wait] [--timeout <s>] [--confirm] [--dry-run]
```

The read subcommands are an inspector for ad hoc command runs, parallel to `job`, so operators can jump to
command details without first narrowing by unified job type.
`--module` and `--args` are accepted as aliases for `--module-name` and `--module-args`.

`ad-hoc launch` issues `POST ad_hoc_commands/` and is the one command in v1 that executes operator-supplied
code on managed hosts. It previews by default; it acts only when `--confirm` is passed without `--dry-run`; and
`AWX_AXI_READ_ONLY=1` refuses it before anything is sent. **No narrowing switch covers it**, unlike
the §6.1 tier-2 configuration writes - see the tier-1 discussion in §6.1 for why that asymmetry is deliberate.

### 7.10 `job watch` - bounded polling

```
$ awx-axi job watch 1843 --timeout 300
job:
  id: 1843
  name: Deploy web tier
  status: failed
  elapsed: 64.2
  hosts: 3 total, 1 failed, 2 ok
  waited: 68s
help[2]: Run `awx-axi job stdout 1843` for the tail of the output,Run `awx-axi job relaunch 1843 --failed-only` to retry the failed host
```

Polling, not websockets (§2).
The loop reads `status` and stops when it leaves AWX's active set (`new`, `pending`, `waiting`, `running`) -
awx-axi uses AWX's own definition rather than a hard-coded list, per §3.3.

`--interval` defaults to 5 seconds with exponential backoff to 30 for long runs, so a two-hour job costs
roughly 250 requests rather than 1440.
`--timeout` defaults to 600 seconds and is a hard ceiling: on expiry awx-axi exits 1 with `WATCH_TIMEOUT`, the
last observed status, and the command to resume watching.
It never blocks unbounded, because an agent that hangs is worse than one that reports a timeout.

Exit code follows the job: `successful` exits 0, `failed`, `error`, and `canceled` exit 1.
This is the one place where exit code reflects the *watched job's* outcome rather than the command's own, and it
is deliberate: `awx-axi job watch` is what a caller puts in a script that should fail when the playbook fails.
`--wait` on the launch commands is the same loop, so `template launch 12 --wait` launches and returns the
outcome in one call.

### 7.11 Request cost per command

Published because AXI §4's whole argument is that a follow-up call is the expensive thing, and a design that
hides its own call count cannot be held to that.

Counts price the **id** form of each command.
Every `<id|name>` argument adds **one** resolve query when a name is passed instead (§7.3), so
`template launch "Deploy web tier"` is 3 and `--wait` on it is 3 + N.
`type resolve` below is a different thing: it is the unified-job type lookup, which is needed even when the id
is numeric.

| Command | Requests | Note |
| --- | --- | --- |
| home view | 3 | running jobs, pending approvals, recent failures; without cached metadata: 5, or 4 with an explicit API-path override (§4.2) |
| `job list` | 1 | |
| `job show` (playbook) | 3 | type resolve, detail, host summaries |
| `job show` (failed playbook) | 4 | plus failed events for the task rollup |
| `job show --type job` | 2 | `--type` skips the resolve |
| `job show` (workflow run) | 3 | type resolve, detail, node list for the rollup |
| `job stdout` | 2 | type resolve, ranged stdout |
| `job cancel` | 2 | type resolve, POST; 3 when the POST returns 405 and the state must be read |
| `job watch` | 1 + N | one poll per interval |
| `template launch` | 2 | preflight GET, launch POST |
| `template launch --wait` | 2 + N | plus the poll loop |
| `approval approve` | 1 | 2 when the POST returns 400 and the decision must be read |
| `project sync` | 1 | POST; 2 on a 405 |

## 8. Output format

TOON on stdout, produced by `axi-sdk-js`'s CLI loop: a command handler **returns** a string or a plain object
and `runAxiCli` encodes it through `@toon-format/toon`'s `encode`.
awx-axi never imports an encoder helper, because at the pinned 0.1.8 there is none to import: `dist/index.js`
re-exports only `cli`, `errors`, `hooks`, and `update`, and the package's `exports` map admits no subpath, so
`renderOutput`, `errorOutput`, `renderError`, and `homeHeaderOutput` are reachable only by the loop itself
(§16).
Rendering by return value rather than by call is therefore the only shape available, and it is also the one
the other installed AXI tools use.

Three encoder facts were verified empirically against the pinned encoder rather than assumed from the spec,
because they change what the output can look like:

1. **A multi-line string encodes to one quoted line with `\n` escapes.**
   `content: "PLAY [web] ***\nTASK [ping] ***\nok: [db-02]\n"`.
   An array of lines is worse: primitive arrays encode inline, so 200 log lines become one comma-joined line
   with every embedded quote escaped.
   §8.4 is the consequence.
2. **`help[N]` encodes inline, comma-joined, on a single line.**
   The multi-line form in the AXI skill's examples is illustrative, not what `encode` emits.
   awx-axi accepts the encoder's form rather than hand-rolling TOON, which is also what the installed
   `lavish-axi` does.
   The practical consequence is a real budget on suggestions: two or three short ones, never five long ones.
3. **The keyed tabular form is not available at the pinned encoder version.**
   `{a: {x: 1}, b: {x: 2}}` encodes as nested objects, not `[2:]{x}:`.
   The pinned `@toon-format/toon` is 2.3.1, which develops against spec v3.3, while the published spec is
   v4.1.
   No output shape in this document depends on a v4-only form, and the version is pinned exactly rather than
   caret-ranged so an encoder upgrade is a deliberate, reviewed change with its own snapshot-test diff.

### 8.1 Home view

The home view is also the session-hook payload (§13), so it loads on every agent session and its token budget
is the tightest in the CLI.
Three blocks, hard-capped at 5 running, 5 pending approvals, and 3 failures from the last 24 hours, in 3 list requests, plus any first-use discovery (§4.2):

```
$ awx-axi
bin: ~/.local/bin/awx-axi
description: Inspect and run AWX automation from the shell
controller: awx.example.com (AWX 24.6.1)
running[2]{id,name,status,elapsed}:
  1841,Deploy web tier,running,142
  1842,Nightly patch,waiting,0
approvals[1]{id,workflow,waiting}:
  57,Release pipeline,18m
failures[2]{id,name,status,finished}:
  1839,Deploy db tier,failed,"2026-07-27T13:41:02Z"
  1837,"Patch: all hosts",error,"2026-07-27T12:10:44Z"
help[3]: Run `awx-axi job show <id>` for a job's result,Run `awx-axi approval show <id>` to see what it gates,Run `awx-axi template list` to see what can be launched
```

The aggregates come from filtered list counts, never from the deprecated dashboard endpoint (§4.2).

A quiet controller states the zeros rather than printing nothing, per AXI §5:

```
$ awx-axi
bin: ~/.local/bin/awx-axi
description: Inspect and run AWX automation from the shell
controller: awx.example.com (AWX 24.6.1)
running: 0 jobs running
approvals: 0 approvals pending
failures: 0 failures in the last 24h
help[2]: Run `awx-axi job list` for recent job history,Run `awx-axi template list` to see what can be launched
```

### 8.2 List output

Default schemas are 4 fields.
When the server provides an envelope `count`, list output preserves that total rather than inferring it from returned rows.
Collections assembled across endpoints, such as `inventory updates`, do not claim a combined server total.

```
$ awx-axi job list --failed --limit 3
count: 3 of 47 total
pagination:
  max_rows: 3
  max_pages: 100
  pages: 1
  stop: row-budget
  truncated: true
  next: /api/v2/jobs/?page=2&page_size=3
  partial_page: false
jobs[3]{id,name,status,finished}:
  1839,Deploy db tier,failed,"2026-07-27T13:41:02Z"
  1838,"Sync inventory, nightly",failed,"2026-07-27T13:02:00Z"
  1837,"Patch: all hosts",error,"2026-07-27T12:10:44Z"
help[2]: Run `awx-axi job show <id>` for the failure detail,Run `awx-axi job stdout <id>` for the playbook output
```

Default limits are set from how AWX is actually used, not from the API's page size: 20 for `job list` (a
history scan), 100 for `template list`, `workflow list`, and `project list` (an agent wants the whole
inventory of launchable things in one call), 50 for `job events`.
`--fields` extends the schema from a per-subcommand allowlist; an unknown field name is a `VALIDATION_ERROR`
listing the valid names.

User-facing lists use the shared row/page-budget policy described in [output behavior](output.md#collections): a hard positive `--limit` ceiling, and `--all` with an optional `--max-rows` budget on supported commands.
Budgeted results disclose the budgets, pages read, stop reason, truncation, next page link, and whether the final page was only partially returned.
The next page link is not a lossless cursor when `partial_page` is true; see [output behavior](output.md#collections) for continuation guidance and assembled inventory-update output.

Complete empty results state the zero with the filter that produced it (count and pagination metadata omitted here):

```
$ awx-axi job list --status failed --since 24h
jobs: 0 failed jobs in the last 24h
help[1]: Run `awx-axi job list --status all` for all recent jobs
```

An incomplete walk with no returned rows states that the collection is incomplete instead of claiming there are no matches.

### 8.3 Detail output and pre-computed aggregates

`job show` spends one extra request on the host rollup, and a second on failed events when the job failed,
because those are the two things a caller asks for next essentially every time:

```
$ awx-axi job show 1839
job:
  id: 1839
  type: job
  name: Deploy db tier
  status: failed
  template: 13 (Deploy db tier)
  launched_by: btsai
  started: "2026-07-27T13:39:58Z"
  elapsed: 64.2
  hosts: 3 total, 2 ok, 1 failed, 0 unreachable
  failed_tasks[1]{host,task}:
    db-02,Restart postgresql
  stdout: 4212 lines
help[2]: Run `awx-axi job stdout 1839` for the tail of the output,Run `awx-axi job relaunch 1839 --failed-only` to retry only db-02
```

For a workflow run the same command carries the node rollup, which AWX makes free: each node's
`summary_fields` already contains its job status and template name, so the whole graph state costs one request
and no per-node follow-up.

```
$ awx-axi job show 1840
job:
  id: 1840
  type: workflow_job
  name: Release pipeline
  status: running
  elapsed: 1204.5
  nodes: 6 total, 3 successful, 1 running, 1 pending approval, 1 not run
  blocked_on[1]{node,approval}:
    8,57
help[2]: Run `awx-axi approval show 57` to see what is blocking it,Run `awx-axi workflow nodes 1840` for the full node graph
```

`blocked_on` is the derived field that answers "why has this been running for twenty minutes", which is the
actual question behind a stalled workflow.

### 8.4 Log output: a raw region after a TOON header

Log text does not go through the encoder, for the reason verified in §8: a 200-line body becomes one
unreadable escaped line, and token cost rises rather than falls.

A handler that returns a **string** has it written through verbatim instead of encoded, which is the sanctioned
seam.
So `job stdout` emits an encoded header, then the literal `stdout:` marker, then the **raw log body**, then an
encoded help block:

```
$ awx-axi job stdout 1839
job_stdout:
  id: 1839
  name: Deploy db tier
  status: failed
  lines: 4013-4212 of 4212
stdout:
PLAY [db] **********************************************************
TASK [Restart postgresql] ******************************************
fatal: [db-02]: FAILED! => {"changed": false, "msg": "Unit not found"}
PLAY RECAP *********************************************************
db-02  : ok=3  changed=1  unreachable=0  failed=1
help[2]: Run `awx-axi job stdout 1839 --lines 1-200` to read from the start,Run `awx-axi job events 1839 --failed` for the failing tasks only
```

The region between `stdout:` and the `help` line is **raw text, not TOON**, and that is a deliberate,
documented exception rather than an oversight.
It is the one place in the CLI where output is not encoder-produced.
The header carries the line range and total so AXI §3's "how much am I missing" is answered in machine-readable
form, and the raw region stays readable.

**The default is the tail, not the head.**
`--tail 200` is the default because a failed playbook's cause is at the end; `--lines 1-200` reads from the
start; `--full` requests everything, which is the case §9's `OUTPUT_TOO_LARGE` guards.
`--download <path>` writes the body to a file through the download renderer, which is the only endpoint that
bypasses AWX's 1 MiB display cap.

Every log body passes through the §6.4 redaction pass on the way out.

### 8.5 Mutation output

A mutation prints the resulting object plus the next step, never a bare success message:

```
$ awx-axi job cancel 1841
job:
  id: 1841
  name: Deploy web tier
  status: canceled
  elapsed: 154.8
help[1]: Run `awx-axi job relaunch 1841` to run it again
```

And the idempotent no-op case, which AXI §6 requires be an exit-0 acknowledgement rather than an error:

```
$ awx-axi job cancel 1839
job: 1839 already finished (failed), nothing to cancel (no-op)
help[1]: Run `awx-axi job relaunch 1839` to run it again
```

Producing that line requires the §9.2 disambiguation: AWX answers the cancel with a bare 405, so awx-axi reads
the job's state to find out *why* before it can say anything true.

## 9. Errors and exit codes

Errors are TOON on **stdout**.
A command constructs an `AxiError` from `axi-sdk-js` carrying the message, the stable code, and the help lines,
and throws it; `runAxiCli` catches it, renders the block below, and sets the exit code.

```
error: <what went wrong>
code: <STABLE_CODE>
help[N]: <actionable next command>,<another>
```

Exit codes: `0` success including empty results and no-ops, `1` error, `2` usage error.
`exitCodeForError` returns 2 for the literal code `VALIDATION_ERROR` and 1 for everything else, so it cannot
by itself serve the three other codes in §9.1 that must exit 2: `AMBIGUOUS_NAME`, `LAUNCH_WOULD_IGNORE_INPUT`,
and `LAUNCH_INPUT_REQUIRED`.
awx-axi therefore passes its own `formatError` to `runAxiCli` - a documented option on `AxiCliOptions` that
returns the rendered output and the exit code together - and maps those four codes to 2 there.
The alternative, collapsing the three into `VALIDATION_ERROR`, is rejected: the stable code is the part an
agent branches on, and §9.1 exists to keep it stable.

See [errors and exits](output.md#errors-and-exits) for stdout, stderr and structured response diagnostics.

### 9.1 Error code table

| Code | Cause | Exit |
| --- | --- | --- |
| `VALIDATION_ERROR` | Unknown flag or subcommand, missing required argument, malformed `--lines` range, non-positive `--limit`, unknown `--type` or `--fields` name, `--extra-vars` that is neither valid JSON nor valid YAML, mutually exclusive flags | 2 |
| `AMBIGUOUS_NAME` | A name matched more than one object; candidates are printed | 2 |
| `LAUNCH_WOULD_IGNORE_INPUT` | Preflight found a submitted field the template does not prompt for (§7.5) | 2 |
| `LAUNCH_INPUT_REQUIRED` | Preflight found unsatisfied `variables_needed_to_start`, or a credential password is needed without a private file or with the §6.3 restriction set | 2 |
| `AUTH_REQUIRED` | No credential resolved, or the controller returned 401 | 1 |
| `CONFIG_INVALID` | Invalid profile configuration, origin, SecretRef, boolean setting or stored binding; private-file lock timeout | 1 |
| `CONFIG_INSECURE` | Unsafe file ownership, permissions or type, or failure to protect a private file | 1 |
| `CONFIG_MOVED` | Config is absent and a legacy token file exists; help points to the new profile format | 1 |
| `PROFILE_REQUIRED` | No profile can be selected | 1 |
| `PROFILE_AMBIGUOUS` | Multiple profiles exist without a selection or default | 1 |
| `PROFILE_NOT_FOUND` | An explicitly selected profile is not configured | 1 |
| `FORBIDDEN` | 403: authenticated but not permitted, including a user who cannot approve | 1 |
| `INVALID_RESPONSE` | Invalid controller discovery response, string body from a successful JSON request, or malformed collection envelope, including name and unified-job lookups; see [response diagnostics](output.md#errors-and-exits) | 1 |
| `NOT_FOUND` | 404 on a numeric id | 1 |
| `NAME_NOT_FOUND` | A name matched zero objects; help notes that an invisible object is indistinguishable from a missing one | 1 |
| `LAUNCH_REJECTED` | 400 from a launch endpoint, with AWX's field errors translated | 1 |
| `ALREADY_DECIDED` | Approve on a denied approval, or deny on an approved one: the requested state cannot be reached | 1 |
| `SYNC_UNAVAILABLE` | 405 from project sync because the project has no SCM source to sync from | 1 |
| `OUTPUT_TOO_LARGE` | Output above AWX's display cap (§4.3 case 4) | 1 |
| `WATCH_TIMEOUT` | `job watch` or `--wait` exceeded `--timeout`; the last observed status is reported | 1 |
| `CONTROLLER_UNREACHABLE` | DNS failure, connection refused, or connect timeout | 1 |
| `TLS_UNTRUSTED` | Certificate verification failed | 1 |
| `SERVER_BUSY` | 502, 503, or 504 after backoff exhausted | 1 |
| `SERVER_ERROR` | 500 | 1 |
| `READ_ONLY_VIOLATION` | A mutating request was attempted while the §6.5 read-only flag was set; the method and route are named and nothing was sent | 1 |
| `CONFIG_WRITES_DISABLED` | A configuration write was attempted while configuration writes were disabled | 1 |
| `DELETE_WRITES_DISABLED` | A delete operation was attempted while delete operations were disabled | 1 |
| `SECURITY_WRITES_DISABLED` | A security write was attempted while security writes were disabled | 1 |
| `UNKNOWN` | Anything unmapped | 1 |

For `host inspect`, any ambiguous selector makes the batch exit 2, even if other selectors have incomplete details.
The selector's `AMBIGUOUS_NAME` result includes inventory-bearing candidates before any detail reads for that selector.
Other incomplete batch details exit 1; a complete batch exits 0.

Two outcomes are deliberately **not** in this table, because they are exit-0 no-ops per AXI §6:
cancelling a job that already finished, and approving an approval that is already approved.

### 9.2 The 405 disambiguation

AWX answers both "this job already finished" and "this project can never be synced" with a bare **405 Method
Not Allowed** and no body.
Printing 405 to an agent is useless, and guessing is worse.
So a 405 on a tier-1 write triggers **one follow-up read** of the object's current state, and the outcome
splits:

| Command | Object state after the 405 | Result |
| --- | --- | --- |
| `job cancel` | Terminal status | exit 0, `already finished (<status>), nothing to cancel (no-op)` |
| `job cancel` | Active status | exit 1, `SERVER_ERROR`: a cancelable job refused cancellation |
| `project sync` | A sync already running | exit 0, no-op naming the running sync's id |
| `project sync` | `scm_type` empty | exit 1, `SYNC_UNAVAILABLE`: this project has no SCM source |

The extra request is the price of telling the truth, and §7.11 publishes it.

### 9.3 Translation, not passthrough

Raw AWX payloads never reach stdout.
`core/errors.ts` holds a pattern table keyed on status code plus body shape, mapping to an `AxiError` whose
message and suggestions reference `awx-axi` commands only, never `awx`, never a REST route.

AWX's three body shapes are handled explicitly: a field-error dict `{"field": ["message"]}`, the non-field key
`__all__`, and a permission `{"detail": "..."}`.

```
$ awx-axi template launch 12 --extra-vars '{"env":"prod"}'
error: template 12 rejected the launch: survey question "approver" is required
code: LAUNCH_REJECTED
help[2]: Run `awx-axi template survey 12` to see the required questions,Re-run with --extra-vars '{"env":"prod","approver":"<name>"}'
```

```
$ awx-axi job stdout 1839 --full
error: this job's output is 3.2 MB, above the controller's 1.0 MB display limit
code: OUTPUT_TOO_LARGE
help[2]: Run `awx-axi job stdout 1839 --download ./1839.log` to fetch the whole thing,Run `awx-axi job events 1839 --failed` for the failing tasks only
```

Neither remedy is a narrower read of the same endpoint, and that is deliberate.
The 1 MiB check in §4.3 case 4 is applied to the **whole** body before any range is honored: the oversized
response comes back with `range` `{start: 0, end: 1, absolute_end: 1}` whatever `start_line` and `end_line`
asked for.
So `--tail 200` on a 3.2 MB job re-trips the same cap and returns the same error, which would put an agent in a
retry loop.
`--download` is the only escape from the cap (§8.4), and `job events --failed` answers the question behind most
of those reads without touching the stdout endpoint at all.

That example is only possible because §4.3 case 4 is handled: the controller returned **200** with an
English apology, and awx-axi recognized the shape instead of printing it as job output.

### 9.4 Unknown flags fail loud

Per AXI §6, an unknown flag is rejected by name before any HTTP call, with the subcommand's valid flags inlined
so the correction takes one turn:

```
$ awx-axi job list --state failed
error: unknown flag --state for `job list`
code: VALIDATION_ERROR
help[2]: Did you mean --status?,valid flags for `job list`: --status, --type, --template, --failed, --since, --limit, --fields
```

Flag sets are declared per subcommand, not per noun, because `job list` and `job stdout` share nothing.
`--help` always passes.
Renamed flags get a targeted hint rather than the generic list.

## 10. Module boundaries and the stable core

### 10.1 Layout

```
src/
  bin/awx-axi.ts        entry point; delegates to runAxiCli from axi-sdk-js
  cli.ts                the DOMAINS list: the registered noun to domain-module map
  core/
    auth.ts             credential resolution, token minting, AUTH_REQUIRED mapping
    transport.ts        the AwxTransport seam; status codes preserved to the caller
    paginate.ts         envelope walking, count reporting, the page_size and count_disabled rules
    resolve.ts          id-or-name resolution, ambiguity, unified-job type resolution
    output.ts           TOON helpers: list, detail, count line, truncation, the raw-body region
    errors.ts           status-plus-body to AxiError pattern table
    redact.ts           SCM-URL and $encrypted$ redaction for log bodies
    poll.ts             the watch loop: backoff, active-state detection, timeout
    flags.ts            per-subcommand known-flag validation and the secret-name guard
    registry.ts         the domain contract types and the shared list/detail pipeline
  commands/             auth, home, setup
  domains/              registered domains and subcommands; see cli.ts and README
  skill.ts              shipped skill source; see §13 for generated copies and drift checking
test/
  fixtures/             recorded AWX 24.6.1 responses
  live/                 opt-in READ-ONLY live smoke suite, gated on AWX_AXI_LIVE=1 (§6.5)
```

The noun-to-domain map lives in `src/cli.ts` rather than in `core/registry.ts`, because every domain imports
`core/registry.js` for the contract types and holding the list there would be a circular import.

### 10.2 The contract that keeps this extensible

**A domain module never speaks HTTP and never imports another domain.**

Each domain exports exactly four things:

1. Its subcommands, and the known flag set for each, consumed by `core/flags.ts`.
2. Route descriptions: the path and query it needs, returned as data, not executed.
3. Its TOON field schemas, including the `--fields` allowlist and which derived aggregates it wants.
4. Its contextual-disclosure suggestions, as a match table.

Everything else - auth, pagination, retry, error translation, redaction, TOON encoding, exit codes, help
dispatch - lives in the core and is written once.

The consequences that matter:

- Adding a domain is one directory under `src/domains/` plus one entry in `DOMAINS`.
  No core change, no cross-domain edit.
- Because domains return route descriptions rather than executing them, every domain is unit-testable with no
  network and no mocking framework.
- Because error translation is centralized, a new AWX error shape is fixed once for every command.
- Mutating plans use the transport safety gates described in §6.

### 10.3 The transport seam

```ts
interface AwxResponse {
  status: number;                 // load-bearing: 202, 204, 400, 405 all carry meaning
  headers: Headers;
  body: unknown;                  // parsed JSON, or undefined for 204
}

interface AwxTransport {
  get(route: string, query?: Query, budget?: ReadBudget): Promise<AwxResponse>;
  post(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse>;
  put(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse>;
  patch(route: string, body?: unknown, tag?: RiskTier): Promise<AwxResponse>;
  delete(route: string, tag?: RiskTier): Promise<AwxResponse>;
  getPaged(route: string, query: Query, limit: number | PageBudget | null, budget?: ReadBudget): Promise<PagedResult>;
  getText(route: string, query?: Query): Promise<TextResponse>;
}
```

Mutating methods (post, put, patch, delete) are supported on the seam, guarded by risk-based safety checks.
The optional shared `ReadBudget` in `src/core/transport.ts` bounds GET attempts, including retries and pages, and enforces a deadline.
`HttpTransport` checks read-only and safety gates before issuing anything.
Putting the checks here rather than in each domain is what makes it a guarantee.

`status` is on the response rather than swallowed into a thrown error precisely because §3.2 is the design's
central argument: the status code *is* the semantics for cancel, sync, approve, and launch.
A transport that threw on every non-2xx would put the 405 disambiguation out of reach.

`getPaged` takes a row limit or `PageBudget`, not a page size; `null` requires a complete collection.
Both transports use the shared policy in `src/core/paginate.ts`, which validates positive row budgets against the hard ceilings and follows the envelope's `next` links within row and page budgets.
User-facing flag rules and ceilings are documented in the output guide linked in §8.2.
The assembled `PagedResult` preserves the server's `count` when provided and carries pagination metadata for complete, row-budget, page-budget, empty-page, and repeated-page stops.
Domains expose this metadata for budgeted lists rather than silently treating partial rows as complete.
Internal detail and aggregate reads pass `null` and are exempt from list row and page budgets, except for `host inspect`.
The approved `host inspect` exception bounds each host's group collection to 1,000 rows and 100 pages, within the batch's shared [request, time and output budgets](output.md#collections).
A truncated group collection is explicitly incomplete rather than a definitive aggregate.
This exception applies only to `host inspect`; `host show` retains its existing unbounded collection behavior.
If an empty or repeated continuation prevents a complete read, the paginator throws `INCOMPLETE_COLLECTION` with count and pagination metadata rather than returning partial rows for a definitive aggregate.
It never sends `count_disabled` (§4.3 case 2).

`getText` handles the stdout endpoints, including detecting the oversized-output apology (§4.3 case 4) and
returning it as a typed condition rather than as content.

There are exactly two implementations: `HttpTransport` (see §12) and `RecordedTransport` for tests.
That single interface is what makes §11 possible.

## 11. Offline testability and the live-smoke seam

### 11.1 Offline validation

Offline validation means no traffic to any AWX controller or other vendor endpoint.
AWX behavior is tested against fixtures derived from the AWX 24.6.1 source.
Installing the packed package and its declared dependencies from the public npm registry in the package test is permitted.
The optional live suite (§11.3) asserts response shape and is excluded from `npm test`.
See [CONTRIBUTING.md](../CONTRIBUTING.md) for the package-install network requirement, required local gate, and environment isolation.

### 11.2 How offline testing works

Domain tests inject `RecordedTransport` and assert on emitted TOON.
Since domains are pure functions from arguments to route descriptions and from responses to TOON, this covers
the whole command surface with no network.

Fixtures live in `test/fixtures/` and follow the shapes the 24.6.1 serializers actually produce.
**Each fixture file records the source file and line it was derived from**, so a fixture can be re-verified
against the tag rather than trusted.

The highest-value tests are the ones covering §4.3, because those are the behaviors that make a naive client
quietly wrong:

- **The 405 disambiguation.**
  Four scripted cases matching §9.2's table, asserting exit 0 with a no-op line for a finished job and a
  running sync, and exit 1 with the right code for the other two.
- **The oversized-stdout apology.**
  A fixture returning HTTP 200 whose `content` is the apology sentence and whose `range.absolute_end` is 1.
  Asserts `OUTPUT_TOO_LARGE` and exit 1, and specifically asserts that the apology text never appears on
  stdout as job output.
- **The launch preflight.**
  A template fixture with `ask_limit_on_launch` false, asserting that `--limit` produces
  `LAUNCH_WOULD_IGNORE_INPUT` at exit 2 and that **no POST was issued**.
  Its companion drives the race: preflight passes, the launch response carries a non-empty `ignored_fields`,
  and the assertion is exit **0** with the warning block and the cancel suggestion.
- **Pagination.**
  `--limit 450` against a three-page fixture, asserting three requests, exactly 450 assembled rows, the
  server's `count` in the output, and that `count_disabled` appears in no request.
  A companion asserts that an oversized `page_size` request still reads correctly when the server caps it.
- **Event-list pagination.**
  Asserts `job events` sends `page_size` and not `limit`, so `count` survives.
- **Name resolution.**
  Zero, one, and two matches, asserting `NAME_NOT_FOUND`, success, and `AMBIGUOUS_NAME` with candidates.
  Plus the case AWX itself gets loose about: two same-named templates must produce the refusal, never the
  oldest match.
- **Error translation.**
  Raw AWX bodies for a field-error dict, an `__all__` non-field error, and a `{"detail": ...}` permission
  error, asserting the translated output. This is the layer most likely to leak dependency noise.
- **Redaction.**
  A project-update log fixture containing `https://user:token@github.com/org/repo` asserting the credential
  is gone from stdout.
- **The secret-name guard.**
  A unit test asserting that declaring a flag named `--token` throws at registration.

### 11.3 The live smoke suite is read-only, and there is no write suite

`test/live/` requires separate authorization and `AWX_AXI_LIVE=1`.
Its harness sets `AWX_AXI_READ_ONLY=1` rather than trusting the ambient environment.
See §5.1 for the supplied-token authentication contract.
Assertions cover response shape rather than controller-specific names or values.

Write paths are verified through offline transports and synthetic fixtures.
Those tests do not establish that a real controller has executed a launch, cancel, sync, or approval.
There is no live write suite.
Do not read local credentials or contact a real controller as part of ordinary validation.

## 12. Implementation stack

Node.js with TypeScript, ESM, matching the other installed AXI tools.

- **`axi-sdk-js`** (pinned `0.1.8`) for the CLI loop - which owns TOON rendering, the home-view header, and
  error rendering - plus `AxiError`, `exitCodeForError`, the reserved `update` command, and
  `installSessionStartHooks`.
  Those are the symbols the package actually exports (§16); everything else it does is reached by returning a
  value to the loop or throwing an `AxiError` at it.
  Adopting it rather than reimplementing keeps awx-axi consistent with `gh-axi`, `tasks-axi`, `quota-axi`,
  `lavish-axi`, and `chrome-devtools-axi` in command shape, flag conventions, output shape, help text, and
  error style.
- **`@toon-format/toon`** pinned to exactly `2.3.1`, matching the version the other installed AXI tools use.
  Pinned, not caret-ranged, for the §8 reason: the encoder's emitted syntax is part of awx-axi's observable
  output, and the published spec has already moved ahead of this version.
- **Node's `https` and `http` modules** with scoped agents.
  HTTPS uses the selected transport's TLS verification setting; the HTTP adapter serves only controllers permitted by the consent policy in [configuration](configuration.md#selection-and-tls).
  Redirects are not followed, and requests outside the configured origin are refused before credentials are sent.
  No axios or undici dependency.
  AWX's API is plain JSON and a client library would add weight plus a second error vocabulary
  without removing work.
- **`vitest`** for tests, with fixtures as plain JSON and no mocking framework, since `RecordedTransport` is
  the only seam any test needs.
- **No awxkit, no Python.** Per §3.
- **No YAML library unless `--extra-vars` genuinely needs it.**
  AWX preserves `extra_vars` formatting in both directions, so awx-axi can pass a JSON string through
  untouched. YAML input support is a follow-up decision, not a v1 dependency.

## 13. Session integration and skill

Per AXI §7, session hooks are opt-in through the setup command:

```
awx-axi setup hooks
```

The hook runs the home view at session start.
The live dashboard described in §8.1 is implemented.
`src/core/hook-install.ts` runs `installSessionStartHooks` from `axi-sdk-js` in an empty temporary home to
produce the hook command and OpenCode plugin, then applies the SDK's `computeSessionStartHookUpdate` to the
real files, so the SDK's edit of `~/.codex/config.toml` never reaches the user.
The SDK still provides the path-repair and idempotency rules AXI §7 requires.

See [agent integration](agent-integration.md) for verified setup outcomes and dashboard failure behavior that preserves session startup.

The installable skill is generated from `src/skill.ts`.
`test/skill.test.ts`, included in `npm test`, compares both committed skill copies against that generator.
Run `npm test` to include that check in the offline suite.

## 14. External comparison

### 14.1 Current command coverage

The registered domains in `src/cli.ts` own the shipped inventory; [the command reference](commands.md) is generated from the registry and help.
Historical tool counts and staged read-coverage plans are preserved on `archive/internal-docs`.

### 14.2 Retired coverage tracking proposal

The proposed automated coverage tracking command and CI gate were never implemented and are retired.

### 14.3 Benchmark status

No comparative benchmark harness ships in this repository.
Any future benchmark requires a separately scoped proposal and must use read-only tasks for live comparisons.
Mutation safety is verified offline; no comparative performance or live mutation claim follows from those tests.

## 15. Deliberate judgment calls

1. **REST API v2, not a wrapper around the `awx` CLI.**
   Because AWX's status codes carry semantics that a CLI wrapper discards (§3.2), and because a Node CLI with
   no Python runtime fits the installed AXI toolchain.
   The cost is owning an HTTP client, a pagination walk, and a poll loop; §3.4 says so plainly.
2. **One `job` noun for all six kinds of AWX run.**
   Costs one type-resolution request per detail command and buys cross-kind queries, one log command, one
   cancel command, and one watch command instead of six sets.
3. **Workflow runs live under `job`, not under `workflow`.**
   Avoids a `workflow job` / `workflow jobs` singular-plural pair, which is a known agent-confusion trap.
   `workflow` is templates and launching; `workflow nodes` is the graph escape hatch.
4. **`approval` is top-level, not `workflow approval`.**
   It is an inbox of decisions waiting on a human, which makes it a first-class noun and worth surfacing in the
   home view.
5. **The launch preflight is mandatory, with no skip flag.**
   One GET is worth less than one playbook run against the wrong hosts, and an agent offered a skip flag will
   use it. §7.5.
6. **A launch that ignored a field exits 0, not 1.**
   The job is running; a non-zero exit invites a relaunch. The warning block plus a cancel suggestion is the
   safer shape. §7.5.
7. **`job stdout` defaults to the tail, not the head.**
   A failed playbook's cause is at the end. `--lines 1-200` is the head.
8. **Log bodies bypass the TOON encoder.**
   Verified empirically: multi-line strings become one escaped line and arrays of lines become one comma-joined
   line, so encoding a log costs tokens and destroys readability at once.
   The raw region after a TOON header is documented as the one non-encoded output in the CLI. §8.4.
9. **The TOON encoder version is pinned exactly, not caret-ranged.**
   Its emitted syntax is observable output, the installed version develops against spec v3.3 while the
   published spec is v4.1, and the keyed tabular form is not available. §8.
10. **`help[N]` stays in the encoder's inline form.**
    The AXI skill's multi-line examples are illustrative; matching them would mean hand-rolling TOON.
    The real constraint this imposes is two or three short suggestions, never five long ones.
11. **A 405 costs one extra read rather than a guess.**
    Cancel-on-finished and sync-on-non-SCM are the same status code, and one of them is an exit-0 no-op while
    the other is an error. §9.2.
12. **Names resolve by filtered query, never by named URL.**
    A named-URL 403 is rewritten to 404, and formats vary per controller.
    A filtered query returns a count, which is what makes the ambiguous case reportable. §7.3.
13. **Ambiguous names are refused, even though AWX itself resolves them.**
    AWX returns the oldest match for a legacy bare-name template lookup.
    Silently picking one of two production templates is the exact failure AXI §6 exists to prevent.
14. **`count_disabled` is never sent.**
    It would drop the total count that AXI §4's `count: N of M total` line depends on.
15. **Dedicated deletes require confirmation, and `AWX_AXI_ALLOW_DELETES=false` refuses them.**
    The raw `api` passthrough follows the safeguards in §6.1.
16. **Secrets cannot be flags, enforced by a registration-time guard.**
    A name-pattern check in `core/flags.ts` that fails its own unit test if someone adds `--token`. §5.3.
17. **`job watch` has a hard default timeout of 600s and exits with the job's outcome.**
    An agent that hangs is worse than one that reports a timeout, and a watch command is what a caller puts in
    a script that should fail when the playbook fails. §7.10.
18. **awx-axi redacts log output itself.**
    AWX applies URI cleaning only on the download renderer, so the paths awx-axi reads are not guaranteed
    clean. §6.4.
19. **Aggregates come from filtered counts, not the dashboard endpoint.**
    `/api/v2/dashboard/` is deprecated at 24.6.1, and awx-mcp's stats tool targets it. §4.2.
20. **Comparative performance remains unmeasured.**
    No benchmark harness ships. §14.3.
21. **Read-only mode is enforced at the transport.**
    `AWX_AXI_READ_ONLY=1` refuses mutations before issuing a request. §6.5.
22. **There is no live write suite.**
    Write paths use offline fixtures. §11.3.
23. **Live authentication must respect the read-only boundary.**
    See §5.1 for the supplied-token contract.
24. **The preflight safety claim is verified offline.**
    A live demonstration would require launching a playbook with deliberately incorrect scope.

25. **Plain-HTTP controller support was accepted by maintainer decision on 2026-10-12.**
    This is an approved awx-axi exception to the [AXI credential standard](https://github.com/knowttl/artium-axi/blob/main/docs/credential-standard.md), because some controllers use unencrypted HTTP.
    The consent contract is owned by [configuration](configuration.md#selection-and-tls); the transport implementation is described in §12.

## 16. Sources consulted

All AWX source citations are from `github.com/ansible/awx` at tag **24.6.1**, read on 2026-07-27.
The published automation-controller HTML docs 301 to a host that 404s these paths, and the Red Hat
`html-single` mirror rejects automated fetches; the docsite RST source **at the tag** is the working
authoritative substitute and is what §4's table is built from.

| Fact | Source at tag 24.6.1 |
| --- | --- |
| Pagination envelope, `page_size`, `MAX_PAGE_SIZE=200` | `docs/docsite/rst/rest_api/pagination.rst`; `awx/settings/defaults.py:369` |
| Default page size 25, auth classes, exception handler wiring | `awx/settings/defaults.py:370-390` |
| `count_disabled`, `DisabledPaginator`, `cap_page_size`, `LimitPagination` | `awx/api/pagination.py:16-131` |
| Filter lookups, `not__`/`or__`/`chain__`, `role_level` | `docs/docsite/rst/rest_api/filtering.rst` |
| `search` and `related__search`; `order_by` | `docs/docsite/rst/rest_api/{searching,sorting}.rst` |
| Trailing-slash 301; `extra_vars` formatting preserved | `docs/docsite/rst/rest_api/conventions.rst` |
| Token minting, bearer header, basic auth, SSO token restriction | `docs/docsite/rst/rest_api/authentication.rst` |
| Token lifetime, `ALLOW_OAUTH2_FOR_EXTERNAL_USERS` | `awx/settings/defaults.py:422-423` |
| Job status set; project and inventory-source extras | `awx/main/models/unified_jobs.py:76-107` |
| `CAN_CANCEL` / `ACTIVE_STATES`; `can_cancel` | `awx/main/constants.py:44-45`; `awx/main/models/unified_jobs.py:1450` |
| stdout formats, `start_line`/`end_line`, `absolute_end`, the oversized-output 200, download bypass, project-update URI cleaning | `awx/api/views/__init__.py:4177-4247` |
| Display caps 1048576 and 1024 | `awx/settings/defaults.py:202,217` |
| Launch GET fields, POST fields, 201 shape, `ignored_fields`, `passwords_needed_to_start` 400 | `awx/api/views/__init__.py:2410-2521`; `awx/api/serializers.py:4567-4607` |
| Cancel 202 and the 405 on a non-cancelable job | `awx/api/generics.py:1006-1020` |
| Project sync 202, the 405, the empty-400 | `awx/api/views/__init__.py:1057-1075` |
| Approval approve/deny 204 and the already-decided 400 | `awx/api/views/__init__.py:4524-4551` |
| Workflow job node fields and `summary_fields` rollup | `awx/api/serializers.py:4282-4304` |
| Job event fields | `awx/api/serializers.py:4413-4437` |
| Named URL formats, escaping, job-template legacy behavior | `docs/named_url.md` |
| Named-URL 403-to-404 rewrite | `awx/api/views/__init__.py:150-169` |
| Dashboard endpoint deprecated | `awx/api/views/__init__.py:172-174` |
| `GET /api/` returns the API version list and no release; the release comes from `GET /api/v2/ping/`, which needs no authentication | `awx/api/views/root.py:47-61` (`ApiRootView.get`); `awx/api/views/root.py:145-161` (`ApiV2PingView`, `permission_classes = (AllowAny,)`, `authentication_classes = ()`, `version=get_awx_version()`) |
| Bulk endpoints and the hidden wrapper workflow | `docs/bulk_api.md` |
| No sparse fieldsets | Absence of any `fields` query handling in `awx/api/generics.py` and `awx/api/serializers.py` |

Other sources:

| Fact | Source |
| --- | --- |
| The 10 AXI principles | the user-level `axi` skill |
| TOON syntax, quoting, escapes, tabular and keyed-tabular forms | `toonformat.dev/reference/syntax-cheatsheet.md`; spec v4.1 index at `toonformat.dev/reference/spec.html` |
| Encoder behavior for multi-line strings, inline primitive arrays, and the absent keyed-tabular form | Verified empirically against the installed `@toon-format/toon` 2.3.1 on 2026-07-27 |
| Encoder targets spec v3.3 | `@toon-format/toon@2.3.1` `devDependencies` |
| `axi-sdk-js@0.1.8` root exports: `runAxiCli`, `AxiError`, `exitCodeForError`, `installSessionStartHooks`, `RESERVED_COMMANDS`, the `update` helpers | `axi-sdk-js@0.1.8` `dist/index.js`; verified by importing the installed package on 2026-07-28 |
| The rendering helpers `renderOutput`, `errorOutput`, `renderError`, `homeHeaderOutput` exist but are **not importable**: `dist/index.js` does not re-export `./output.js`, and the `exports` map rejects `axi-sdk-js/dist/output.js` with `ERR_PACKAGE_PATH_NOT_EXPORTED` | `axi-sdk-js@0.1.8` `dist/index.js`, `dist/output.js`, `package.json` `exports`; verified empirically on 2026-07-28 |
| String passthrough, the home-header merge, and default error formatting all happen inside `runAxiCli` | `axi-sdk-js@0.1.8` `dist/cli.js` (`runHandler`, `renderCommandOutput`, `defaultFormatError`) |
| `exitCodeForError` returns 2 only for the literal code `VALIDATION_ERROR`, and `AxiCliOptions.formatError` is the supported way to widen that | `axi-sdk-js@0.1.8` `dist/errors.js`; `dist/cli.d.ts` (`formatError`) |
| awxkit CLI shape and `CONTROLLER_*` environment variables | `docs/docsite/rst/rest_api/authentication.rst`; legacy controller CLI usage docs |
| awx-mcp tool inventory and its credential gate | `lycorp-jp/awx-mcp` |
