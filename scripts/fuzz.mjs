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
// `mise run fuzz` and `mise run fuzz:one` are the entry points; both put the
// pinned nightly on PATH, which cargo-fuzz needs for its sanitizer flags.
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

import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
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
    log = (line) => process.stdout.write(`${line}\n`),
    logErr = (line) => process.stderr.write(`${line}\n`),
  } = io;

  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: { seconds: { type: 'string' } },
      allowPositionals: true,
    });
  } catch (error) {
    logErr(String(error instanceof Error ? error.message : error));
    return 2;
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

  const known = listTargets(root);
  const wanted = parsed.positionals.length > 0 ? parsed.positionals : known;
  const unknown = wanted.filter((target) => !known.includes(target));
  if (unknown.length > 0) {
    logErr(`no fuzz target named ${unknown.join(', ')}; the targets are ${known.join(', ')}`);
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
