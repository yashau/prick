// scripts/fuzz.test.mjs — node:test + node:assert only.
//
// cargo is a fake: these tests never build or run a fuzz target.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { DEFAULT_SECONDS, UNIT_TIMEOUT_SECONDS, fuzzArgs, listTargets, main } from './fuzz.mjs';

let root;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'prick-fuzz-'));
  const targets = join(root, 'fuzz', 'fuzz_targets');
  mkdirSync(targets, { recursive: true });
  for (const name of ['render.rs', 'calver.rs', 'dotenv.rs', 'README.md']) {
    writeFileSync(join(targets, name), '', 'utf8');
  }
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

/**
 * Runs main with a fake cargo that fails for the named targets.
 *
 * @param {string[]} argv
 * @param {string[]} [failing]
 */
function runMain(argv, failing = [], env = {}) {
  /** @type {string[][]} */
  const calls = [];
  /** @type {string[]} */
  const made = [];
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = main(argv, {
    root,
    env,
    run: (program, args) => {
      calls.push([program, ...args]);
      return failing.includes(args[2]) ? 1 : 0;
    },
    makeDir: (dir) => made.push(dir),
    log: (line) => out.push(line),
    logErr: (line) => err.push(line),
  });
  return { code, calls, made, out, err };
}

describe('listTargets', () => {
  it('names every .rs file under fuzz/fuzz_targets, sorted, and nothing else', () => {
    assert.deepEqual(listTargets(root), ['calver', 'dotenv', 'render']);
  });
});

describe('fuzzArgs', () => {
  it('passes the working corpus first, so libFuzzer writes there and only reads the seeds', () => {
    assert.deepEqual(fuzzArgs('render', 60), [
      'fuzz',
      'run',
      'render',
      join('fuzz', 'corpus', 'render'),
      join('fuzz', 'seeds', 'render'),
      '--',
      '-max_total_time=60',
      `-timeout=${String(UNIT_TIMEOUT_SECONDS)}`,
    ]);
  });
});

describe('main', () => {
  it('runs every target for the default time and creates each working corpus', () => {
    const { code, calls, made } = runMain([]);
    assert.equal(code, 0);
    assert.deepEqual(
      calls.map((call) => call[3]),
      ['calver', 'dotenv', 'render'],
    );
    assert.ok(calls.every((call) => call[0] === 'cargo'));
    assert.ok(calls.every((call) => call.includes(`-max_total_time=${String(DEFAULT_SECONDS)}`)));
    assert.deepEqual(made, [
      join(root, 'fuzz', 'corpus', 'calver'),
      join(root, 'fuzz', 'corpus', 'dotenv'),
      join(root, 'fuzz', 'corpus', 'render'),
    ]);
  });

  it('keeps going after a failure, then fails naming every target that failed', () => {
    const { code, calls, err } = runMain([], ['calver', 'render']);
    assert.equal(code, 1);
    assert.equal(calls.length, 3, 'a failure must not stop the remaining targets');
    assert.ok(
      err.some((line) => line.includes('2 of 3 failed: calver, render')),
      err.join('\n'),
    );
  });

  it('runs only the named target, for the time given', () => {
    const { code, calls } = runMain(['--seconds', '600', 'dotenv']);
    assert.equal(code, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][3], 'dotenv');
    assert.ok(calls[0].includes('-max_total_time=600'));
  });

  it('refuses an unknown target before running anything, and lists the real ones', () => {
    const { code, calls, err } = runMain(['dotenv', 'nope']);
    assert.equal(code, 2);
    assert.equal(calls.length, 0);
    assert.ok(err.some((line) => line.includes('nope') && line.includes('calver, dotenv, render')));
  });

  it('refuses a time that is not a positive whole number of seconds', () => {
    for (const seconds of ['0', '-5', '1.5', 'soon']) {
      const { code, calls } = runMain(['--seconds', seconds]);
      assert.equal(code, 2, seconds);
      assert.equal(calls.length, 0, seconds);
    }
  });

  it('takes the time from PRICK_FUZZ_SECONDS, so CI can lengthen a run without new arguments', () => {
    const { code, calls, out } = runMain([], [], { PRICK_FUZZ_SECONDS: '360' });
    assert.equal(code, 0);
    assert.equal(calls.length, 3);
    assert.ok(calls.every((call) => call.includes('-max_total_time=360')));
    assert.ok(
      out.some((line) => line.includes('ran 360s each')),
      out.join('\n'),
    );
  });

  it('lets --seconds override PRICK_FUZZ_SECONDS', () => {
    const { code, calls } = runMain(['--seconds', '5'], [], { PRICK_FUZZ_SECONDS: '360' });
    assert.equal(code, 0);
    assert.ok(calls.every((call) => call.includes('-max_total_time=5')));
  });

  it('treats an empty PRICK_FUZZ_SECONDS as unset', () => {
    const { code, calls } = runMain([], [], { PRICK_FUZZ_SECONDS: '' });
    assert.equal(code, 0);
    assert.ok(calls.every((call) => call.includes(`-max_total_time=${String(DEFAULT_SECONDS)}`)));
  });

  it('refuses a PRICK_FUZZ_SECONDS that is not a positive whole number, naming the variable', () => {
    for (const seconds of ['0', '-5', '1.5', 'soon']) {
      const { code, calls, err } = runMain([], [], { PRICK_FUZZ_SECONDS: seconds });
      assert.equal(code, 2, seconds);
      assert.equal(calls.length, 0, seconds);
      assert.ok(
        err.some((line) => line.includes('PRICK_FUZZ_SECONDS')),
        err.join('\n'),
      );
    }
  });
});
