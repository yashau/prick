#!/usr/bin/env node
// Fail if this checkout's HTTP API breaks a client of the previous release.
//
// The CLI and the server are updated independently, so the `prk` already on a
// user's machine keeps talking to a server that has moved on. Whatever that
// `prk` relies on has to keep working. Two parts of the contract are checked,
// each against the latest `app-v*` tag, so cutting a release moves the
// baseline with no edit here:
//
// 1. docs/openapi.json, through `oasdiff breaking`: a removed route, method or
//    response field, a newly required request field, a narrowed type or enum,
//    a removed success status. Warnings fail too: "an optional response field
//    was removed" is a warning to oasdiff and a broken field to a client that
//    reads it.
// 2. The error codes, which the spec does not enumerate. `ApiError.code` is a
//    plain string there, but `prk --json` passes it through as `server_code`
//    for scripts to match on, and a client decides its exit code and whether
//    to retry from the status the code is sent with. So every code the
//    previous release's ERROR_STATUS held must still be there, with the same
//    status. A new code is fine; a removed, renamed or re-statused one is not.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const SPEC = 'docs/openapi.json';
export const ERRORS = 'packages/app/src/lib/server/core/errors.ts';
const TAG_PREFIX = 'app-v';

/**
 * The latest release among tag names, by CalVer rather than by string: `2026.901.0`
 * is older than `2026.1003.0`. Names that are not `app-v<YYYY>.<MDD>.<N>` are ignored.
 *
 * @param {string[]} tags
 * @returns {string | null}
 */
export function latestRelease(tags) {
  /** @type {[number[], string] | null} */
  let best = null;
  for (const tag of tags) {
    const match = new RegExp(`^${TAG_PREFIX}(\\d{4})\\.(\\d{3,4})\\.(\\d+)$`).exec(tag.trim());
    if (match === null) continue;
    const key = match.slice(1).map(Number);
    if (best === null || compare(key, best[0]) > 0) best = [key, tag.trim()];
  }
  return best === null ? null : best[1];
}

/** @param {number[]} a @param {number[]} b */
function compare(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return 0;
}

/**
 * The `ERROR_STATUS` map from the source of errors.ts: each `CODE: status,`
 * entry of the object literal, comments skipped.
 *
 * @param {string} source
 * @returns {Map<string, number>}
 */
export function parseErrorStatus(source) {
  const start = source.indexOf('export const ERROR_STATUS = {');
  if (start === -1) throw new Error('no `export const ERROR_STATUS = {` in errors.ts');
  const end = source.indexOf('\n}', start);
  if (end === -1) throw new Error('ERROR_STATUS is not closed');
  const body = source.slice(start, end);
  /** @type {Map<string, number>} */
  const codes = new Map();
  for (const match of body.matchAll(/^\s*([A-Z][A-Z0-9_]*):\s*(\d{3}),?\s*$/gm)) {
    codes.set(/** @type {string} */ (match[1]), Number(match[2]));
  }
  if (codes.size === 0) throw new Error('ERROR_STATUS holds no `CODE: status` entries');
  return codes;
}

/**
 * Every way `current` breaks a client of `previous`.
 *
 * @param {Map<string, number>} previous
 * @param {Map<string, number>} current
 * @returns {string[]}
 */
export function errorCodeBreaks(previous, current) {
  /** @type {string[]} */
  const breaks = [];
  for (const [code, status] of previous) {
    const now = current.get(code);
    if (now === undefined) {
      breaks.push(`error code ${code} (${status}) was removed`);
    } else if (now !== status) {
      breaks.push(`error code ${code} is sent with ${now}, was ${status}`);
    }
  }
  return breaks;
}

/** @param {string[]} args */
function git(args) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (result.error) throw result.error;
  return result;
}

/** The latest app release tag, fetched first if this clone has none. */
function previousTag() {
  const list = () => git(['tag', '--list', `${TAG_PREFIX}*`]).stdout.split('\n');
  let tag = latestRelease(list());
  if (tag === null) {
    // A CI checkout is shallow and carries no tags. One commit per tag is all
    // `git show <tag>:<path>` needs.
    const fetched = git([
      'fetch',
      '--no-tags',
      '--depth=1',
      'origin',
      `+refs/tags/${TAG_PREFIX}*:refs/tags/${TAG_PREFIX}*`,
    ]);
    if (fetched.status !== 0)
      throw new Error(`fetching the release tags failed:\n${fetched.stderr}`);
    tag = latestRelease(list());
  }
  if (tag === null) throw new Error(`no ${TAG_PREFIX}* tag to compare against`);
  return tag;
}

/** @param {string} tag @param {string} path */
function showAt(tag, path) {
  const shown = git(['show', `${tag}:${path}`]);
  if (shown.status !== 0) throw new Error(`git show ${tag}:${path} failed:\n${shown.stderr}`);
  return shown.stdout;
}

export function main() {
  const tag = previousTag();
  process.stdout.write(`api-compat: comparing against ${tag}\n`);

  const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'api-compat-'));
  let failed = false;
  try {
    const previousSpec = join(scratch, 'openapi.json');
    writeFileSync(previousSpec, showAt(tag, SPEC));
    const diff = spawnSync(
      'oasdiff',
      ['breaking', previousSpec, join(ROOT, SPEC), '--fail-on', 'WARN'],
      { cwd: ROOT, stdio: 'inherit' },
    );
    if (diff.error) throw diff.error;
    if (diff.status !== 0) failed = true;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const breaks = errorCodeBreaks(
    parseErrorStatus(showAt(tag, ERRORS)),
    parseErrorStatus(readFileSync(join(ROOT, ERRORS), 'utf8')),
  );
  for (const line of breaks) process.stdout.write(`error\t${line}\n`);
  if (breaks.length > 0) failed = true;

  if (failed) {
    process.stderr.write(
      `api-compat: this API breaks a client of ${tag}. Keep the old shape alongside the new ` +
        'one until no supported client needs it.\n',
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`api-compat: no breaking change against ${tag}\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`api-compat: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
