#!/usr/bin/env node
// Run the libFuzzer targets in fuzz/, one after another, for a fixed time each.
//
//   node scripts/fuzz.mjs                        every target, 60 seconds each
//   node scripts/fuzz.mjs --seconds 600 render   one target, ten minutes
//   PRICK_FUZZ_SECONDS=360 node scripts/fuzz.mjs every target, six minutes each
//
// `--seconds` wins over PRICK_FUZZ_SECONDS, and an empty variable counts as
// unset. The variable is how CI's nightly run lengthens `mise run fuzz` without
// a second task.
//
// `mise run fuzz`, `mise run fuzz:one` and `mise run fuzz:minimize` are the
// entry points; each puts the pinned nightly on PATH, which cargo-fuzz needs for
// its sanitizer flags.
//
// Each target reads two corpus directories. `fuzz/corpus/<target>` is
// libFuzzer's working corpus: it writes every new interesting input there, so it
// grows by thousands of files and is git-ignored. `fuzz/seeds/<target>` is
// committed and read-only to the fuzzer: hand-written starting points, and every
// input that once found a bug, so each run starts by replaying them.
//
// Targets run one at a time rather than in parallel. libFuzzer already keeps a
// core busy, a CI runner has few, and a crash is easier to read when it is the
// only thing printing. Every target runs even after one fails, so one run
// reports every broken property rather than the first.
//
// A crash leaves the input that caused it in `fuzz/artifacts/<target>/`, and
// libFuzzer prints the path. Reproduce with
//   cargo fuzz run <target> fuzz/artifacts/<target>/<file>
// under the same nightly.
//
//   node scripts/fuzz.mjs --minimize             every target's working corpus
//   node scripts/fuzz.mjs --minimize render      one target's
//
// `--minimize` fuzzes nothing. It shrinks each working corpus to the smallest
// set of its inputs that still covers everything the whole set covers: a
// libFuzzer merge (`-merge=1`) into a fresh directory, which then replaces the
// old one. A working corpus only ever gains files while it is fuzzed, so CI's
// nightly run, which caches the corpus and restores it the next night, does
// this before it saves; the cache entry then grows with coverage, not with
// time. The merge reads the working corpus alone, so the seeds stay committed
// and untouched. A merge that fails leaves the corpus as it was and fails the
// run.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

/** Seconds each target runs for under `mise run fuzz`. */
export const DEFAULT_SECONDS = 60;

/**
 * Seconds one input may take before libFuzzer reports it as a hang. Every
 * target is a pure function of a few kilobytes; ten seconds is a hang, not a
 * slow input, and without this a hang would sit until the time budget ran out
 * and pass.
 */
export const UNIT_TIMEOUT_SECONDS = 10;

/**
 * The fuzz targets, read from `fuzz/fuzz_targets/*.rs`, sorted.
 *
 * @param {string} root repository root
 * @returns {string[]}
 */
export function listTargets(root) {
  return readdirSync(join(root, 'fuzz', 'fuzz_targets'))
    .filter((name) => name.endsWith('.rs'))
    .map((name) => name.slice(0, -'.rs'.length))
    .sort();
}

/**
 * The cargo arguments that run one target.
 *
 * @param {string} target
 * @param {number} seconds
 * @returns {string[]}
 */
export function fuzzArgs(target, seconds) {
  return [
    'fuzz',
    'run',
    target,
    join('fuzz', 'corpus', target),
    join('fuzz', 'seeds', target),
    '--',
    `-max_total_time=${String(seconds)}`,
    `-timeout=${String(UNIT_TIMEOUT_SECONDS)}`,
  ];
}

/**
 * The directory a target's working corpus is merged into. It sits beside the
 * working corpus, inside the git-ignored `fuzz/corpus/`, so the rename that
 * replaces the corpus stays on one filesystem.
 *
 * @param {string} target
 * @returns {string} relative to the repository root
 */
export function mergeDir(target) {
  return join('fuzz', 'corpus', `${target}.min`);
}

/**
 * The cargo arguments that minimise one target's working corpus: a libFuzzer
 * merge of the working corpus into `mergeDir(target)`, which libFuzzer reads
 * as the output because it comes first. The unit timeout applies, so an input
 * that hangs is left out rather than stalling the merge.
 *
 * @param {string} target
 * @returns {string[]}
 */
export function mergeArgs(target) {
  return [
    'fuzz',
    'run',
    target,
    mergeDir(target),
    join('fuzz', 'corpus', target),
    '--',
    '-merge=1',
    `-timeout=${String(UNIT_TIMEOUT_SECONDS)}`,
  ];
}

/**
 * How many files a corpus directory holds, and their total size.
 *
 * @param {string} dir
 * @returns {{ files: number, bytes: number }}
 */
function measureDir(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    files += 1;
    bytes += statSync(join(dir, entry.name)).size;
  }
  return { files, bytes };
}

/**
 * @param {{ files: number, bytes: number }} size
 * @returns {string}
 */
function describeSize({ files, bytes }) {
  return `${String(files)} files, ${String(bytes)} bytes`;
}

/**
 * Minimise each named target's working corpus, one at a time. Every target is
 * tried even after one fails, as with fuzzing.
 *
 * @param {readonly string[]} targets
 * @param {object} io the same seams `main` takes, all supplied
 * @returns {number} the process exit code
 */
function minimize(targets, io) {
  const { root, run, makeDir, exists, removeDir, rename, measure, log, logErr } = io;
  const failed = [];
  for (const target of targets) {
    const corpus = join(root, 'fuzz', 'corpus', target);
    if (!exists(corpus)) {
      log(`fuzz: ${target} has no working corpus to minimise`);
      continue;
    }
    const fresh = join(root, mergeDir(target));
    // A merge interrupted earlier can leave this behind, and libFuzzer would
    // count what is in it as already covered.
    removeDir(fresh);
    makeDir(fresh);
    const before = measure(corpus);
    log(`fuzz: minimising ${target} (${describeSize(before)})`);
    if (run('cargo', mergeArgs(target)) !== 0) {
      removeDir(fresh);
      failed.push(target);
      continue;
    }
    removeDir(corpus);
    rename(fresh, corpus);
    log(`fuzz: ${target} corpus ${describeSize(before)} -> ${describeSize(measure(corpus))}`);
  }

  if (failed.length > 0) {
    logErr(
      `fuzz: minimising ${String(failed.length)} of ${String(targets.length)} failed, ` +
        `each left as it was: ${failed.join(', ')}`,
    );
    return 1;
  }
  return 0;
}

/**
 * @param {readonly string[]} argv
 * @param {object} [io]
 * @returns {number} the process exit code
 */
export function main(argv, io = {}) {
  const {
    root = fileURLToPath(new URL('..', import.meta.url)),
    env = process.env,
    run = (program, args) =>
      spawnSync(program, args, { cwd: root, stdio: 'inherit', shell: false }).status ?? 1,
    makeDir = (dir) => mkdirSync(dir, { recursive: true }),
    exists = (dir) => existsSync(dir),
    removeDir = (dir) => rmSync(dir, { recursive: true, force: true }),
    rename = (from, to) => renameSync(from, to),
    measure = measureDir,
    log = (line) => process.stdout.write(`${line}\n`),
    logErr = (line) => process.stderr.write(`${line}\n`),
  } = io;

  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { seconds: { type: 'string' }, minimize: { type: 'boolean' } },
      allowPositionals: true,
    });
  } catch (error) {
    logErr(String(error instanceof Error ? error.message : error));
    return 2;
  }

  const known = listTargets(root);
  const wanted = parsed.positionals.length > 0 ? parsed.positionals : known;
  const unknown = wanted.filter((target) => !known.includes(target));
  if (unknown.length > 0) {
    logErr(`no fuzz target named ${unknown.join(', ')}; the targets are ${known.join(', ')}`);
    return 2;
  }

  if (parsed.values.minimize === true) {
    if (parsed.values.seconds !== undefined) {
      logErr('--minimize fuzzes nothing, so it takes no --seconds');
      return 2;
    }
    return minimize(wanted, {
      root,
      run,
      makeDir,
      exists,
      removeDir,
      rename,
      measure,
      log,
      logErr,
    });
  }

  const fromEnv = env.PRICK_FUZZ_SECONDS === '' ? undefined : env.PRICK_FUZZ_SECONDS;
  const [source, raw] =
    parsed.values.seconds === undefined
      ? ['PRICK_FUZZ_SECONDS', fromEnv]
      : ['--seconds', parsed.values.seconds];
  const seconds = Number(raw ?? DEFAULT_SECONDS);
  if (!Number.isInteger(seconds) || seconds <= 0) {
    logErr(`${source} must be a positive integer, got ${String(raw)}`);
    return 2;
  }

  const failed = [];
  for (const target of wanted) {
    log(`fuzz: ${target} for ${String(seconds)}s`);
    makeDir(join(root, 'fuzz', 'corpus', target));
    if (run('cargo', fuzzArgs(target, seconds)) !== 0) failed.push(target);
  }

  if (failed.length > 0) {
    logErr(
      `fuzz: ${String(failed.length)} of ${String(wanted.length)} failed: ${failed.join(', ')}`,
    );
    logErr('fuzz: each crashing input is in fuzz/artifacts/<target>/; see the log above');
    return 1;
  }
  log(`fuzz: ${String(wanted.length)} target(s) ran ${String(seconds)}s each without a failure`);
  return 0;
}

if (process.argv[1]?.endsWith('fuzz.mjs')) {
  process.exit(main(process.argv.slice(2)));
}
