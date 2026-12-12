// scripts/docs-tables.test.mjs — node:test + node:assert only.

import assert from 'node:assert/strict';
import path from 'node:path';
import test, { describe } from 'node:test';

import { cellCount, docsTableErrors, markdownFiles, tableShapeErrors } from './docs-tables.mjs';

const DOCS = path.join(import.meta.dirname, '..', 'docs');

describe('cellCount', () => {
  test('counts the cells between the outer pipes', () => {
    assert.equal(cellCount('| a | b |'), 2);
    assert.equal(cellCount('a | b'), 2);
  });

  test('an escaped pipe is part of its cell', () => {
    assert.equal(cellCount('| `Q` | `{ reason: "a" \\| "b" }` |'), 2);
  });

  test('an unescaped pipe inside inline code still ends a cell', () => {
    assert.equal(cellCount('| `BatchBody` | `{ mode?: "merge" | "replace" }` |'), 3);
  });
});

describe('tableShapeErrors', () => {
  test('rows as wide as the header are a table', () => {
    assert.deepEqual(tableShapeErrors('| A | B |\n| --- | --- |\n| 1 | `a \\| b` |\n'), []);
  });

  // The row that cut `BatchBody` short on the published page.
  test('a body row with an unescaped pipe in code is reported with its line', () => {
    const text = 'intro\n\n| A | B |\n| --- | --- |\n| `x` | `"a" | "b"` |\n';
    assert.deepEqual(tableShapeErrors(text), [{ line: 5, header: 2, cells: 3 }]);
  });

  // What oxfmt makes of that row in a .mdx page: the table stops being one.
  test('a delimiter row padded past the header is reported', () => {
    const text = '| A | B |\n| --- | --- | --- |\n';
    assert.deepEqual(tableShapeErrors(text), [{ line: 2, header: 2, cells: 3 }]);
  });

  test('a table inside fenced code is an example, not a table', () => {
    assert.deepEqual(tableShapeErrors('```md\n| A |\n| --- | --- |\n```\n'), []);
  });

  test('a thematic break under a paragraph is not a delimiter row', () => {
    assert.deepEqual(tableShapeErrors('a paragraph\n---\n'), []);
  });
});

describe('docs/', () => {
  test('holds the pages this check reads', () => {
    assert.ok(markdownFiles(DOCS).length > 40, 'docs/ should hold the documentation pages');
  });

  test('every table row is as wide as its header', () => {
    assert.deepEqual(docsTableErrors(DOCS), []);
  });
});
