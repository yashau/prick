#!/usr/bin/env node
// Fail the build if fuzz/Cargo.lock resolves a crate to a version the root
// Cargo.lock does not.
//
// fuzz/ is a cargo workspace of its own, with its own lockfile, and its targets
// call into prick-core, prick-api and prick-auth by path. The point of fuzzing
// them is to exercise the code the CLI ships, and that code includes the
// crates it is compiled against: a fuzz lock that holds `percent-encoding` or
// `serde_json` at another version fuzzes a build no user runs, and a bug found
// (or missed) there says nothing certain about the release. Cargo keeps the
// two lockfiles independently, so a `cargo update` in one leaves the other
// where it was; this check is what keeps them together.
//
// The rule: every registry crate in fuzz/Cargo.lock whose name also appears in
// Cargo.lock must be at one of the versions Cargo.lock holds for that name. A
// root lock may hold two majors of one crate (two dependents asking for
// different ranges); the fuzz lock may use either. Crates only the fuzz
// workspace uses (libfuzzer-sys, arbitrary and theirs) have nothing to agree
// with. Path crates -- the workspace's own, with no `source` line -- are
// skipped: their version is the release CalVer, and `version:check` owns it.
//
// The fix is in the fuzz lock, never the root one: the root lock is what ships.
//   cargo update --manifest-path fuzz/Cargo.toml -p <crate> --precise <version>

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT_LOCK = 'Cargo.lock';
export const FUZZ_LOCK = join('fuzz', 'Cargo.lock');

/**
 * Every registry package in a Cargo.lock, as name -> versions.
 *
 * A `[[package]]` block runs from its header to the next line that opens a
 * table; the entries of a `dependencies = [ … ]` array never do, being quoted
 * strings. Blocks without a `source` line are path crates and are left out.
 *
 * @param {string} text
 * @returns {Map<string, string[]>} versions sorted, one entry per name
 */
export function registryPackages(text) {
  /** @type {Map<string, string[]>} */
  const packages = new Map();
  /** @type {{ name: string, version: string, source: boolean } | null} */
  let current = null;

  const flush = () => {
    if (current && current.source && current.name && current.version) {
      const versions = packages.get(current.name) ?? [];
      if (!versions.includes(current.version)) versions.push(current.version);
      packages.set(current.name, versions.sort());
    }
    current = null;
  };

  for (const line of String(text).split('\n')) {
    if (/^\s*\[/.test(line)) {
      flush();
      if (/^\s*\[\[package\]\]\s*$/.test(line)) current = { name: '', version: '', source: false };
      continue;
    }
    if (!current) continue;
    const name = /^\s*name\s*=\s*"([^"]*)"/.exec(line);
    const version = /^\s*version\s*=\s*"([^"]*)"/.exec(line);
    if (name) current.name = name[1];
    else if (version && !current.version) current.version = version[1];
    else if (/^\s*source\s*=/.test(line)) current.source = true;
  }
  flush();

  return packages;
}

/**
 * The crates the fuzz lock holds at a version the root lock does not.
 *
 * @param {string} rootText Cargo.lock
 * @param {string} fuzzText fuzz/Cargo.lock
 * @returns {{ shared: number, drift: { name: string, fuzz: string, root: string[] }[] }}
 */
export function findDrift(rootText, fuzzText) {
  const root = registryPackages(rootText);
  const fuzz = registryPackages(fuzzText);
  const drift = [];
  let shared = 0;

  for (const [name, fuzzVersions] of [...fuzz].sort(([a], [b]) => a.localeCompare(b))) {
    const rootVersions = root.get(name);
    if (!rootVersions) continue;
    shared += 1;
    for (const version of fuzzVersions) {
      if (!rootVersions.includes(version)) drift.push({ name, fuzz: version, root: rootVersions });
    }
  }

  return { shared, drift };
}

/**
 * @param {{ name: string, fuzz: string, root: string[] }[]} drift
 * @returns {string[]}
 */
export function formatReport(drift) {
  const lines = [
    `fuzz/Cargo.lock holds ${String(drift.length)} crate version(s) that Cargo.lock does not:`,
  ];
  for (const { name, fuzz, root } of drift) {
    lines.push(`  ${name}: fuzz/Cargo.lock has ${fuzz}, Cargo.lock has ${root.join(', ')}`);
  }
  lines.push('Move the fuzz lock onto the root lock, which is what ships:');
  for (const { name, fuzz, root } of drift) {
    const target = root.length === 1 ? root[0] : `<one of ${root.join(', ')}>`;
    lines.push(
      `  cargo update --manifest-path fuzz/Cargo.toml -p ${name}@${fuzz} --precise ${target}`,
    );
  }
  return lines;
}

/**
 * @param {object} [io]
 * @returns {number} the process exit code
 */
export function main(io = {}) {
  const {
    root = fileURLToPath(new URL('..', import.meta.url)),
    readFile = (path) => readFileSync(path, 'utf8'),
    log = (line) => process.stdout.write(`${line}\n`),
    logErr = (line) => process.stderr.write(`${line}\n`),
  } = io;

  const rootText = readFile(join(root, ROOT_LOCK));
  const fuzzText = readFile(join(root, FUZZ_LOCK));

  // A parser that silently stopped matching would pass every lock; an empty
  // side is a broken check, not an agreement.
  for (const [label, text] of [
    [ROOT_LOCK, rootText],
    [FUZZ_LOCK, fuzzText],
  ]) {
    if (registryPackages(text).size === 0) {
      logErr(`fuzz-lock: found no registry package in ${label}; is it a Cargo.lock?`);
      return 1;
    }
  }

  const { shared, drift } = findDrift(rootText, fuzzText);
  if (drift.length > 0) {
    for (const line of formatReport(drift)) logErr(line);
    return 1;
  }
  log(`fuzz-lock: ${String(shared)} crate(s) shared with Cargo.lock, all at its versions`);
  return 0;
}

if (process.argv[1]?.endsWith('check-fuzz-lock.mjs')) {
  process.exit(main());
}
