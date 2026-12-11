import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { ERRORS, errorCodeBreaks, latestRelease, parseErrorStatus } from './api-compat.mjs';

describe('latestRelease', () => {
  it('orders by CalVer, not by string', () => {
    assert.equal(
      latestRelease([
        'app-v2026.901.0',
        'app-v2026.1003.0',
        'app-v2026.1031.1',
        'app-v2026.1031.0',
      ]),
      'app-v2026.1031.1',
    );
  });

  it('orders a later year first whatever its day', () => {
    assert.equal(latestRelease(['app-v2026.1231.9', 'app-v2027.101.0']), 'app-v2027.101.0');
  });

  it('ignores tags of the other release lines and anything malformed', () => {
    assert.equal(
      latestRelease(['v2027.101.0', 'docs-v2027.101.0', 'app-v2027.101', 'app-v2026.1119.0', '']),
      'app-v2026.1119.0',
    );
    assert.equal(latestRelease(['v2026.1119.0']), null);
  });
});

describe('parseErrorStatus', () => {
  const source = [
    'export const ERROR_STATUS = {',
    '  /** A comment: NOT_A_CODE: 999, */',
    '  VALIDATION_FAILED: 422,',
    '  /**',
    '   * NOT_FOUND: 200 inside a comment is not an entry.',
    '   */',
    '  NOT_FOUND: 404,',
    '  INTERNAL: 500',
    '} as const;',
    '',
    'export const OTHER = {',
    '  LATER: 418,',
    '};',
  ].join('\n');

  it('reads every entry of the map and nothing else', () => {
    assert.deepEqual(
      parseErrorStatus(source),
      new Map([
        ['VALIDATION_FAILED', 422],
        ['NOT_FOUND', 404],
        ['INTERNAL', 500],
      ]),
    );
  });

  it('reads the real errors.ts', () => {
    const codes = parseErrorStatus(readFileSync(join(import.meta.dirname, '..', ERRORS), 'utf8'));
    assert.equal(codes.get('NOT_FOUND'), 404);
    assert.equal(codes.get('UNAUTHENTICATED'), 401);
    assert.ok(codes.size >= 20, `only ${codes.size} codes read`);
  });

  it('refuses a file without the map, rather than comparing nothing', () => {
    assert.throws(() => parseErrorStatus('export const OTHER = {};'), /ERROR_STATUS/);
    assert.throws(() => parseErrorStatus('export const ERROR_STATUS = {\n};'), /no `CODE: status`/);
  });
});

describe('errorCodeBreaks', () => {
  const previous = new Map([
    ['NOT_FOUND', 404],
    ['CONFLICT', 409],
  ]);

  it('passes the same codes, and new ones', () => {
    assert.deepEqual(errorCodeBreaks(previous, new Map([...previous, ['TEAPOT', 418]])), []);
  });

  it('names a removed code and a changed status', () => {
    assert.deepEqual(errorCodeBreaks(previous, new Map([['NOT_FOUND', 400]])), [
      'error code NOT_FOUND is sent with 400, was 404',
      'error code CONFLICT (409) was removed',
    ]);
  });
});
