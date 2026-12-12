// scripts/docs-strict-logger.test.mjs — node:test + node:assert only.
//
// packages/docs/strict-logger.mjs makes a docs build exit 1 once anything at
// warning level or above has been written. Each case runs in a child Node
// process, because the logger decides the process's exit code.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { describe } from 'node:test';

const LOGGER = pathToFileURL(
  path.join(import.meta.dirname, '..', 'packages', 'docs', 'strict-logger.mjs'),
).href;

/** Run `body` in a fresh Node process after creating the log destination. */
function run(body) {
  const script = [
    `const { default: destination } = await import(${JSON.stringify(LOGGER)});`,
    `const log = destination({ level: 'info' });`,
    body,
  ].join('\n');
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
  });
  // Astro writes a warning to stdout and the logger's summary to stderr.
  return { status: result.status, output: result.stdout + result.stderr };
}

const event = (level, message) =>
  `log.write({ level: '${level}', label: 'test', message: '${message}', newLine: true });`;

describe('the docs build log', () => {
  test('a run that warns about nothing exits 0', () => {
    const { status } = run(`${event('info', 'built')}\nconsole.log('done');`);
    assert.equal(status, 0);
  });

  test('a warning through Astro’s logger fails the run', () => {
    const { status, output } = run(event('warn', 'a missing collection'));
    assert.equal(status, 1);
    assert.match(output, /a missing collection/);
    assert.match(output, /1 warning\(s\) above/);
  });

  // Nimbus reports a sidebar entry naming a missing directory, or a link it
  // cannot resolve, with console.warn rather than through Astro's logger.
  test('a console.warn fails the run, and is still printed', () => {
    const { status, output } = run(`console.warn('[nimbus] sidebar: no directory "gone"');`);
    assert.equal(status, 1);
    assert.match(output, /\[nimbus\] sidebar: no directory "gone"/);
    assert.match(output, /1 warning\(s\) above/);
  });

  test('a console.error fails the run', () => {
    const { status } = run(`console.error('something broke');`);
    assert.equal(status, 1);
  });

  test('an explicit process.exit(0) still exits 1 after a warning', () => {
    const { status } = run(`console.warn('late');\nprocess.exit(0);`);
    assert.equal(status, 1);
  });
});
