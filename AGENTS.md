# Agent instructions

Project rules live in the docs below; keep this file to pointers.

- Test quality and failing-first testing: follow the bstack `verification` skill; use the `bstack-mode` skill to pick the right bstack skill.
- Design: `docs/design.md` is authoritative, except credential handling, which follows the AXI credential standard linked in `CONTRIBUTING.md`; do not edit the design to fit an implementation, escalate instead.
- Commands: `npm run build`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run docs:commands -- --check`; see `CONTRIBUTING.md`.
- Dependency pins, `axi-sdk-js` export limits, controller read-only rule, write-safety gates, output redaction, domain and request conventions, fixtures and external references: `CONTRIBUTING.md` section "Agent and architecture notes".
- Never read, print or commit values from the live smoke env file; never use a POST (including token minting) against the project controller.
- Every output path must go through `src/core/redact.ts`; never bypass it.
- `src/skill.ts` owns the shipped skill; the generated skill copies are checked by `test/skill.test.ts`.
- `src/cli.ts` `DOMAINS` is the shipped domain inventory.
- Keep entries here short and point to the authoritative file instead of copying it.
