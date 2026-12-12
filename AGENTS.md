# AGENTS.md

Guidance for AI coding agents working in this repository. Humans should read `CONTRIBUTING.md`.

## What this is

A self-hosted secrets manager on Cloudflare. Two halves in one repo:

- `crates/` — Rust workspace, produces the `prk` CLI binary.
- `packages/app` — one Cloudflare Worker serving both a Hono JSON API (`/api/*`) and a SvelteKit
  admin UI (everything else).

Plus, around them: `packages/shared` (zod schemas both halves validate against), `packages/mcp` and
`packages/npm/prick` (published alongside the CLI), `packages/docs` (a **separate** Worker that
renders the root `docs/` Markdown in place), `action/` (the composite GitHub Action), and `fuzz/`
(libFuzzer targets for the parsers and formatters, a cargo workspace of its own).

## Setup

```bash
mise trust && mise run bootstrap
```

Install **only** mise. It pins Rust, Node, pnpm and every dev tool. A system-wide install of
any of them shadows the pinned version.

## Tasks

`mise run <task>` is the entry point for everything. Invoking `cargo`, `pnpm`, `oxlint`, `oxfmt` or `cf`
directly bypasses the pins and the `TZ=UTC` every task sets — reach for a task first, and add one if
none fits. `mise tasks` lists them all with descriptions.

Aggregates are pure fan-out and **every leaf is individually runnable.** Run the aggregate; when it
fails, narrow to the leaf rather than re-running the whole gate.

### Gates

`mise run ci` is all of them, in the order CI runs them. **Run it before declaring work done** — it
is a superset of `ci.yml`, so a green run here is a green run there.

A superset, not a mirror, and the difference is two tasks. `mise run ci` also runs `audit` and the
full `build`; CI runs neither.

CI gates Rust advisories through `deny`. Its `[advisories]` section fails on any RustSec
vulnerability in `Cargo.lock`, on a yanked crate, and on an unmaintained or unsound advisory against
a direct dependency. The `rust-deny` job runs it on every pull request and push to main that changes
the Rust tree, `Cargo.lock`, `deny.toml` or the shared CI and tool files (the `rust` paths filter).
An advisory is published without anyone pushing a commit, so a new one turns every such pull request
red until the lockfile is fixed, including pull requests that touch nothing it names. That is
intended: a crate with a known vulnerability blocks merging until someone deals with it.

`audit` stays local, and it reaches past `deny`: `audit:js` checks the pnpm tree, which `deny` does
not read, and `audit:rust` (`cargo audit --deny warnings`) also fails on unmaintained, unsound and
notice advisories against transitive crates.

`build` is left out because `lint:rust` compiles every target already, and the only thing
`build:rust` adds is `--release`, which the release workflow does on a tag.

| Gate             | Covers                                                                                                                       | Narrow to                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bootstrap`      | Workspace dependencies + git hooks                                                                                           | `bootstrap:js`, `bootstrap:hooks`                                                                                                                         |
| `fmt:check`      | Fails if anything is unformatted                                                                                             | `fmt:check:rust`, `fmt:check:fuzz`, `fmt:check:js`                                                                                                        |
| `lint`           | clippy, Oxlint, svelte-check, astro check, nimbus-docs lint, actionlint, zizmor, pinact, typos, file size, fuzz lock in step | `lint:rust`, `lint:fuzz`, `lint:js`, `lint:svelte`, `lint:docs`, `lint:actions`, `lint:zizmor`, `lint:pinact`, `lint:typos`, `lint:loc`, `lint:fuzz-lock` |
| `typecheck`      | TypeScript across the workspace                                                                                              | —                                                                                                                                                         |
| `test`           | Rust, doc, fuzz-reader, Worker, script, action, MCP and e2e-harness suites                                                   | `test:rust`, `test:doc`, `test:fuzz`, `test:js`, `test:scripts`, `test:action`, `test:mcp`, `test:harness`                                                |
| `openapi:check`  | Fails if `docs/openapi.json` is stale                                                                                        | regenerate with `openapi`                                                                                                                                 |
| `openapi:compat` | Fails if the API breaks a client of the latest `app-v` release                                                               | —                                                                                                                                                         |
| `deny`           | Licences, bans, advisories, the git-source ban                                                                               | `deny:rust`, `deny:fuzz`                                                                                                                                  |
| `audit`          | Advisories against every dependency tree                                                                                     | `audit:rust`, `audit:fuzz`, `audit:js`                                                                                                                    |
| `miri`           | The purity proof for `prick-core`                                                                                            | —                                                                                                                                                         |
| `fuzz`           | Every fuzz target for 60 seconds; fails on a crash, a hang or a broken property                                              | `fuzz:one <target> --seconds N`                                                                                                                           |
| `build`          | CLI, Worker bundle and MCP server                                                                                            | `build:rust`, `build:js`, `build:mcp`                                                                                                                     |
| `docs:build`     | The documentation site; a warning fails it                                                                                   | —                                                                                                                                                         |
| `e2e`            | Playwright; `e2e:install` fetches the browsers first                                                                         | `e2e:install`, `e2e:install:deps`                                                                                                                         |
| `version:check`  | Every manifest carries the same version                                                                                      | —                                                                                                                                                         |

`fuzz` runs on the date-pinned nightly that miri uses. Each target in `fuzz/fuzz_targets/` states
the properties it checks in its header; most read prick's output back through a reference reader in
`fuzz/src/lib.rs`, written from the consumer's grammar. `fuzz/seeds/<target>/` is committed and holds
the starting inputs plus every input that once found a bug, so each run replays them;
`fuzz/corpus/` is libFuzzer's working corpus and `fuzz/artifacts/` holds a crashing input, and both
are git-ignored. A crash a target finds is a bug in the code under test: fix it there with a unit
test, and add the input to the target's seeds. `fuzz/` is its own cargo workspace, so every Rust gate
names it separately (`fmt:check:fuzz`, `lint:fuzz`, `test:fuzz`, `deny:fuzz`, `audit:fuzz`).
`lint:fuzz-lock` keeps its lockfile in step: a crate both lockfiles hold must be at a version
`Cargo.lock` holds, so the fuzzers run against the crates the CLI ships with.

`e2e:install` downloads browser binaries and nothing else. `e2e:install:deps` installs the system
libraries Chromium links against; it needs root, and CI deliberately does not run it, because the
ubuntu-24.04 image already carries them and `apt-get update` on that runner stalls indefinitely often
enough to have wedged the `e2e` job outright. Run it only on a bare Linux box.

### Version and release

Never hand-edit a version; see the Conventions below for why the tag is the source of truth.

| Task                                  | Does                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `version:plan`                        | Compute today's CalVer and the tag that would claim it. Read-only                                                  |
| `version:check`                       | Assert every manifest carries the same version. Read-only                                                          |
| `version:set`                         | Stamp a version into every manifest. CI calls this immediately before compiling                                    |
| `cli:next` / `docs:next` / `app:next` | Print the version and tag the next release would take. Read-only, never prompts                                    |
| `cli:dry`                             | Dispatch `cli-release.yml` with `dry_run=true` on the **current branch** — rehearses everything, publishes nothing |
| `cli:cut` / `docs:cut` / `app:cut`    | **Releases it.** Tags and pushes; that push is the only trigger (`app:cut` triggers nothing)                       |
| `app:set`                             | Stamp the web app's version into `packages/app/src/lib/version.js`. Never commit the stamp                         |
| `cli:status` / `docs:status`          | Follow the most recent run. Read-only                                                                              |

`*:cut` demands a typed confirmation of the **tag**, so it cannot be answered from muscle memory.
`--yes` skips it, for automation only.

**Do not cut a release unless you were asked to cut one.** npm versions are immutable and a tag is
never deleted and re-pushed — the fix for a bad release is to roll forward to the next `N`. The
read-only tasks (`*:next`, `version:plan`) answer "what would this take?" without claiming anything.

`build:auditable`, `build:dist` and `audit:bin` exist for the release workflow — per-target builds,
and the RustSec check that reads a built binary's embedded dependency list. You rarely run them.

### Local development

| Task                          | Does                                                    |
| ----------------------------- | ------------------------------------------------------- |
| `dev`                         | Worker + SvelteKit dev server                           |
| `demo`                        | A signed-in, seeded copy of the app, for browsing       |
| `docs:dev`                    | Documentation site with hot reload                      |
| `docs:build` / `docs:preview` | Build the docs site / build it and serve it as deployed |
| `openapi`                     | Regenerate `docs/openapi.json` from the Hono router     |
| `fmt`                         | Format everything in place                              |
| `clean`                       | Remove build outputs and installed dependencies         |

`dev`, `demo`, `docs:dev` and `docs:preview` are servers: they do not exit. Do not block a turn on one.

**`dev` answers 401 to everything, and that is correct.** There is no Cloudflare Access in front of a
local server, and the Worker has no bypass — a "skip verification locally" flag would be a code path
in the shipped Worker whose purpose is accepting an unverified identity. Use `demo` to browse the UI:
it reuses the e2e harness to supply a _real_ signed assertion the verifier accepts unmodified, seeds
projects, environments, secrets with history and a few audited reads, and serves the result on
loopback. `PRICK_DEMO_ROLE` (`admin`, `writer`, `reader`) changes who you are signed in as;
`PRICK_DEMO_PORT` moves it off 7788.

**Stop `demo` before running `e2e`.** It serves its Workers out of `e2e/.playwright`, so on Windows
`e2e` refuses to clear its work directory, and the failure does not name the demo server as the
cause. Ctrl-C is enough; a killed parent leaves `workerd` behind, and then only stopping that process
frees the directory.

## Rules that are enforced by tooling

Breaking these fails the build, not review.

1. **No writes to stdout/stderr outside `crates/prk/src/output/`.** `print_stdout` and
   `print_stderr` are denied workspace-wide. This exists so that leaking a secret into a log line is
   a compile error. Add a helper to `output`; never widen the allow.
2. **`prick-core` is pure** — no I/O, no async, no `unsafe`, no FFI. `mise run miri`
   (`cargo miri nextest run --package prick-core`) is a machine-checked proof of that; it cannot pass if you add a file read, a clock call, or an FFI
   dependency. Put impure code in `prick-api` / `prick-auth` / `prick-exec` instead.
3. **Every `prk` command is classified as a read or a write.** `Command::writes_server` in
   `crates/prk/src/cli.rs` matches every subcommand by name, so a new one does not compile until it
   is classified. With two or more profiles a write must name its server deliberately; that rule is
   only as good as this list.

## Rules that are not mechanically enforced — you must hold these yourself

1. **Never log, print, or embed a secret value.** Error messages name the _key_, never the value.
   Values are `SecretString`; do not `{:?}` your way around the redacted `Debug`.
2. **Do not describe this project by comparison to another.** It stands alone, so a reader has no
   referent for "what X did". State the property and the hazard on their own terms — "a decrypt
   failure must be loud, because a silently skipped row becomes a `.env` that deploys production
   without `DATABASE_URL`" carries the whole argument and needs no absent other. Nothing checks
   this; it is yours to hold.
3. **Describe what the code does, not what it does not do.** No roadmap notes, no "not yet", no
   "currently prints JSON because table rendering is missing", no gap inventories. A reader wants
   the behaviour they can rely on today; an absence dates the moment it is filled and quietly
   becomes a lie. Where the absence is load-bearing, state it as the positive property it really
   is — "a slug is permanent", not "there is no way to change a slug"; "you drive the rekey", not
   "there is no cron trigger". Naming a rejected alternative to justify a design stays fine; that
   is an argument, not an inventory.
4. **Never return a secret value from a SvelteKit `+*.server.ts` load or form action.** SvelteKit
   serialises those into the page payload. Secret values reach the browser only via a client-side
   `fetch` to `/api/*`, from the `ssr = false` subtree.
5. **Never widen an AAD.** Ciphertexts are bound to `(purpose, environment_id, key, version)`. If a
   mutation changes any of those, you must decrypt and re-encrypt — never copy a ciphertext blob
   between rows. There is no cheap rename.
6. **Never write a mutation without an audit row in the same `batch()`.** The audit insert is the
   last statement in the transaction so that an un-audited mutation is impossible.
7. **Never split a bulk write across multiple `batch()` calls.** That destroys atomicity. If it does
   not fit, reject it with 413.
8. **Never swallow a decrypt failure.** A tamper attempt must be the loudest thing in the system.
9. **One `prk` invocation talks to exactly one server instance.** A `Context` is built from one
   resolved `Target` and has no setter. Never add a code path that reads from one profile and
   writes to another, or that takes a server URL from repository content: a project file may
   allow instances, never select a URL. Two deployments of the same app can share every name and
   the same Access organisation, so the instance id is the only thing that tells them apart.
10. **Verify the instance before a secret value leaves the machine.** Every server request
    goes through `Context::authenticate`, which checks the server's instance against the
    profile's pin, `--expect-instance` and the project's allow list before the command sends
    anything of its own. Do not add a request path that skips it.
11. **Never break reading the previous release's on-disk layout.** `credentials.json` stays wire
    version 1 and readable by the previous release, and updating writes nothing. A `config.toml`
    change whose loss on rewrite would weaken a check bumps its `version`. Every layout change adds
    a test against the old layout. After each CLI release, record what its binary writes with
    `mise run fixtures:disk <prk> <tag>` and commit the result: `crates/prk/tests/on_disk.rs`
    loads every recorded release with the current build. A new URL form is one line in
    `crates/prk/tests/fixtures/on-disk/urls.txt`, recorded the same way.
12. **A profile name is a local label.** It never identifies a server, never becomes a path, and
    is never the only thing in a committed file that selects a server. The instance pin
    identifies the server.

## Conventions

- Migrations are **additive only**; they apply before the new code deploys. Destructive changes take
  three releases (add nullable + backfill → require → drop).
- Versions are CalVer and machine-managed. Every manifest reads `0.0.0-dev`; the git tag is the
  source of truth. **Never hand-edit a version.**
- Three release lines, one mechanism: `cli:*` on the `v` tag prefix, `docs:*` on `docs-v` and
  `app:*` on `app-v`. The app line has no workflow; `app:set` stamps its version before a deploy.
  **Cutting the version is what releases it** — `mise run cli:cut` / `docs:cut` push the tag, and
  that push is the only trigger for `cli-release.yml` / `docs-release.yml`. Neither workflow
  computes a version, and nothing in CI moves a ref. See `docs/contributing/releasing.mdx`.
- Conventional Commits. We squash-merge, so the PR title becomes the commit message.
- `unsafe` belongs only in `prick-exec`, needs a `// SAFETY:` comment, and needs integration tests —
  miri cannot reach it.

## Where things live

| Concern                                    | Path                                           |
| ------------------------------------------ | ---------------------------------------------- |
| Pure logic (parsing, formatting, escaping) | `crates/prick-core/`                           |
| HTTP client, error classification          | `crates/prick-api/`                            |
| Access OAuth, token storage                | `crates/prick-auth/`                           |
| Profile model, server selection (pure)     | `crates/prick-core/src/profile.rs`             |
| Profile and project-file persistence       | `crates/prick-auth/src/profiles.rs`            |
| Which server a run targets, its checks     | `crates/prk/src/target.rs`                     |
| Deployment instance id                     | `packages/app/src/lib/server/core/instance.ts` |
| Process spawn, signals                     | `crates/prick-exec/`                           |
| Fuzz targets and their reference readers   | `fuzz/`                                        |
| CLI commands and rendering                 | `crates/prk/`                                  |
| Domain logic, transport-agnostic           | `packages/app/src/lib/server/core/`            |
| Crypto (envelope, AAD, keyring)            | `packages/app/src/lib/server/crypto/`          |
| Access JWT verification                    | `packages/app/src/lib/server/auth/`            |
| Hono route mounting and middleware         | `packages/app/src/lib/server/http/`            |
| Worker deployment config (`cf`, `vite`)    | `packages/app/cloudflare.config.ts`            |
| Drizzle schema                             | `packages/app/src/lib/server/db/schema.ts`     |
| UI routes                                  | `packages/app/src/routes/`                     |
| Prose documentation                        | `docs/` (root, not `packages/docs/`)           |

The domain layer takes `(db, actor, input)` and knows nothing about HTTP. Hono routes and SvelteKit
loads are both thin transports over it — so authorization is written once, in `core`.

`docs/openapi.json` is **generated** from the Hono router by `mise run openapi`, and
`mise run openapi:check` fails if it is stale. Never hand-edit it; if you changed a route,
regenerate it in the same commit. It is the source of truth for the HTTP surface, and
`docs/reference/api.mdx` summarises it rather than duplicating it.

## UI

Components come from the **shadcn-svelte registry** (`pnpm dlx shadcn-svelte@latest add <name>`).
Do not hand-roll a component the registry provides. Svelte 5 runes only — `$props()`, `$state`,
`$derived`; `$effect` for genuine side effects, never derived data.
