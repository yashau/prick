// scripts/docs-tables.mjs — the shape of every Markdown table under docs/.
//
// In a GFM table every unescaped `|` ends a cell, inside inline code too. So a
// row such as
//
//     | `BatchBody` | `{ mode?: "merge" | "replace", ... }` |
//
// has three cells, not two. The renderer keeps as many cells as the header has
// and drops the rest, so the page showed `{ mode?: "merge` and nothing after it,
// and no build step warned: it is valid Markdown either way. Written `\|`, the
// pipe stays inside its cell.
//
// The same row breaks the table outright once the page is `.mdx`: oxfmt pads the
// delimiter row out to the widest row it finds, the delimiter then has more
// cells than the header, and the whole block renders as a paragraph of pipes.
//
// This check reads every table in docs/ and fails on any row, delimiter
// included, with a different number of cells than its header.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const FENCE = /^\s*(`{3,}|~{3,})/;
const DELIMITER = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/** Cells in a table row: split on pipes that are not escaped, outer pipes dropped. */
export function cellCount(row) {
  const cells = row.trim().split(/(?<!\\)\|/);
  if (cells[0].trim() === '') cells.shift();
  if (cells.length > 0 && cells.at(-1).trim() === '') cells.pop();
  return cells.length;
}

/**
 * Every row in `text` whose cell count differs from its table's header row, as
 * `{ line, header, cells }` with 1-based line numbers. Fenced code is skipped: a
 * table shown as an example is text, not a table.
 */
export function tableShapeErrors(text) {
  const errors = [];
  const lines = text.split('\n');
  let fence = null;
  for (let i = 1; i < lines.length; i += 1) {
    const open = FENCE.exec(lines[i - 1]);
    if (open) {
      if (fence === null) fence = open[1];
      else if (open[1].startsWith(fence)) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const header = lines[i - 1];
    if (!DELIMITER.test(lines[i]) || !header.includes('|')) continue;
    const want = cellCount(header);
    for (let row = i; row < lines.length && lines[row].trim().startsWith('|'); row += 1) {
      const cells = cellCount(lines[row]);
      if (cells !== want) errors.push({ line: row + 1, header: want, cells });
    }
  }
  return errors;
}

/** Every `.md` and `.mdx` file under `dir`, as paths relative to it, sorted. */
export function markdownFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.mdx?$/.test(entry.name))
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

/** Every malformed table row under `dir`, as `file:line` messages. */
export function docsTableErrors(dir) {
  return markdownFiles(dir).flatMap((file) =>
    tableShapeErrors(readFileSync(path.join(dir, file), 'utf8')).map(
      ({ line, header, cells }) =>
        `${file}:${String(line)}: ${String(cells)} cells in a table whose header has ${String(header)}`,
    ),
  );
}
