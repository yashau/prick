#!/usr/bin/env node
/**
 * The built site's inline scripts against the CSP in its `_headers`.
 *
 *   node csp-check.mjs [dist]
 *
 * `public/_headers` allows inline scripts by their SHA-256 hashes rather than
 * with `'unsafe-inline'`. A hash is a fact about one exact script, and the
 * scripts come from the layouts and from Nimbus: an upgrade that changes one
 * changes its hash, and the browser then blocks it -- the dark/light choice
 * and the sidebar position stop being restored -- with nothing in the build
 * saying so. This runs after every build (the package's `build` script) and
 * fails when:
 *
 *   - an inline script's hash is not in `script-src` (it would be blocked);
 *   - a hash in `script-src` matches no inline script (it allows something
 *     the site does not ship);
 *   - `script-src` holds `'unsafe-inline'` (every inline script allowed).
 *
 * Inline JSON (`type="application/ld+json"` and other non-script types) is data
 * the browser never runs, so the policy does not apply to it.
 *
 * Plain `.mjs`, so that it runs straight after the build and `scripts/` tests
 * can import it.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse } from "parse5";

/**
 * `type` values of a <script> the browser runs, and so the values `script-src`
 * governs: the classic-script JavaScript MIME types (HTML, "JavaScript MIME
 * type essence match"), `module`, and the inline `importmap` and
 * `speculationrules`, which CSP checks like scripts. Anything else, such as
 * `application/ld+json`, is data the browser never runs.
 */
const EXECUTABLE_TYPES = new Set([
  "",
  "module",
  "importmap",
  "speculationrules",
  "application/ecmascript",
  "application/javascript",
  "application/x-ecmascript",
  "application/x-javascript",
  "text/ecmascript",
  "text/javascript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/jscript",
  "text/livescript",
  "text/x-ecmascript",
  "text/x-javascript",
]);

/** The `'sha256-...'` source for a script body, as CSP spells it. */
export function scriptHash(body) {
  return `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`;
}

/** An attribute's value on a parse5 element, or `undefined`. */
function attribute(element, name) {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

/** Every element of a parse5 tree, template contents included, in order. */
function* elements(node) {
  for (const child of node.childNodes ?? []) {
    if (child.tagName) yield child;
    yield* elements(child);
    if (child.content) yield* elements(child.content);
  }
}

/**
 * Hash sources of every inline script the browser would run in an HTML
 * document.
 *
 * The document is parsed with parse5, an HTML5 parser, so a script is found
 * exactly where a browser finds one -- whatever the case of its tags, the
 * whitespace inside them, or the attributes on them -- and a `<script>` inside
 * a comment is a comment. The hash is over the element's text exactly as it
 * stands in the file, which is what the browser hashes.
 */
export function inlineScriptHashes(html) {
  const hashes = [];
  for (const element of elements(parse(html))) {
    if (element.tagName !== "script" || attribute(element, "src") !== undefined) continue;
    const type = (attribute(element, "type") ?? "").trim().toLowerCase();
    if (!EXECUTABLE_TYPES.has(type)) continue;
    const body = element.childNodes.map((child) => child.value ?? "").join("");
    hashes.push(scriptHash(body));
  }
  return hashes;
}

/** The `script-src` sources of the CSP in a `_headers` file, or `null`. */
export function scriptSources(headers) {
  const csp = /^\s*Content-Security-Policy:\s*(.+)$/im.exec(headers)?.[1];
  if (!csp) return null;
  const directive = csp
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("script-src "));
  return directive ? directive.split(/\s+/).slice(1) : [];
}

/**
 * Every way the built pages and the policy disagree, as messages.
 *
 * @param {{ headers: string, pages: { file: string, html: string }[] }} site
 */
export function cspProblems({ headers, pages }) {
  const sources = scriptSources(headers);
  if (sources === null) return ["_headers has no Content-Security-Policy"];
  const problems = [];
  if (sources.includes("'unsafe-inline'")) {
    problems.push("script-src allows 'unsafe-inline'; list the inline scripts' hashes instead");
  }
  const listed = new Set(sources.filter((source) => source.startsWith("'sha256-")));
  /** @type {Map<string, string[]>} hash → the pages that carry it */
  const seen = new Map();
  for (const { file, html } of pages) {
    for (const hash of inlineScriptHashes(html)) {
      seen.set(hash, [...(seen.get(hash) ?? []), file]);
    }
  }
  for (const [hash, files] of seen) {
    if (listed.has(hash)) continue;
    const more = files.length > 1 ? ` and ${String(files.length - 1)} more page(s)` : "";
    problems.push(
      `an inline script in ${files[0]}${more} hashes to ${hash}, which script-src does not list`,
    );
  }
  for (const hash of listed) {
    if (!seen.has(hash)) problems.push(`script-src lists ${hash}, which no built page uses`);
  }
  return problems;
}

/** Every `.html` file under `dir`. */
function htmlFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".html"))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** Check a built site directory; returns the problems found. */
export function checkSite(dist) {
  const headers = readFileSync(path.join(dist, "_headers"), "utf8");
  const pages = htmlFiles(dist).map((file) => ({
    file: path.relative(dist, file),
    html: readFileSync(file, "utf8"),
  }));
  return cspProblems({ headers, pages });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dist = process.argv[2] ?? "dist";
  const problems = checkSite(dist);
  if (problems.length > 0) {
    process.stderr.write(
      `[docs] The CSP in ${dist}/_headers does not match the built site's inline scripts:\n` +
        problems.map((problem) => `  - ${problem}\n`).join("") +
        "Update the sha256 sources of script-src in public/_headers to the hashes above.\n",
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`[docs] CSP: every inline script in ${dist}/ is listed in _headers.\n`);
  }
}
