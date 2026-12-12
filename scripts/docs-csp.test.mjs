// scripts/docs-csp.test.mjs — node:test + node:assert only.
//
// packages/docs/csp-check.mjs compares the built site's inline scripts with
// the script-src hashes in its _headers.

import assert from 'node:assert/strict';
import path from 'node:path';
import test, { describe } from 'node:test';

import {
  cspProblems,
  inlineScriptHashes,
  scriptHash,
  scriptSources,
} from '../packages/docs/csp-check.mjs';

const THEME = '(() => { document.documentElement.dataset.mode = "dark"; })();';
const SIDEBAR = 'scrollSidebar();';
const headers = (scriptSrc) =>
  `/*\n  Content-Security-Policy: default-src 'none'; script-src ${scriptSrc}; style-src 'self'\n`;
const page = (file, ...bodies) => ({
  file,
  html: `<html><head>${bodies.map((body) => `<script>${body}</script>`).join('')}</head></html>`,
});

describe('scriptHash', () => {
  // The value a browser compares, for a known input: sha256 of "alert(1)".
  test('is the base64 SHA-256 of the exact body, quoted as CSP spells it', () => {
    assert.equal(scriptHash('alert(1)'), "'sha256-bhHHL3z2vDgxUt0W3dWQOrprscmda2Y5pLsLg4GF+pI='");
  });
});

describe('inlineScriptHashes', () => {
  test('hashes inline JavaScript, module scripts included', () => {
    const html = `<script>${THEME}</script><script type="module">${SIDEBAR}</script>`;
    assert.deepEqual(inlineScriptHashes(html), [scriptHash(THEME), scriptHash(SIDEBAR)]);
  });

  test('skips external scripts and inline JSON', () => {
    const html =
      '<script type="module" src="/_astro/page.js"></script>' +
      '<script type="application/ld+json">{"@type":"WebPage"}</script>';
    assert.deepEqual(inlineScriptHashes(html), []);
  });

  test('keeps attributes out of the hash', () => {
    assert.deepEqual(inlineScriptHashes(`<script aria-hidden="true">${SIDEBAR}</script>`), [
      scriptHash(SIDEBAR),
    ]);
  });
});

// The HTML a browser accepts, not only the HTML a layout happens to emit. A
// script the check misses is a script the policy is never compared with.
describe('inlineScriptHashes reads HTML as a browser does', () => {
  const hashes = (...bodies) => bodies.map((body) => scriptHash(body));

  test('an end tag with a space before >', () => {
    assert.deepEqual(inlineScriptHashes(`<script>${THEME}</script >`), hashes(THEME));
  });

  test('an upper-case end tag', () => {
    assert.deepEqual(inlineScriptHashes(`<SCRIPT>${THEME}</SCRIPT>`), hashes(THEME));
  });

  test('a start tag broken across lines', () => {
    assert.deepEqual(inlineScriptHashes(`<script\n>${THEME}</script>`), hashes(THEME));
  });

  test('an end tag carrying whitespace and junk the parser ignores', () => {
    assert.deepEqual(inlineScriptHashes(`<script>${THEME}</script\t\n bar>`), hashes(THEME));
  });

  test('attributes in any case and quoting', () => {
    const html = `<script Type=MODULE nonce="x">${THEME}</script><script SRC=/a.js></script>`;
    assert.deepEqual(inlineScriptHashes(html), hashes(THEME));
  });

  test('two scripts on one line', () => {
    assert.deepEqual(
      inlineScriptHashes(`<script>${THEME}</script><script>${SIDEBAR}</script>`),
      hashes(THEME, SIDEBAR),
    );
  });

  test('a script inside an HTML comment is not a script', () => {
    assert.deepEqual(
      inlineScriptHashes(`<!-- <script>${SIDEBAR}</script> --><script>${THEME}</script>`),
      hashes(THEME),
    );
  });

  test('a script inside a template is still checked', () => {
    assert.deepEqual(
      inlineScriptHashes(`<template><script>${THEME}</script></template>`),
      hashes(THEME),
    );
  });

  test('the body is hashed exactly as written, entities and all', () => {
    const body = 'if (a &lt; b && c) { x("</div>"); }';
    assert.deepEqual(inlineScriptHashes(`<script>${body}</script>`), hashes(body));
  });

  // Inline import maps and speculation rules are governed by script-src too.
  test('an import map is checked; inline JSON data is not', () => {
    const html =
      '<script type="importmap">{"imports":{}}</script>' +
      '<script type="application/ld+json">{"@type":"WebPage"}</script>';
    assert.deepEqual(inlineScriptHashes(html), hashes('{"imports":{}}'));
  });
});

describe('scriptSources', () => {
  test('reads the script-src directive of the CSP line', () => {
    assert.deepEqual(scriptSources(headers("'self' 'wasm-unsafe-eval'")), [
      "'self'",
      "'wasm-unsafe-eval'",
    ]);
  });
});

describe('cspProblems', () => {
  const listed = `'self' ${scriptHash(THEME)} ${scriptHash(SIDEBAR)}`;

  test('every inline script listed, every hash used: no problems', () => {
    const pages = [page('index.html', THEME, SIDEBAR), page('404.html', THEME)];
    assert.deepEqual(cspProblems({ headers: headers(listed), pages }), []);
  });

  // What a starter or Nimbus upgrade does: the script changes, its hash with it.
  test('a script whose hash is not listed is reported once, with its pages', () => {
    const changed = `${THEME} `;
    const pages = [page('index.html', changed, SIDEBAR), page('a/index.html', changed)];
    assert.deepEqual(cspProblems({ headers: headers(listed), pages }), [
      `an inline script in index.html and 1 more page(s) hashes to ${scriptHash(changed)}, which script-src does not list`,
      `script-src lists ${scriptHash(THEME)}, which no built page uses`,
    ]);
  });

  test("'unsafe-inline' in script-src is refused", () => {
    const pages = [page('index.html', THEME, SIDEBAR)];
    const problems = cspProblems({ headers: headers(`${listed} 'unsafe-inline'`), pages });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /'unsafe-inline'/);
  });

  test('a _headers without a CSP is a problem', () => {
    assert.deepEqual(cspProblems({ headers: '/*\n  X-Frame-Options: DENY\n', pages: [] }), [
      '_headers has no Content-Security-Policy',
    ]);
  });
});

// The shipped policy itself: no 'unsafe-inline' for scripts, two hashes.
test('public/_headers lists script hashes instead of unsafe-inline', async () => {
  const { readFileSync } = await import('node:fs');
  const text = readFileSync(
    path.join(import.meta.dirname, '..', 'packages', 'docs', 'public', '_headers'),
    'utf8',
  );
  const sources = scriptSources(text);
  assert.ok(sources);
  assert.ok(!sources.includes("'unsafe-inline'"));
  assert.equal(sources.filter((source) => source.startsWith("'sha256-")).length, 2);
});
