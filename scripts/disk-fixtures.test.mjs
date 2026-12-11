import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { URLS, parseUrls, urlCaseName } from './disk-fixtures.mjs';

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
