// scripts/fuzz.test.mjs — node:test + node:assert only.
//
// cargo is a fake: these tests never build or run a fuzz target.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
  DEFAULT_SECONDS,
  UNIT_TIMEOUT_SECONDS,
  fuzzArgs,
  listTargets,
  main,
  mergeArgs,
  mergeDir,
} from './fuzz.mjs';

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

/**
 * Runs `main` in --minimize mode over a fake filesystem. `corpora` maps each
 * target that has a working corpus to its file count; a successful fake merge
 * leaves `merged` files in the fresh directory.
 *
 * @param {string[]} argv
 * @param {{ corpora?: Record<string, number>, failing?: string[], merged?: number }} [fake]
 */
function runMinimize(argv, { corpora = {}, failing = [], merged = 2 } = {}) {
  /** @type {Map<string, number>} directory -> file count */
  const dirs = new Map(
    Object.entries(corpora).map(([target, files]) => [join(root, 'fuzz', 'corpus', target), files]),
  );
  /** @type {string[][]} */
  const calls = [];
  /** @type {string[]} */
  const events = [];
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  const code = main(argv, {
    root,
    env: {},
    run: (program, args) => {
      calls.push([program, ...args]);
      if (failing.includes(args[2])) return 1;
      dirs.set(join(root, args[3]), merged);
      return 0;
    },
    makeDir: (dir) => {
      events.push(`make ${dir}`);
      dirs.set(dir, 0);
    },
    exists: (dir) => dirs.has(dir),
    removeDir: (dir) => {
      events.push(`remove ${dir}`);
      dirs.delete(dir);
    },
    rename: (from, to) => {
      events.push(`rename ${from} -> ${to}`);
      dirs.set(to, dirs.get(from) ?? 0);
      dirs.delete(from);
    },
    measure: (dir) => ({ files: dirs.get(dir) ?? 0, bytes: (dirs.get(dir) ?? 0) * 10 }),
    log: (line) => out.push(line),
    logErr: (line) => err.push(line),
  });
  return { code, calls, events, dirs, out, err };
}

describe('mergeArgs', () => {
  it('merges the working corpus into the fresh directory, which comes first so libFuzzer writes there', () => {
    assert.deepEqual(mergeArgs('render'), [
      'fuzz',
      'run',
      'render',
      mergeDir('render'),
      join('fuzz', 'corpus', 'render'),
      '--',
      '-merge=1',
      `-timeout=${String(UNIT_TIMEOUT_SECONDS)}`,
    ]);
  });

  it('keeps the fresh directory inside the git-ignored fuzz/corpus/, apart from every corpus', () => {
    assert.equal(mergeDir('render'), join('fuzz', 'corpus', 'render.min'));
    assert.notEqual(mergeDir('render'), join('fuzz', 'corpus', 'render'));
  });
});

describe('main --minimize', () => {
  it('replaces each working corpus with its merge and reports both sizes', () => {
    const { code, calls, dirs, out } = runMinimize(['--minimize'], {
      corpora: { calver: 40, dotenv: 7, render: 900 },
      merged: 3,
    });
    assert.equal(code, 0);
    assert.deepEqual(calls, [
      ['cargo', ...mergeArgs('calver')],
      ['cargo', ...mergeArgs('dotenv')],
      ['cargo', ...mergeArgs('render')],
    ]);
    for (const target of ['calver', 'dotenv', 'render']) {
      assert.equal(dirs.get(join(root, 'fuzz', 'corpus', target)), 3, target);
      assert.equal(dirs.has(join(root, mergeDir(target))), false, target);
    }
    assert.ok(
      out.includes('fuzz: render corpus 900 files, 9000 bytes -> 3 files, 30 bytes'),
      out.join('\n'),
    );
  });

  it('merges into an empty directory, clearing one an interrupted merge left behind', () => {
    const { events } = runMinimize(['--minimize', 'dotenv'], { corpora: { dotenv: 7 } });
    const fresh = join(root, mergeDir('dotenv'));
    assert.deepEqual(events.slice(0, 2), [`remove ${fresh}`, `make ${fresh}`]);
  });

  it('keeps a corpus whose merge failed, minimises the rest, and fails naming it', () => {
    const { code, calls, dirs, err } = runMinimize(['--minimize'], {
      corpora: { calver: 40, dotenv: 7, render: 900 },
      failing: ['dotenv'],
    });
    assert.equal(code, 1);
    assert.equal(calls.length, 3, 'a failed merge must not stop the remaining targets');
    assert.equal(dirs.get(join(root, 'fuzz', 'corpus', 'dotenv')), 7, 'the corpus was lost');
    assert.equal(dirs.has(join(root, mergeDir('dotenv'))), false, 'the partial merge was left');
    assert.equal(dirs.get(join(root, 'fuzz', 'corpus', 'render')), 2);
    assert.ok(
      err.some((line) => line.includes('1 of 3 failed') && line.includes('dotenv')),
      err.join('\n'),
    );
  });

  it('skips a target with no working corpus without running cargo', () => {
    const { code, calls, out } = runMinimize(['--minimize'], { corpora: { render: 5 } });
    assert.equal(code, 0);
    assert.deepEqual(
      calls.map((call) => call[3]),
      ['render'],
    );
    assert.ok(out.some((line) => line.includes('calver has no working corpus')));
  });

  it('refuses --seconds, and an unknown target, before touching anything', () => {
    for (const argv of [
      ['--minimize', '--seconds', '60'],
      ['--minimize', 'nope'],
    ]) {
      const { code, calls, events } = runMinimize(argv, { corpora: { render: 5 } });
      assert.equal(code, 2, argv.join(' '));
      assert.equal(calls.length, 0, argv.join(' '));
      assert.deepEqual(events, [], argv.join(' '));
    }
  });
});
