// The file operations `packages/app/vite.config.ts` performs on generated
// output: the owner-only `.dev.vars` copy for `vite dev`, and the Worker entry
// wrapper. See packages/app/plugins/worker-files.mjs for why neither checks a
// path before acting on it.

import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { syncOwnerOnlyCopy, wrapWorkerEntryFiles } from '../packages/app/plugins/worker-files.mjs';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'prick-worker-files-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const posix = process.platform !== 'win32';

describe('syncOwnerOnlyCopy', () => {
  test('copies the source, owner-only', async () => {
    writeFileSync(join(dir, 'src'), 'MASTER_KEY="k"\n');
    const target = join(dir, 'out', 'nested', '.dev.vars');

    assert.equal(await syncOwnerOnlyCopy(join(dir, 'src'), target), 'copied');
    assert.equal(readFileSync(target, 'utf8'), 'MASTER_KEY="k"\n');
    if (posix) assert.equal(statSync(target).mode & 0o777, 0o600);
  });

  test('replaces a symlink at the target instead of writing through it', async () => {
    writeFileSync(join(dir, 'src'), 'secret');
    writeFileSync(join(dir, 'elsewhere'), 'untouched');
    const target = join(dir, '.dev.vars');
    symlinkSync(join(dir, 'elsewhere'), target);

    await syncOwnerOnlyCopy(join(dir, 'src'), target);

    assert.equal(lstatSync(target).isSymbolicLink(), false);
    assert.equal(readFileSync(target, 'utf8'), 'secret');
    assert.equal(readFileSync(join(dir, 'elsewhere'), 'utf8'), 'untouched');
  });

  test('replaces a stale copy and leaves no temporary file behind', async () => {
    writeFileSync(join(dir, 'src'), 'new');
    writeFileSync(join(dir, '.dev.vars'), 'old');

    await syncOwnerOnlyCopy(join(dir, 'src'), join(dir, '.dev.vars'));

    assert.equal(readFileSync(join(dir, '.dev.vars'), 'utf8'), 'new');
    assert.deepEqual(readdirSync(dir).sort(), ['.dev.vars', 'src']);
  });

  test('removes the copy when the source is gone', async () => {
    const target = join(dir, '.dev.vars');
    writeFileSync(target, 'left over');

    assert.equal(await syncOwnerOnlyCopy(join(dir, 'missing'), target), 'removed');
    assert.throws(() => statSync(target), { code: 'ENOENT' });
  });

  test('is a no-op when neither exists', async () => {
    assert.equal(
      await syncOwnerOnlyCopy(join(dir, 'missing'), join(dir, 'also-missing')),
      'removed',
    );
  });
});

describe('wrapWorkerEntryFiles', () => {
  test('wraps the entry and writes the execution-context module beside it', async () => {
    writeFileSync(join(dir, 'index.js'), 'export default {};\n');

    await wrapWorkerEntryFiles(dir, 'export const x = 1;\n');

    assert.equal(readFileSync(join(dir, 'sveltekit-worker.js'), 'utf8'), 'export default {};\n');
    assert.equal(readFileSync(join(dir, 'execution-context.js'), 'utf8'), 'export const x = 1;\n');
    assert.match(readFileSync(join(dir, 'index.js'), 'utf8'), /withExecutionContext\(sveltekit\)/);
  });

  test('names the missing entry when the adapter wrote none', async () => {
    await assert.rejects(wrapWorkerEntryFiles(dir, ''), /the adapter did not write .*index\.js/);
  });

  test('refuses a file already standing where a new module goes', async () => {
    writeFileSync(join(dir, 'index.js'), 'export default {};\n');
    mkdirSync(join(dir, 'x'));
    symlinkSync(join(dir, 'x'), join(dir, 'execution-context.js'));

    await assert.rejects(wrapWorkerEntryFiles(dir, ''), { code: 'EEXIST' });
  });
});
