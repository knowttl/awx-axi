# Changelog

## [0.3.1](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.3.0...awx-axi-v0.3.1) (2026-12-24)


### Bug Fixes

* hide in hosted runs at least what 0.2 hid ([#128](https://github.com/knowttl/awx-axi/issues/128)) ([237ff2a](https://github.com/knowttl/awx-axi/commit/237ff2a814d07867c51294413888e566b8d14243))

## [0.3.0](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.2.0...awx-axi-v0.3.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* Config writes, deletes, security writes and credential passwords now work without any setting, and hosted runs keep their previous defaults by setting AWX_AXI_HOSTED=1. AWX_AXI_ALLOW_CONFIG_WRITES=false refuses configuration writes, AWX_AXI_ALLOW_DELETES=false refuses deletes, AWX_AXI_ALLOW_SECURITY_WRITES=false refuses writes to security routes such as users, teams, roles, tokens, credentials and settings, AWX_AXI_ALLOW_CREDENTIAL_PASSWORDS=false refuses launches that send credential passwords, and AWX_AXI_READ_ONLY=1 refuses every write. Secrets the controller returns are now hidden unless showSecrets: true or AWX_AXI_SHOW_SECRETS=1 is set.

### Features

* **ad-hoc:** support credential, extra-vars, limit, become, verbosity and forks on launch ([#100](https://github.com/knowttl/awx-axi/issues/100)) ([#101](https://github.com/knowttl/awx-axi/issues/101)) ([49b7233](https://github.com/knowttl/awx-axi/commit/49b723311f0673c02a93928103915193a0edfbd5))
* allow writes by default and add one switch for returned secrets ([#127](https://github.com/knowttl/awx-axi/issues/127)) ([d9ded96](https://github.com/knowttl/awx-axi/commit/d9ded964c42e26dc20622ddddf9b7061cf08d5c1))
* publish command effects and allow raw bulk job launch ([#125](https://github.com/knowttl/awx-axi/issues/125)) ([44370f8](https://github.com/knowttl/awx-axi/commit/44370f85300592aec7c58d17007d579bc243f758))
* **test:** add test:selective command with full-suite fallback ([#99](https://github.com/knowttl/awx-axi/issues/99)) ([9a38295](https://github.com/knowttl/awx-axi/commit/9a38295486a752a63b858fe4840b07d1d953b1e1))


### Bug Fixes

* honour injected HOME in profile paths and run packaged help checks concurrently ([#97](https://github.com/knowttl/awx-axi/issues/97)) ([3f992c1](https://github.com/knowttl/awx-axi/commit/3f992c1420e922fd635898cecd495b79ff76c78f))
* leave Codex config.toml untouched when installing hooks ([#126](https://github.com/knowttl/awx-axi/issues/126)) ([d4a844c](https://github.com/knowttl/awx-axi/commit/d4a844cbd172b9f70eed42d0a2bb9f834c368aae))
* match SCM credentials from the scheme separator ([#124](https://github.com/knowttl/awx-axi/issues/124)) ([c59ee5c](https://github.com/knowttl/awx-axi/commit/c59ee5c900067b16f89c90608d1264f4026ef469))
* never move or remove a live file lock during stale-lock reclamation ([#119](https://github.com/knowttl/awx-axi/issues/119)) ([d58d47f](https://github.com/knowttl/awx-axi/commit/d58d47fe9196d99451bb8ea417746e294510d634))
* **test:** retired-gate guard catches dotted name, all Markdown extensions, real changelogs only ([#117](https://github.com/knowttl/awx-axi/issues/117)) ([6e427d9](https://github.com/knowttl/awx-axi/commit/6e427d91d9d161c99494704dc35df93f5887f53a))

## [0.2.0](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.15...awx-axi-v0.2.0) (2026-12-01)


### ⚠ BREAKING CHANGES

* **api:** send raw AWX writes immediately ([#94](https://github.com/knowttl/awx-axi/issues/94))

### Features

* **api:** send raw AWX writes immediately ([#94](https://github.com/knowttl/awx-axi/issues/94)) ([9a96713](https://github.com/knowttl/awx-axi/commit/9a9671322ee5bbc63c0fb89e38140a383b356a25))

## [0.1.15](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.14...awx-axi-v0.1.15) (2026-11-13)


### Bug Fixes

* allow static TOON decoder imports ([#92](https://github.com/knowttl/awx-axi/issues/92)) ([dd77691](https://github.com/knowttl/awx-axi/commit/dd7769108aea9f8352e6d6815f4825f2f619fca5))
* track static process aliases in output guard ([#91](https://github.com/knowttl/awx-axi/issues/91)) ([e875312](https://github.com/knowttl/awx-axi/commit/e8753127656bce23043b78f2caa0e3d4b01dad0f))

## [0.1.14](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.13...awx-axi-v0.1.14) (2026-11-10)


### Bug Fixes

* preserve nonempty host inspection previews ([#89](https://github.com/knowttl/awx-axi/issues/89)) ([88002bf](https://github.com/knowttl/awx-axi/commit/88002bf2a6d150f2fc6d3fa7ae43a5c3d8c4795f))

## [0.1.13](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.12...awx-axi-v0.1.13) (2026-11-10)


### Bug Fixes

* centralize secret redaction in CLI output ([#85](https://github.com/knowttl/awx-axi/issues/85)) ([b1e1dc7](https://github.com/knowttl/awx-axi/commit/b1e1dc7eb2c410fa8c791fa2453c09f9b6decbec))

## [0.1.12](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.11...awx-axi-v0.1.12) (2026-11-09)


### Features

* add raw AWX API commands ([#77](https://github.com/knowttl/awx-axi/issues/77)) ([58eeb00](https://github.com/knowttl/awx-axi/commit/58eeb00a129ecd58c913aeb6f7ebb3a8ea26a220))
* show template credentials, notifications, and variable names ([#81](https://github.com/knowttl/awx-axi/issues/81)) ([7d5141a](https://github.com/knowttl/awx-axi/commit/7d5141af4bc7c142af78f2da2cf350aeec205138))


### Bug Fixes

* correct AWX stdout retrieval ([#82](https://github.com/knowttl/awx-axi/issues/82)) ([53d0fd9](https://github.com/knowttl/awx-axi/commit/53d0fd9c621e1216fb1d44946baf49642b9fa443))

## [0.1.11](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.10...awx-axi-v0.1.11) (2026-10-31)


### Bug Fixes

* scale host inspect test payloads to the shared output budget ([#70](https://github.com/knowttl/awx-axi/issues/70)) ([ae50db6](https://github.com/knowttl/awx-axi/commit/ae50db690f48aea8fb43356ee87923ff5cf7eae3))

## [0.1.10](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.9...awx-axi-v0.1.10) (2026-10-31)


### Features

* add bounded batch host inspection ([#67](https://github.com/knowttl/awx-axi/issues/67)) ([5b53084](https://github.com/knowttl/awx-axi/commit/5b530845189fd1f8269e9399eba08b9e84797923))


### Bug Fixes

* allow packaged installs with an empty npm cache ([#69](https://github.com/knowttl/awx-axi/issues/69)) ([a64e0fb](https://github.com/knowttl/awx-axi/commit/a64e0fb107d66d88aab442ba7f9484c9c728c1af))
* **core:** report invalid controller responses consistently ([#63](https://github.com/knowttl/awx-axi/issues/63)) ([015e057](https://github.com/knowttl/awx-axi/commit/015e057f2449e372ad481c4e156c1db872d5cc0e))
* correct startup diagnostics and hook installation reporting ([#66](https://github.com/knowttl/awx-axi/issues/66)) ([30a351c](https://github.com/knowttl/awx-axi/commit/30a351cc57e2b3434135500abfe1765e42f30e6f))
* install dependencies before pipeline validation ([#61](https://github.com/knowttl/awx-axi/issues/61)) ([a0cbec6](https://github.com/knowttl/awx-axi/commit/a0cbec624501b59c98dd130f8a6e0325b9a4f5fe))
* preserve safe diagnostics for invalid AWX responses ([#64](https://github.com/knowttl/awx-axi/issues/64)) ([5749fa3](https://github.com/knowttl/awx-axi/commit/5749fa31f07cdde27371cde6864ab1e123948c7b))

## [0.1.9](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.8...awx-axi-v0.1.9) (2026-10-28)


### Bug Fixes

* **docs:** clarify README setup and safety guidance ([#55](https://github.com/knowttl/awx-axi/issues/55)) ([e4cafda](https://github.com/knowttl/awx-axi/commit/e4cafda33eeec00a223f81a1de0884ffcce9f763))
* guide agents through read-only AWX investigations ([#59](https://github.com/knowttl/awx-axi/issues/59)) ([6e2b8f1](https://github.com/knowttl/awx-axi/commit/6e2b8f1b2166f4007a8e88f775f845c238f4e964))

## [0.1.8](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.7...awx-axi-v0.1.8) (2026-10-22)


### Features

* **core:** add bounded pagination and explicit collection completeness ([#50](https://github.com/knowttl/awx-axi/issues/50)) ([c048e52](https://github.com/knowttl/awx-axi/commit/c048e5221e88c082ee72497e6c733dce80cc0d24))
* extend bounded pagination to directory collections ([#52](https://github.com/knowttl/awx-axi/issues/52)) ([5327051](https://github.com/knowttl/awx-axi/commit/532705192e6596dd4ee9dfa1ec0db583834ef8fc))
* extend pagination controls to automation collections ([#51](https://github.com/knowttl/awx-axi/issues/51)) ([6c19452](https://github.com/knowttl/awx-axi/commit/6c19452032935c113dfb1c2562d12e931e29b027))


### Bug Fixes

* improve AWX guidance and secret redaction ([#48](https://github.com/knowttl/awx-axi/issues/48)) ([c8afa07](https://github.com/knowttl/awx-axi/commit/c8afa070d785cb6532186a9c81db915921b9ad5f))
* improve credential lock waiting and refresh AWX documentation ([#53](https://github.com/knowttl/awx-axi/issues/53)) ([ba8c78e](https://github.com/knowttl/awx-axi/commit/ba8c78e981abf54a0c2d2e465bf3becbbf07a444))
* list newest AWX jobs first ([#54](https://github.com/knowttl/awx-axi/issues/54)) ([557837e](https://github.com/knowttl/awx-axi/commit/557837ed9d27c53d1b3f71e9857e23748bd9b44d))

## [0.1.7](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.6...awx-axi-v0.1.7) (2026-10-18)


### Features

* **cli:** add live home dashboard and controller discovery ([#47](https://github.com/knowttl/awx-axi/issues/47)) ([4abd2e9](https://github.com/knowttl/awx-axi/commit/4abd2e96b71c418eabe699b6ea2ce991a94f84b0))


### Bug Fixes

* migrate approval list to --include-decided ([#45](https://github.com/knowttl/awx-axi/issues/45)) ([028a72c](https://github.com/knowttl/awx-axi/commit/028a72c2ea02de87b71e680a11f075ac7126d68d))

## [0.1.6](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.5...awx-axi-v0.1.6) (2026-10-16)


### Features

* hint at skill installation on bare invocation ([#42](https://github.com/knowttl/awx-axi/issues/42)) ([b965f95](https://github.com/knowttl/awx-axi/commit/b965f95282580e14dcdba081aaee3293c2b9e2ce))


### Bug Fixes

* the home view adds one hint line with the exact `npx skills add knowttl/awx-axi --skill awx-axi` command when the detected host has no installed skill, checked per host against that host's documented skill folders; no hint once installed or outside an agent host. ([b965f95](https://github.com/knowttl/awx-axi/commit/b965f95282580e14dcdba081aaee3293c2b9e2ce))

## [0.1.5](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.4...awx-axi-v0.1.5) (2026-10-12)


### Features

* adopt AXI credential profiles and protected PAT storage ([#39](https://github.com/knowttl/awx-axi/issues/39)) ([7c2569e](https://github.com/knowttl/awx-axi/commit/7c2569e85fde6ad02d740a29dc3ecf5d5076e511))
* support explicit per-profile HTTP controller opt-in ([#41](https://github.com/knowttl/awx-axi/issues/41)) ([0b27015](https://github.com/knowttl/awx-axi/commit/0b270152113a0c7e7a8b3fbe6899e33361723106))

## [0.1.4](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.3...awx-axi-v0.1.4) (2026-08-27)


### Features

* **domains:** add group and inventory source inspection ([#36](https://github.com/knowttl/awx-axi/issues/36)) ([7d09cb4](https://github.com/knowttl/awx-axi/commit/7d09cb4ebad12089659126452be37b05ae3f2a8a))
* **domains:** add top-level host inspection ([#34](https://github.com/knowttl/awx-axi/issues/34)) ([f6bd6a8](https://github.com/knowttl/awx-axi/commit/f6bd6a8dfe6c0a675dad42b7115f2f734bd53ab1))
* **schedule:** add prompt-on-launch fields to schedule mutations ([#38](https://github.com/knowttl/awx-axi/issues/38)) ([431675f](https://github.com/knowttl/awx-axi/commit/431675ff87501064d17c06bcd035d3ea3ffadbf7))
* **workflow:** inspect workflow template nodes ([#37](https://github.com/knowttl/awx-axi/issues/37)) ([be48e27](https://github.com/knowttl/awx-axi/commit/be48e275c2827c972761e8474ece25eef00bfe1f))

## [0.1.3](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.2...awx-axi-v0.1.3) (2026-08-24)


### Features

* expand AWX write-management coverage ([#31](https://github.com/knowttl/awx-axi/issues/31)) ([499b2aa](https://github.com/knowttl/awx-axi/commit/499b2aa64213b4c23ed44290109524fe599eba3d))
* **inventory:** support smart inventory filters ([#33](https://github.com/knowttl/awx-axi/issues/33)) ([1589518](https://github.com/knowttl/awx-axi/commit/1589518143a0abe84b5f9e9cbe606e9c06383316))

## [0.1.2](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.1...awx-axi-v0.1.2) (2026-08-11)


### Features

* **core:** implement write transport infrastructure and safety gates ([#21](https://github.com/knowttl/awx-axi/issues/21)) ([870d997](https://github.com/knowttl/awx-axi/commit/870d99790a4fe9c553b61d8aee9d74fc49b655ab))
* **core:** shared core - transport, auth, pagination, and the §4.3 traps ([#3](https://github.com/knowttl/awx-axi/issues/3)) ([ecb61ac](https://github.com/knowttl/awx-axi/commit/ecb61ac87f862c97a11ecd05321d0383f3642893))
* **domains:** add AWX inventory domain and synchronize skill discovery ([#8](https://github.com/knowttl/awx-axi/issues/8)) ([906c75c](https://github.com/knowttl/awx-axi/commit/906c75ca7782a25801989f051fbd8b23231473e0))
* **domains:** add notification, notification-template, and activity-stream domains ([#19](https://github.com/knowttl/awx-axi/issues/19)) ([8cbfefb](https://github.com/knowttl/awx-axi/commit/8cbfefb882d356c1656340685449c943f3d911c6))
* **domains:** add organization credential and user domains ([#13](https://github.com/knowttl/awx-axi/issues/13)) ([8134550](https://github.com/knowttl/awx-axi/commit/81345507fac5ba064bc60bb8e1623b622190ac7b))
* **domains:** add organization, credential, and user domain support ([#14](https://github.com/knowttl/awx-axi/issues/14)) ([6a0e036](https://github.com/knowttl/awx-axi/commit/6a0e0360e4c96b31939707932d80c6c19b24fdf8))
* **domains:** add read-only ad-hoc and project role read surfaces ([#12](https://github.com/knowttl/awx-axi/issues/12)) ([ce50d71](https://github.com/knowttl/awx-axi/commit/ce50d71c753c7cbefd9d8a373774a91d7e2d8b98))
* **domains:** add read-only system job surfaces ([#18](https://github.com/knowttl/awx-axi/issues/18)) ([36884e0](https://github.com/knowttl/awx-axi/commit/36884e00821b1db2076dc387f01294f1fe5c38c5))
* **domains:** add schedule and execution-environment support ([#9](https://github.com/knowttl/awx-axi/issues/9)) ([320ba22](https://github.com/knowttl/awx-axi/commit/320ba2274e40520e80b9f2dfca031b1118d0ce37))
* **domains:** implement Phase 2 Tier 3 deletion and resource mutation subcommands ([#25](https://github.com/knowttl/awx-axi/issues/25)) ([1958fcd](https://github.com/knowttl/awx-axi/commit/1958fcdf51832d4cf065a113e465182f46d57ff9))
* **domains:** implement read-only team and role domains ([#20](https://github.com/knowttl/awx-axi/issues/20)) ([a6d54a5](https://github.com/knowttl/awx-axi/commit/a6d54a5f68849808ac881afbbbb2466b6f28e0ee))
* **domains:** implement write subcommands with mandatory dry-run policy ([#22](https://github.com/knowttl/awx-axi/issues/22)) ([0a40b39](https://github.com/knowttl/awx-axi/commit/0a40b391a4303eef1f2b2a6df63e4e914537c5c9))
* implement job, template, workflow, and project domains ([#5](https://github.com/knowttl/awx-axi/issues/5)) ([c62e3ae](https://github.com/knowttl/awx-axi/commit/c62e3ae10e8a28f6e9d037855d277a1a0fb87eb8))
* scaffold the awx-axi repository and empty CLI shell ([#2](https://github.com/knowttl/awx-axi/issues/2)) ([2dcbc19](https://github.com/knowttl/awx-axi/commit/2dcbc19f378e4b6c1fa3ad522f151f6c2ff2af99))


### Bug Fixes

* **pkg:** add repository metadata and fix bin for provenance publish ([a2ac9e0](https://github.com/knowttl/awx-axi/commit/a2ac9e0800b55d627f0bb6d26cf44e198f430b46))
* **pkg:** add repository metadata and fix bin for provenance publish ([932d1d4](https://github.com/knowttl/awx-axi/commit/932d1d45a215685e2168e4c5f237759392b29853))
* repair skill markdown generation and add inventory constructed-show coverage ([#10](https://github.com/knowttl/awx-axi/issues/10)) ([b58ed7f](https://github.com/knowttl/awx-axi/commit/b58ed7f7bec73094fbee6322986be347fb0d7aa9))
* **skill:** include supported mutations in generated skill ([d6a84c6](https://github.com/knowttl/awx-axi/commit/d6a84c635557d05043af8502d37bd82923b9d3fb))
* **skill:** include supported mutations in generated skill ([f2ee945](https://github.com/knowttl/awx-axi/commit/f2ee9456a1106fc04cb611701f50334f313237f3))

## [0.1.1](https://github.com/knowttl/awx-axi/compare/awx-axi-v0.1.0...awx-axi-v0.1.1) (2026-08-11)


### Features

* **core:** implement write transport infrastructure and safety gates ([#21](https://github.com/knowttl/awx-axi/issues/21)) ([870d997](https://github.com/knowttl/awx-axi/commit/870d99790a4fe9c553b61d8aee9d74fc49b655ab))
* **core:** shared core - transport, auth, pagination, and the §4.3 traps ([#3](https://github.com/knowttl/awx-axi/issues/3)) ([ecb61ac](https://github.com/knowttl/awx-axi/commit/ecb61ac87f862c97a11ecd05321d0383f3642893))
* **domains:** add AWX inventory domain and synchronize skill discovery ([#8](https://github.com/knowttl/awx-axi/issues/8)) ([906c75c](https://github.com/knowttl/awx-axi/commit/906c75ca7782a25801989f051fbd8b23231473e0))
* **domains:** add notification, notification-template, and activity-stream domains ([#19](https://github.com/knowttl/awx-axi/issues/19)) ([8cbfefb](https://github.com/knowttl/awx-axi/commit/8cbfefb882d356c1656340685449c943f3d911c6))
* **domains:** add organization credential and user domains ([#13](https://github.com/knowttl/awx-axi/issues/13)) ([8134550](https://github.com/knowttl/awx-axi/commit/81345507fac5ba064bc60bb8e1623b622190ac7b))
* **domains:** add organization, credential, and user domain support ([#14](https://github.com/knowttl/awx-axi/issues/14)) ([6a0e036](https://github.com/knowttl/awx-axi/commit/6a0e0360e4c96b31939707932d80c6c19b24fdf8))
* **domains:** add read-only ad-hoc and project role read surfaces ([#12](https://github.com/knowttl/awx-axi/issues/12)) ([ce50d71](https://github.com/knowttl/awx-axi/commit/ce50d71c753c7cbefd9d8a373774a91d7e2d8b98))
* **domains:** add read-only system job surfaces ([#18](https://github.com/knowttl/awx-axi/issues/18)) ([36884e0](https://github.com/knowttl/awx-axi/commit/36884e00821b1db2076dc387f01294f1fe5c38c5))
* **domains:** add schedule and execution-environment support ([#9](https://github.com/knowttl/awx-axi/issues/9)) ([320ba22](https://github.com/knowttl/awx-axi/commit/320ba2274e40520e80b9f2dfca031b1118d0ce37))
* **domains:** implement Phase 2 Tier 3 deletion and resource mutation subcommands ([#25](https://github.com/knowttl/awx-axi/issues/25)) ([1958fcd](https://github.com/knowttl/awx-axi/commit/1958fcdf51832d4cf065a113e465182f46d57ff9))
* **domains:** implement read-only team and role domains ([#20](https://github.com/knowttl/awx-axi/issues/20)) ([a6d54a5](https://github.com/knowttl/awx-axi/commit/a6d54a5f68849808ac881afbbbb2466b6f28e0ee))
* **domains:** implement write subcommands with mandatory dry-run policy ([#22](https://github.com/knowttl/awx-axi/issues/22)) ([0a40b39](https://github.com/knowttl/awx-axi/commit/0a40b391a4303eef1f2b2a6df63e4e914537c5c9))
* implement job, template, workflow, and project domains ([#5](https://github.com/knowttl/awx-axi/issues/5)) ([c62e3ae](https://github.com/knowttl/awx-axi/commit/c62e3ae10e8a28f6e9d037855d277a1a0fb87eb8))
* scaffold the awx-axi repository and empty CLI shell ([#2](https://github.com/knowttl/awx-axi/issues/2)) ([2dcbc19](https://github.com/knowttl/awx-axi/commit/2dcbc19f378e4b6c1fa3ad522f151f6c2ff2af99))


### Bug Fixes

* repair skill markdown generation and add inventory constructed-show coverage ([#10](https://github.com/knowttl/awx-axi/issues/10)) ([b58ed7f](https://github.com/knowttl/awx-axi/commit/b58ed7f7bec73094fbee6322986be347fb0d7aa9))
* **skill:** include supported mutations in generated skill ([d6a84c6](https://github.com/knowttl/awx-axi/commit/d6a84c635557d05043af8502d37bd82923b9d3fb))
* **skill:** include supported mutations in generated skill ([f2ee945](https://github.com/knowttl/awx-axi/commit/f2ee9456a1106fc04cb611701f50334f313237f3))
