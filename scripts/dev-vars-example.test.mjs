// The committed `.dev.vars.example` files are copied verbatim by people setting
// up a checkout, so a value in them that the Worker refuses is a broken first
// run. The Worker fails closed on a MASTER_KEY that does not decode to exactly
// 32 bytes; this holds the examples to the same rule.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The uncommented `NAME=value` lines of a dotenv file, quotes removed.
 *
 * @param {string} source
 * @returns {Map<string, string>}
 */
export function parseDotenv(source) {
  const values = new Map();
  for (const line of source.split('\n')) {
    const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (!match) continue;
    values.set(match[1], match[2].replace(/^"(.*)"$/, '$1'));
  }
  return values;
}

describe('.dev.vars.example', () => {
  for (const path of ['.dev.vars.example', 'packages/app/.dev.vars.example']) {
    test(`${path}: a MASTER_KEY it sets decodes to exactly 32 bytes`, () => {
      const key = parseDotenv(readFileSync(join(root, path), 'utf8')).get('MASTER_KEY');
      assert.notEqual(key, undefined, `${path} must name MASTER_KEY`);
      if (key === '') return; // Left for the reader to generate.
      assert.match(key, /^[A-Za-z0-9+/]+={0,2}$/, `${path}: MASTER_KEY is not base64`);
      assert.equal(Buffer.from(key, 'base64').length, 32, `${path}: MASTER_KEY length`);
    });
  }

  test('the parser reads quoted and bare values and skips comments', () => {
    const values = parseDotenv('# MASTER_KEY=no\nA="x y"\nB=z\n  C=\n');
    assert.deepEqual(
      [...values],
      [
        ['A', 'x y'],
        ['B', 'z'],
        ['C', ''],
      ],
    );
  });
});
