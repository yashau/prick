/**
 * When each page under the repository's `docs/` last changed, from git.
 *
 * Nimbus dates a page from git only when it lives under `src/content/`, and
 * these pages live outside this package, so the site reads the dates itself:
 * one `git log` over `docs/`, each page dated by the newest commit that changed
 * its content. The page shows the date as "Last updated", and the sitemap
 * carries it as `<lastmod>` (see astro.config.ts).
 *
 * A rename that keeps the content (git's `R100`) is not a change: the page
 * keeps the date of its last edit under the old name. That is what makes the
 * dates mean something after every page moved from `.md` to `.mdx`.
 *
 * A shallow clone has only the newest commits, so every page would take the
 * date of the oldest one fetched -- a date, but a wrong one. On a shallow clone
 * there are no dates at all, and `readPageDates()` says so (`shallow: true`) so
 * the build can print why. Any other git failure throws: a build that cannot
 * read the history it is meant to publish fails rather than shipping without.
 *
 * Plain `.mjs` so that `scripts/` tests can import it as is.
 */
import { execFileSync } from "node:child_process";

/**
 * The environment git runs in: this process's, without any `GIT_*` variable.
 * A hook or a CI step can export `GIT_DIR` or `GIT_INDEX_FILE`, and git would
 * then read some other repository than the one `cwd` names.
 */
export function gitEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_")));
}

/**
 * Page path (relative to `docs/`) → date of the newest content change, from
 * the output of `git log --format=t:%at --name-status -M --relative`.
 *
 * Commits arrive newest first. A pure rename (`R100 old new`) is not a change;
 * it records that `old` is now `new`, so an older edit of `old` dates `new`.
 */
export function parseGitLog(text) {
  /** @type {{ time: number, path: string }[]} */
  const changes = [];
  /** @type {Map<string, string>} old path → the path it was renamed to */
  const renamedTo = new Map();
  let time = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.startsWith("t:")) {
      const seconds = Number(line.slice(2));
      time = Number.isFinite(seconds) ? seconds : null;
      continue;
    }
    if (time === null || !line.includes("\t")) continue;
    const [status, ...paths] = line.split("\t");
    if (status.startsWith("R") || status.startsWith("C")) {
      const [from, to] = paths;
      if (status.startsWith("R") && !renamedTo.has(from)) renamedTo.set(from, to);
      if (status === "R100" || status.startsWith("C")) continue;
      changes.push({ time, path: to });
      continue;
    }
    if (status === "D") continue;
    changes.push({ time, path: paths[0] });
  }

  const current = (path) => {
    const seen = new Set();
    while (renamedTo.has(path) && !seen.has(path)) {
      seen.add(path);
      path = renamedTo.get(path);
    }
    return path;
  };

  /** @type {Map<string, Date>} */
  const dates = new Map();
  for (const { time: seconds, path } of changes) {
    const page = current(path);
    if (!dates.has(page)) dates.set(page, new Date(seconds * 1000));
  }
  return dates;
}

/** Run git in `cwd` with the repository-neutral environment; stdout as text. */
function runGit(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    env: gitEnv(),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * The dates of every page under `docsDir`, or `{ shallow: true }` with none on
 * a shallow clone. `run` is the git runner, replaceable in tests.
 *
 * @returns {{ shallow: boolean, dates: Map<string, Date> }}
 */
export function readPageDates(docsDir, run = runGit) {
  if (run(["rev-parse", "--is-shallow-repository"], docsDir).trim() === "true") {
    return { shallow: true, dates: new Map() };
  }
  const log = run(
    [
      "-c",
      "core.quotePath=false",
      "log",
      "--format=t:%at",
      "--name-status",
      "-M",
      "--relative",
      "--",
      ".",
    ],
    docsDir,
  );
  return { shallow: false, dates: parseGitLog(log) };
}

/**
 * The page file (relative to `docs/`) a sitemap URL is built from:
 * `/guides/secrets/` is `guides/secrets.mdx` or `guides/secrets/index.mdx`,
 * and `/` is `index.mdx`.
 */
export function pageCandidates(url) {
  const pathname = new URL(url, "https://docs.invalid").pathname.replace(/^\/|\/$/g, "");
  return pathname === "" ? ["index.mdx"] : [`${pathname}.mdx`, `${pathname}/index.mdx`];
}

/** The date for a sitemap URL, from `dates`, or `undefined`. */
export function dateForUrl(dates, url) {
  for (const candidate of pageCandidates(url)) {
    const date = dates.get(candidate);
    if (date) return date;
  }
  return undefined;
}
