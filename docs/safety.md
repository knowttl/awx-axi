# Safety and permissions

## Write gates

Dedicated domain mutations default to previews.
Use `--confirm` to execute; `--dry-run` forces a preview even with `--confirm`.
Previews may perform reads to resolve names and validate input.
With no setting, every write the controller's permissions allow is available, file and environment profiles alike, through the same previews and confirmations.
`AWX_AXI_READ_ONLY=1` blocks every controller write, including raw `api` writes and login/logout, before a mutation reaches the wire, and wins over every other setting.
`AWX_AXI_ALLOW_CONFIG_WRITES`, `AWX_AXI_ALLOW_DELETES`, `AWX_AXI_ALLOW_SECURITY_WRITES` and `AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS` are optional restrictions.
Absent or true allows that kind of write, and `false` refuses it before anything is sent, for named commands and raw `api` writes alike.
In a run hosted by Artium (`AWX_AXI_HOSTED=1`), an absent switch keeps its earlier meaning and refuses its kind, because Artium decides access there.
Every switch accepts `1`, `true`, `0` or `false`, case-insensitively, and an empty value counts as unset.
In a hosted run the refusal's help always says `Set <NAME>=1`, as before.

| Capability | Live execution | Optional restriction |
| --- | --- | --- |
| Launch jobs, workflows, ad-hoc modules and system jobs; sync projects/inventories; cancel/relaunch jobs; approve/deny workflow gates; test notification templates | `--confirm` | Credential passwords: see below |
| Create/edit ordinary configuration; copy templates/workflows; manage labels, instance groups and notification associations | `--confirm` | `AWX_AXI_ALLOW_CONFIG_WRITES=false` |
| Delete configuration resources, users, teams or credentials | `--confirm` | `AWX_AXI_ALLOW_DELETES=false` |
| Create/edit/copy credentials; create/edit users and teams; manage memberships, role assignments, credential associations and user tokens | `--confirm` | `AWX_AXI_ALLOW_SECURITY_WRITES=false` |
| Copy projects, execution environments or notification templates | `--confirm` | `AWX_AXI_ALLOW_SECURITY_WRITES=false` |
| Create/edit execution environments or inventory sources with a `credential` field in the payload | `--confirm` | `AWX_AXI_ALLOW_SECURITY_WRITES=false`, or the configuration switch without that field |
| Create/edit notification templates with secret input | `--confirm` | `AWX_AXI_ALLOW_SECURITY_WRITES=false`, or the configuration switch without secret input |
| Inventory source credential add/remove | `--confirm` | `AWX_AXI_ALLOW_SECURITY_WRITES=false` |
| Template launch or job launch supplying credential passwords | `--confirm` and `--credential-passwords-file <path>` naming a private `0600` file | `AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=false` |
| Raw `api` writes | Immediate, as [raw API writes](#raw-api-writes) describes | The switch for the write's kind |
| `auth login` | Immediate token creation with username/password environment credentials, without a preview or confirmation switch | `AWX_AXI_READ_ONLY=1` only |
| `auth logout` | Immediate upstream token revocation and local removal, without a preview or confirmation switch | `AWX_AXI_ALLOW_DELETES=false` or `AWX_AXI_ALLOW_SECURITY_WRITES=false` |

The configuration, deletion and security switches select write families rather than forming a cumulative hierarchy.
Logout is the exception that either switch refuses.
A definite 401 or 403 to a command's first changing request is reported as refused with nothing changed, together with the controller's redacted reason, only when the answer is AWX's own refusal, a JSON object with a string `detail`.
Any other answer, such as `{}`, a proxy's `{"error": ...}`, plain text or an HTML page, gets no such claim and keeps the earlier error.
A refusal after an earlier step of the same command already changed something, or an answer lost in the network, is never reported that way.
An error raised before a write is handed to the network is reported as not sent, and the journal records it with `sent: false`.
A 5xx answer to a write reports that whether the write changed anything is unknown.
Consult [command help](commands.md) for each operation's inputs.
There is no separate CLI resource allowlist; use controller RBAC to restrict targets.

Ad-hoc launch runs the supplied module against the target inventory.
Approving a workflow gate can release downstream automation.
Read the preview before confirming either action.

## Raw API writes

`api post|put|patch|delete` send immediately without a preview when read-only mode is off.
A configuration, deletion or security switch set to `false` refuses the matching raw write before anything is sent.
`DELETE` is a delete, except on a token route, which is a security write.
A write to a token route, `tokens`, `personal_tokens`, `authorized_tokens`, `o/token` or `o/revoke_token`, is a security write.
A path through a security route such as credentials, users, teams, roles, tokens, applications or settings, or a body with a secret-named field, is a security write.
The path is checked as written and as the controller reads it, with the query and fragment dropped, percent escapes decoded in any case, dot and empty segments resolved, and a `.json` suffix and trailing dots, commas and spaces removed, so such a form never lowers the kind of a write.
A path with a malformed percent escape, a control character or `;` is a security write.
A `POST` that launches, relaunches, updates, cancels, approves, denies or tests is operational, and every other raw write is a configuration write.
A hosted run applies only `AWX_AXI_READ_ONLY` to raw writes, as before, because Artium grants them.
These commands reject `--confirm` and `--dry-run` as unknown flags.
`api post bulk/job_launch/` starts every listed job at once inside one workflow job, which users without admin rights may not see in the AWX job list.
The response carries a `warning` saying so, and AWX's own permissions decide which jobs may launch.
The credential-password rule below also applies to each entry in its `jobs` list.
For `api post`, `api put` and `api patch`, supply any request body as a JSON object in a private `0600` file passed with `--body-file`.
`api delete` takes only a path.
For launch routes, ad hoc command creation, and relaunch of jobs or ad hoc commands, `AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=false` refuses a body with `credential_passwords` or a top-level launch password field.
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

The switches only restrict and never grant controller permissions.
The controller's RBAC decides what the token may do.
Use the least privilege needed for the requested commands.

## Credentials and data flow

Credentials stay in environment references, private files or protected local state.
See [authentication and credentials](credentials.md) for storage and platform permissions.
Secrets the controller returns are hidden as `***` by default: values under secret-named fields, credential `inputs`, serialized `extra_vars` holding a secret-named key, SCM URL userinfo, and `AccountKey=` and `sig=` values.
The output then carries one `secrets` line naming the setting that shows them, and only when such a value was really hidden from what is printed, not when only `$encrypted$`, the caller's secret or a part that was cut away was hidden.
Set `showSecrets: true` on a profile, or `AWX_AXI_SHOW_SECRETS=1`, to show them, and the controller's permissions then decide.
`AWX_AXI_SHOW_SECRETS`, when set, wins over the profile field, and an environment profile uses only the variable.
The tool's own token and login password, AWX access tokens under token-named fields, also inside `extra_vars` and controller error messages, private key blocks and JWTs stay hidden with the switch on.
Inside `extra_vars` each token-named value is cut out where it is written, also as a block scalar, a quoted value or a repeated key, and text that does not parse, or that uses YAML beyond plain keys and values, such as anchors, aliases, tagged keys or unusual line breaks, is hidden whole when it names a token or authorization or holds a backslash, `!` or `%`.
Access tokens are stored like the tool's own token, so every form below is hidden too.
Write previews keep hiding secrets with the switch on.
A secret the caller sends, such as a password file or a secret-named field of a write body, is hidden as before, whatever the switch says and also in a hosted run: in success output, errors, logs and raw `api` answers, also in its URL-encoded and JSON-escaped forms.
Outside a hosted run, a boolean, null or number the caller sends is not treated as a secret.
A caller's secret never causes the `secrets` line.
`user token-create` never prints the new token.
A hosted run never prints the `secrets` line.
A hosted run that does not show secrets also hides every secret value version 0.2 hid.
Text that version 0.2 hid only because it stood next to a secret, such as the host after URL credentials, can stay readable.
There every name that contains a secret word hides its value whatever the type, described names such as `max_tokens`, `next_token` and `has_password` included, also in workflow node prompts, controller error messages and `extra_vars`.
Numbers and booleans inside a hidden or sent secret are then hidden elsewhere in the output too.
Resource data and logs can still contain sensitive operational content.
A name hidden this way hides everything under it, and `extra_vars` text in it is read for its secrets too, so an echo of one elsewhere is hidden.
Stored secrets and the secret parts of private key blocks, JWTs, `$encrypted$` values, `AccountKey=` and `sig=` values and URL credentials are all hidden together.
Such a part is looked for by its keyword in the original text, and text hidden before it can only make it longer, so one more known secret never uncovers other text.
A private key block ends at the first END line no other secret touches, or at the last END line when there is none, so text between two blocks can be hidden too.
In text values, the tool's own credential, the caller's secrets and secrets the controller returns, when at least eight characters long, are masked wherever they occur, including inside longer words, also in their URL-encoded and JSON-escaped forms.
The own credential is also masked in its RFC 3986 percent form, with `/` written as `\/` also together with JSON escapes, JSON-escaped with non-ASCII characters written as `\uXXXX`, and from eight bytes on in its base64 and base64url forms, with percent and `\u` escapes matched in any letter case.
A short own credential is also found right after a `%` or a partial percent escape, and overlapping secrets are hidden together, so no part of either is left.
Outside a hosted run, or with secrets shown, a boolean or null under a secret name stays readable.
A number under a secret name is hidden unless secrets are shown, in any naming style, such as `dbPassword`, `password2` or `API_KEY_2`, but stays readable when the name ends in a word for a count, limit, duration or object id, such as `token_count`, `min_password_length` or `token_id`.
A name that ends in one secret word, with a describing word directly before it and no secret word earlier, keeps the field readable there, such as `has_password`, `max_tokens` or `next_token`.
A cursor word such as `next`, `prev`, `page` or `sync` describes only `token`, so `prev_password`, `sync_secret` and compound names such as `next_token_secret` stay hidden.
Shorter registered secrets are masked only at word boundaries to preserve ordinary prose, so they can remain visible inside longer words.
CLI-owned protocol values and output markers are preserved.
Controller requests send authentication plus requested query parameters or mutation payloads to the selected origin.
Discovery makes unauthenticated metadata reads.
Installation, skill installation and update commands contact their package or source services.
Controller mutation responses from dedicated commands record method, timestamp and status in the local write journal; raw `api` writes are not journaled.
The journal contains no request payload or credential.
