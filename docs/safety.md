# Safety and permissions

## Write gates

Dedicated domain mutations default to previews.
Use `--confirm` to execute; `--dry-run` forces a preview even with `--confirm`.
Previews may perform reads to resolve names and validate input.
`AWX_AXI_READ_ONLY=1` blocks every controller write, including raw `api` writes and login/logout, before a mutation reaches the wire.
An unset or false `AWX_AXI_READ_ONLY` leaves the applicable command gates in effect.
All gates default to false and accept `1`, `true`, `0` or `false`, case-insensitively.

| Capability | Required live opt-in |
| --- | --- |
| Launch jobs, workflows, ad-hoc modules and system jobs; sync projects/inventories; cancel/relaunch jobs; approve/deny workflow gates; test notification templates | `--confirm`; credential passwords have an additional gate below |
| Create/edit ordinary configuration; copy templates/workflows; manage labels, instance groups and notification associations | `--confirm` and `AWX_AXI_ALLOW_CONFIG_WRITES=1` |
| Delete configuration resources, users, teams or credentials | `--confirm` and `AWX_AXI_ALLOW_DELETES=1` |
| Create/edit/copy credentials; create/edit users and teams; manage memberships, role assignments, credential associations and user tokens | `--confirm` and `AWX_AXI_ALLOW_SECURITY_WRITES=1` |
| Copy projects, execution environments or notification templates | `--confirm` and `AWX_AXI_ALLOW_SECURITY_WRITES=1` |
| Create/edit execution environments or inventory sources with a `credential` field in the payload | `--confirm` and `AWX_AXI_ALLOW_SECURITY_WRITES=1`; without that field, the config gate applies |
| Create/edit notification templates with secret input | `--confirm` and `AWX_AXI_ALLOW_SECURITY_WRITES=1`; without secret input, the config gate applies |
| Inventory source credential add/remove | `--confirm` and `AWX_AXI_ALLOW_SECURITY_WRITES=1` |
| Template launch or job launch supplying credential passwords | `--confirm`, `AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=1` and `--credential-passwords-file <path>` |
| Raw `api` writes | See [raw API writes](#raw-api-writes) |
| `auth login` | Immediate token creation; username/password environment credentials; no preview or confirmation switch |
| `auth logout` | Immediate upstream token revocation and local removal; both `AWX_AXI_ALLOW_DELETES=1` and `AWX_AXI_ALLOW_SECURITY_WRITES=1`; no preview or confirmation switch |

The configuration, deletion and security gates select write families rather than forming a cumulative hierarchy.
Logout is the exception that requires two gates.
Consult [command help](commands.md) for each operation's inputs.
There is no separate CLI resource allowlist; use controller RBAC to restrict targets.

Ad-hoc launch runs the supplied module against the target inventory.
Approving a workflow gate can release downstream automation.
Read the preview before confirming either action.

## Raw API writes

`api post|put|patch|delete` send immediately without a preview when read-only mode is off and skip the configuration, deletion and security gates.
These commands reject `--confirm` and `--dry-run` as unknown flags.
`api post bulk/job_launch/` starts every listed job at once inside one workflow job, which users without admin rights may not see in the AWX job list.
The response carries a `warning` saying so, and AWX's own permissions decide which jobs may launch.
The credential-password rule below also applies to each entry in its `jobs` list.
For `api post`, `api put` and `api patch`, supply any request body as a JSON object in a private `0600` file passed with `--body-file`.
`api delete` takes only a path.
For launch routes, ad hoc command creation, and relaunch of jobs or ad hoc commands, a body with `credential_passwords` or a top-level launch password field also requires `AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=1`.
See [credentials and data flow](#credentials-and-data-flow) for journal coverage.

## Command effects

`command-effects.json` lists every command with an `effect` of `read`, `write` or `local`, and the raw `api` commands also carry their HTTP `method`.
It is generated from the command registry by `npm run docs:commands`, and the check fails when it is stale.
A dedicated command that takes `--confirm` or `--dry-run` is a write, and a command may also declare `effect: "write"` in its definition.
A command labelled `read` is refused before anything is sent if it ever declares a write, so a label can never call a write a read.

## Permissions

| API permission | Needed for |
| --- | --- |
| PAT with read scope and AWX RBAC visibility | Read commands and dashboard |
| PAT with write scope plus the corresponding resource roles | Raw API writes and dedicated resource mutations |
| Username/password with token-creation permission | `auth login`, which requests scope `write` |

Environment gates do not grant controller permissions.
The controller still enforces RBAC.
Use the least privilege needed for the requested commands.

## Credentials and data flow

Credentials stay in environment references, private files or protected local state.
See [authentication and credentials](credentials.md) for storage and platform permissions.
Sensitive fields are redacted from structured output; resource data and logs can still contain sensitive operational content.
In text values, registered secrets of at least eight characters are masked wherever they occur, including inside longer words.
Shorter registered secrets are masked only at word boundaries to preserve ordinary prose, so they can remain visible inside longer words.
CLI-owned protocol values and output markers are preserved.
Controller requests send authentication plus requested query parameters or mutation payloads to the selected origin.
Discovery makes unauthenticated metadata reads.
Installation, skill installation and update commands contact their package or source services.
Controller mutation responses from dedicated commands record method, timestamp and status in the local write journal; raw `api` writes are not journaled.
The journal contains no request payload or credential.
