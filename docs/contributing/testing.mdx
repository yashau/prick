---
title: Testing
description: The test suites, what miri can honestly prove, what the fuzz targets check, and how Access is exercised for real rather than mocked.
sidebar:
  order: 2
---

```bash
mise run test
```

That fans out to eight suites. Playwright, miri and the fuzz targets are separate.

| Suite          | Runner                                  | Task                    |
| -------------- | --------------------------------------- | ----------------------- |
| Rust           | `cargo nextest`                         | `mise run test:rust`    |
| Rust doc tests | `cargo test --doc`                      | `mise run test:doc`     |
| Fuzz readers   | `cargo test` in `fuzz/`                 | `mise run test:fuzz`    |
| Worker         | Vitest with `@cloudflare/vitest-plugin` | `mise run test:js`      |
| Repo scripts   | `node --test`                           | `mise run test:scripts` |
| GitHub Action  | `node --test`                           | `mise run test:action`  |
| MCP server     | `node --test`                           | `mise run test:mcp`     |
| e2e harness    | `node --test` through `tsx`             | `mise run test:harness` |
| End-to-end     | Playwright                              | `mise run e2e`          |
| Purity proof   | `cargo miri nextest`                    | `mise run miri`         |
| Fuzzing        | `cargo fuzz` (libFuzzer)                | `mise run fuzz`         |

Doc tests get their own pass because nextest cannot run them. The action and the
MCP server run under plain Node rather than workerd, so they use `node:test`
rather than the Worker pool.

`mise run test:rust:system-proxy` runs one test that `test:rust` skips:
on Windows, it writes a proxy into the signed-in user's Internet Options
and checks that a request goes through it. It puts the previous settings
back when it finishes, but every program reads that setting while it runs,
so CI's Windows job runs it and a contributor runs it by choice. On Linux and
macOS the task finds no test and fails.

## The OpenAPI document cannot go stale

```bash
mise run openapi        # regenerate docs/openapi.json from the router
mise run openapi:check  # fail if it is stale
```

`openapi:check` runs in CI, and `packages/app/test/http/openapi.test.ts`
deep-compares the committed document against what the router actually serves. The
task exists separately so a stale document fails with one obvious message rather
than inside a suite.

## The API keeps the previous release's clients working

```bash
mise run openapi:compat  # fail on a change that breaks a client of the last app-v release
```

A user's `prk` is often older than the server it talks to, so the server keeps
every promise the previous release made. `openapi:compat` compares this checkout
with the latest `app-v*` tag, read with `git show`, so a release moves the
baseline with no edit:

- `docs/openapi.json` through `oasdiff breaking --fail-on WARN`: a removed route,
  method or response field, a request field that became required, a narrowed
  type or enum, a removed success status. Warnings fail as well, because "an
  optional response field was removed" breaks a client that reads it.
- The error codes in `ERROR_STATUS` (`packages/app/src/lib/server/core/errors.ts`),
  which the spec leaves as a plain string. `prk --json` passes the code through
  as `server_code`, and a client takes its exit code and its retry decision from
  the status the code is sent with. Every code of the previous release must
  still exist with the same status; adding one is fine.

The fix for a failure is to keep the old shape alongside the new one until no
supported client needs it, the same way a migration is additive.

## The Worker suite

Vitest runs the **real Hono app against a real D1** inside miniflare, offline.

`main` points at a Hono-only test entry
(`packages/app/src/lib/server/http/test-entry.ts`) rather than at the built
SvelteKit Worker, so the server suite never needs a UI build. The crypto and
write-path tests are the ones that must stay fast and always green; making them
wait on a UI build is how a suite stops being run.

:::note[API shape moved]
The pool is a Vite **plugin** — `cloudflareTest(options)` from
`@cloudflare/vitest-plugin` — taking what older releases read from
`test.poolOptions.workers`. Many tutorials still show the
`@cloudflare/vitest-pool-workers/config` + `defineWorkersConfig()` shape, which
no longer exists.
:::

### Access is exercised, not mocked

JWT verification is exactly where a security bug would live, so it is the last
thing that should be replaced with a stub.

The seam is `ACCESS_CERTS_URL` — a legitimate piece of Worker configuration, not
a code path. The harness generates a **real RS256 keypair** in setup and serves
it as JWKS, so the tests drive the real verifier end to end.

The harness is built on miniflare's `outboundService`, which runs in the Vitest
host process, rather than on a request-level fetch mock: the pinned pool does not
expose one. Key material and fetch counters therefore cross into workerd as JSON.

A **sentinel test** greps the entire shipped source tree for the harness origin,
imports from the test tree, `cloudflare:test`, `NODE_ENV` branches and
`import.meta.vitest` blocks. Nothing under `src/` may reference any of them, so
the test seam provably never ships. It runs over the whole tree rather than a
list somebody has to remember to extend.

### Negative cases the JWT suite must keep covering

Wrong audience, wrong issuer, expired, unknown key id, `alg: none`, RS256→HS256
confusion — and **`nbf` absent**, because service tokens do not carry one and a
verifier that requires it rejects every machine client.

## The crypto tamper suite

The specification for the encryption layer's behaviour is
`packages/app/test/crypto/`. Encrypt a value in environment A at version 3, then
assert that decryption **throws** for every one of:

- The same blob presented with `environment_id = B` — the cross-environment
  transplant.
- The key name changed.
- The version presented as 2 or as 4 — rollback and roll-forward replay.
- A flipped bit in the ciphertext, the tag, or the IV.
- A truncated envelope.
- An unknown format byte.
- An unknown key id.

Plus the length-prefix injectivity property: `{key: "AB", env: "C"}` and
`{key: "A", env: "BC"}` must produce different additional data. A separator
scheme fails exactly that, which is why the encoding is length-prefixed. See
[Encryption](/architecture/encryption).

## What miri can honestly do

`mise run miri` runs against **`prick-core` only**. It cannot touch the network,
`Command`/`exec`, or FFI — so the `unsafe` in `prick-exec`, where miri would be
most valuable, is exactly what it cannot reach. That is a reason to keep that
surface small, not a reason to claim coverage.

Since `prick-core` is `#![forbid(unsafe_code)]`, miri will find approximately
nothing there. Its value is **enforcement, not discovery**: a green run is a
machine-checked proof that the crate is genuinely pure, because it cannot pass if
someone adds a file read, a clock call or an FFI dependency.

The nightly toolchain it uses is date-pinned. A rolling nightly makes the job
flaky on unrelated pull requests.

## What the fuzz targets check

```bash
mise run fuzz                              # every target, 60 seconds each
mise run fuzz:one render --seconds 3600    # one target, for as long as you like
```

`fuzz/` holds one libFuzzer target per parser or formatter that reads input
someone else controls: `.env` documents, key names, the output formats, CalVer,
server URLs, the TOML files `prk` loads, scopes and path segments, redaction, a
server's response headers and `<title>`, and the OAuth redirect. Each target's
header lists its properties. Not panicking is the floor; most targets check that
output reads back as its input, through a reader in `fuzz/src/lib.rs` written
from the consumer's grammar rather than from prick's formatter:

- `env` output is read back by `dotenv::parse`.
- `shell` output is read by a POSIX-shell reader that refuses any character
  reaching the shell unquoted.
- `yaml` output is read by a reader that accepts only what YAML 1.2 and YAML 1.1
  readers both read back unchanged.
- `json` output is read by `serde_json`.
- A key that fails `keyname::validate` is never written, in any format.
- `redact` is checked against a reference that covers every occurrence of every
  secret, overlapping ones included.

The targets run on the date-pinned nightly miri uses. Inputs that once found a
bug are committed under `fuzz/seeds/<target>/`, so every run replays them. A
crash leaves its input in `fuzz/artifacts/<target>/`; reproduce it with
`cargo fuzz run <target> <file>` under that nightly, fix the code under test with
a unit test, and add the input to the target's seeds.

CI runs every target for 60 seconds when a fuzzed crate or `fuzz/` changes. That
is a smoke run that replays the seeds and explores a little around them. A
longer search is `fuzz:one`, run on purpose.

## The write-path suite

`packages/app/test/core/secrets-atomicity.test.ts` is the specification for the
properties the write path exists to have. These all exist and must keep passing:

- **The partial-write regression test.** Seed 5 secrets, issue a full replace whose
  third row fails, and assert the environment still holds exactly the original 5 at
  the original revision, **with no audit row** — and that the original values still
  reveal afterwards. This is the test that proves the batch is a real transaction.
- **One `batch()`, whatever the size.** Exactly one `batch()` for a 40-key write
  despite chunking, and still one at 250 keys where chunking produces about 45
  statements. Asserted by counting through a binding proxy, not by inspection.
- **Both branches of the optimistic guard.** A matching `expected_rev` applies and
  the guard is a no-op rather than an insert; a stale one aborts with
  `PRECONDITION_FAILED` and changes nothing.
- **Per-key version races.** Retry once and win, leaving **no gap** in the version
  history; give up with `VERSION_CONFLICT` after losing twice, having written
  nothing.
- **The size cap**, counted against the **resulting** environment rather than the
  request, refusing rather than splitting the batch.

`packages/app/test/http/permissions.test.ts` drives the permission matrix per
operation per actor, and adds the cases that are easy to get wrong: a disabled
identity outranking a global admin grant, a role held **only** through a group,
a group holding no grants conferring nothing, an expired group grant lapsing
exactly like a direct one, and a service token going through the identical code
path.

`packages/app/test/core/keyring.test.ts` is **rekey correctness**, and the three
clauses are asserted together in one test because each alone is worthless:

- **A genuine two-key ring.** The rows are seeded under a separate single-key ring
  so they really predate the rotation, and the test asserts the active kid
  actually changed and the old one is now the retired one. Rotating a key in
  place would pass a weaker version of this.
- **Every value still decrypts.** The environment carries history and a tombstone
  — A@1, B@1, B@2, C@1 and a deleted C@2 — and every value row is decrypted
  individually against an expected `key|version → plaintext` map, with the value
  and tombstone counts both asserted so a silently skipped row cannot hide.
- **No version changed.** `(id, environmentId, key, version, op)` is captured for
  every row before and compared as a whole array after, so an appended, dropped
  or renumbered row fails too.

The suite also pins the properties the design turns on: `safeToRemoveOldKey` goes
false while a single row still references a retired kid, a rekey is one `batch()`
and a second run is a no-op, and a row that will not decrypt fails the page
rather than being skipped. That last one is the load-bearing case — a skipped row
still counts as gone, so the ring would report itself safe to prune while an
unreadable value remained.

## CLI tests

Each crate carries its own integration tests under `crates/*/tests/`:

| Crate        | Covers                                                            |
| ------------ | ----------------------------------------------------------------- |
| `prick-api`  | `ops.rs`, `responses.rs` — the error matrix and header behaviour  |
| `prick-auth` | `login.rs` — the OAuth handshake                                  |
| `prick-exec` | `launch.rs`, `unix_exec.rs`, `windows_batch.rs` — the launch path |

### The previous server's answers

`crates/prick-api/tests/old_server.rs` calls every op in `ops` (the list
`contract.rs` uses) against a server that answers each route of a previous
release's spec, and every op must succeed: on the answers that release's Worker
actually gave, on answers built from its spec with only the required fields and
every nullable field `null`, and on answers with every declared field. Each
error envelope that Worker sent (401, 403, 404, 409, 412, 422, 500, 503) is then
served on every route, and every op must report the server's own code and the
kind its status means. The fixtures are per release under
`crates/prick-api/tests/fixtures/responses/<app tag>/`: the tag's
`docs/openapi.json` and `captured.json`, recorded by hand after an app release by
running `e2e/capture-responses.ts` in a checkout of the tag.

Unit tests live beside the code in `crates/prk/src/`, including the assertions
that a client secret never survives `Debug` formatting and that `--help` cannot
print an environment variable's value.

What the CLI suite must keep covering as it grows: the exit-code table; stderr
**byte-empty** on a `--json` success and stdout byte-empty on a `--json` failure;
no secret value on any error path; the output-format round-trips, with `shell`
output verified by actually evaluating it under `dash`, `bash`, `zsh` and
`busybox sh`; and `prk run` integration — argv preserved exactly, non-UTF-8 argv,
`SIGTERM` → 143, `SIGINT` → 130, `prk run -- yes | head -1` terminating, and
`npm.cmd --version` on Windows.

That `yes | head -1` case is not decoration. Rust sets `SIGPIPE` to `SIG_IGN` at
startup, and without resetting it to `SIG_DFL` before `exec` the pipeline hangs
forever.

### Profiles and server selection

Choosing a server is the CLI's main security decision, so it has three suites
of its own, one per layer:

| Suite                                           | Covers                                                                                                               |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `crates/prick-core/src/profile/tests.rs`        | Name, URL and instance-id grammar; `config.toml` validation; automatic names; project-file rules                     |
| `crates/prick-core/src/profile/select/tests.rs` | The precedence table, exhaustively: tiers, conflicts, empty values, renamed and unknown names, selection by instance |
| `crates/prick-auth/src/profiles/tests.rs`       | The files on disk: the update path, per-profile credential files, the lock, version refusal, the project-file search |
| `crates/prk/src/target/tests.rs`                | Every check that holds a command to its server, against real files in a temporary configuration directory            |

The first two run under miri with the rest of `prick-core`. The properties
they exist to keep:

- **Updating writes nothing.** A configuration directory holding only a
  `credentials.json` from a single-server install resolves to the profile
  `default`, and a snapshot of every file under the directory, bytes included,
  is identical afterwards. A read never creates the directory.
- **The legacy file stays byte-identical.** When something new is recorded —
  the first instance a server reports — `config.toml` is written and
  `credentials.json` keeps its exact bytes, so an older build on the same
  machine keeps reading it.
- **Concurrent configuration writes all land.** Eight threads each add a
  profile under the lock; all eight persist, and the lock file is gone
  afterwards.
- **Identical deployments are refused.** The fixture in `target/tests.rs` is
  two organisations running the same application: the same project,
  environment and key names, and nothing in a request to tell them apart but
  the instance id each server reports. The tests assert that a
  profile pointed at the other deployment, a server that stops reporting its
  instance, and an `--expect-instance` mismatch are each refused, and that a
  bare URL with no profile sends no extra request.
- **Project files only allow.** A `url` key is refused; a file listing several
  deployments cannot choose; a `.prick.local.toml` cannot select an instance
  the shared file does not list; the upward search stops at the repository
  root and at the home directory.
- **A session never crosses servers.** When an older `prk` writes another
  server's session into `credentials.json`, the file is handed to that server's
  profile and the previous owner moves to a fresh, empty file. No session file
  is moved, so the older `prk` keeps its sign-in, and the hand-over happens
  once.

#### When the on-disk layout changes

Any change to what `prk` keeps on disk — a new file, a new `config.toml` field,
a different credential layout — needs a test that builds the **previous**
layout and proves the new build reads it without writing:

1. Build the old layout in a `tempfile::tempdir()`, the way the old build wrote
   it: through `store.legacy_tokens().save(...)` for a session, or by writing
   the exact bytes of an old `config.toml` with `std::fs::write`.
2. Take `snapshot(dir)` from `crates/prick-auth/src/profiles/tests.rs`.
3. Run the read path: `store.load()`, or `resolve_with(...)` in
   `target/tests.rs`, which goes through selection as a command would.
4. Assert the outcome, and that `snapshot(dir)` is unchanged.

Then a second test for the first write: record the new thing, and assert that
every file an older build reads still has the bytes it had. A field whose loss
on rewrite by an older build would weaken a check bumps `CONFIG_VERSION`
instead, so the older build refuses the file rather than rewriting it.

#### What each release wrote

`crates/prk/tests/fixtures/on-disk/<release>/` holds what a released `prk` itself
wrote, one case per directory: a sign-in, two servers with every field
`prk profile set` records and the default moved, a rename and its tombstone,
`.prick.toml` and `.prick.local.toml` pins, and one profile per URL form in
`urls.txt`. Each case keeps that binary's own `prk --json profile list` (and
`profile show` from the pinned project) as `expect.json`. `tests/on_disk.rs`
loads every case of every release with the current build and requires the same
output, no write on read, a `profile remove` of each profile that leaves the
rest as they were, and session files written back exactly as the release wrote
them. The pre-profiles release (2026.1004.0) contributes its one
`credentials.json`, which must read as the `default` profile.

The files are recorded by hand, never in CI, with the release's own binary:

```bash
mise run fixtures:disk ./prk v2026.1119.0
```

Sign-ins go to a stub on fixed loopback ports with fixed instance ids, so a
re-run changes nothing but token expiry times. A new URL form is one line in
`urls.txt` and a re-run for each release whose binary you have.

## End-to-end

Playwright against a locally built Worker, with its own Access harness under
`e2e/harness/`. The harness builds `packages/app`, copies the Build Output into
one directory per Worker under `e2e/.playwright/`, derives each copy's
configuration from the built one, migrates and seeds a fresh local D1 with
`cf d1 ... --local`, and serves each Worker with `vite preview`. The derived
configuration has unit tests of its own (`mise run test:harness`). The specs:

| Spec                    | Asserts                                                              |
| ----------------------- | -------------------------------------------------------------------- |
| `secrets-table.spec.ts` | A value is absent from the DOM until Reveal completes; auto-mask     |
| `ssr-boundary.spec.ts`  | No value appears in a server-rendered page payload                   |
| `import-export.spec.ts` | The `.env` dry-run diff, and an export that round-trips              |
| `access.spec.ts`        | Grants and revocation from the UI                                    |
| `groups.spec.ts`        | A role reaching an identity through a group, and removal revoking it |
| `rbac-ui.spec.ts`       | The same, rendered: the screen names the decisive group              |
| `journey.spec.ts`       | The whole flow in one serial run, in a project of its own            |
| `api-flow.spec.ts`      | The API path the client-rendered subtree uses                        |
| `headers.spec.ts`       | `frame-ancestors 'none'` and `Cache-Control: no-store` where needed  |
| `keyboard.spec.ts`      | A keyboard-only walkthrough                                          |
| `accessibility.spec.ts` | An accessibility scan                                                |

### The browsers

`mise run e2e:install` downloads the browser binaries. It does **not** install
system libraries, and CI does not either: the ubuntu-24.04 runner image ships
Chrome, Chromium, Edge and Firefox as packages, so the shared libraries Chromium
links against are already present, and running `apt-get update` there once stalled
the job for twenty-four minutes against an unreachable mirror.

On a bare Linux box those libraries genuinely are missing. Run
`mise run e2e:install:deps` once — it needs root, which is the other reason it is
not folded into `e2e:install`. If you skip it and need it, Playwright refuses to
launch and names the packages.

## Before you open a pull request

```bash
mise run ci
```

It is a superset of CI — it also runs `audit` and the full `build`, which CI
deliberately leaves out — so a green run here is a green run there. See
[Development](/contributing/development#everyday-tasks) for why those two are
local-only.

`ci-ok` is the only required status check in the repository: with a paths
filter, a skipped job reports "skipped", and a _required_ check that is skipped
blocks the pull request forever. `ci-ok` runs with `if: always()` and treats
skipped as pass.

## Next steps

- [Releasing](/contributing/releasing)
- [Development](/contributing/development)
