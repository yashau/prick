import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { describe, it } from 'node:test';

import { URLS, parseUrls, urlCaseName, urlRefusal, withScratch } from './disk-fixtures.mjs';

describe('parseUrls', () => {
  it('keeps one form per line and skips comments and blank lines', () => {
    assert.deepEqual(parseUrls('# a comment\n\nhttps://a.example\n  # indented\nhttp://b:\n'), [
      'https://a.example',
      'http://b:',
    ]);
  });

  it('reads the escapes for what a line cannot hold, and nothing else', () => {
    assert.deepEqual(parseUrls('https://a\\tb\nhttps://a/ \\n/\nhttps://a\\\\b\nhttps://a\\x'), [
      'https://a\tb',
      'https://a/ \n/',
      'https://a\\b',
      'https://a\\x',
    ]);
  });

  it('reads the committed list without a duplicate', () => {
    const forms = parseUrls(readFileSync(URLS, 'utf8'));
    assert.ok(forms.length >= 20, `only ${forms.length} forms`);
    assert.equal(new Set(forms.map(urlCaseName)).size, forms.length);
  });
});

describe('urlCaseName', () => {
  it('depends on the form alone, so reordering the list renames nothing', () => {
    assert.equal(urlCaseName('https://a.example'), urlCaseName('https://a.example'));
    assert.notEqual(urlCaseName('https://a.example'), urlCaseName('https://a.example/'));
    assert.match(urlCaseName('https://a.example'), /^url-[0-9a-f]{12}$/);
  });
});

describe('urlRefusal', () => {
  const refused =
    'error: `https://a.example/ \n/` is not a server URL; expected something like https://prick.example.com\n\n';

  it('keeps the whole message of a usage error that refuses the URL', () => {
    assert.equal(urlRefusal({ code: 2, stderr: refused }), refused.trim());
  });

  it('is null for any other outcome, so a broken recording stays one', () => {
    assert.equal(urlRefusal({ code: 0, stderr: '' }), null);
    assert.equal(urlRefusal({ code: 1, stderr: refused }), null);
    assert.equal(urlRefusal({ code: 2, stderr: 'error: unexpected argument --x\n' }), null);
    assert.equal(urlRefusal({ code: null, stderr: refused }), null);
  });
});

describe('withScratch', () => {
  it('works in a new owner-only directory under the temporary directory', async () => {
    const seen = [];
    for (let i = 0; i < 2; i += 1) {
      await withScratch(async (dir) => {
        assert.equal(dirname(dir), tmpdir());
        assert.match(dir, /prick-fixtures-[^/\\]{6}$/);
        if (process.platform !== 'win32') assert.equal(statSync(dir).mode & 0o777, 0o700);
        seen.push(dir);
      });
    }
    assert.notEqual(seen[0], seen[1], 'two runs shared a directory');
  });

  it('removes the directory afterwards, also when the work fails', async () => {
    let kept = '';
    await assert.rejects(
      withScratch(async (dir) => {
        kept = dir;
        throw new Error('the work failed');
      }),
      /the work failed/,
    );
    assert.equal(existsSync(kept), false);
  });
});
