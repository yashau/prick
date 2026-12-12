// scripts/docs-page-dates.test.mjs — node:test + node:assert only.
//
// packages/docs/page-dates.mjs dates each docs page from git. The parser is
// tested on literal `git log` output; one case builds a throwaway repository
// under the temp directory, with git's environment stripped of GIT_*, so a
// hook's GIT_DIR can never point it at this repository.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';

import {
  dateForUrl,
  gitEnv,
  pageCandidates,
  parseGitLog,
  readPageDates,
} from '../packages/docs/page-dates.mjs';

const at = (seconds) => new Date(seconds * 1000);

describe('parseGitLog', () => {
  test('a page takes the date of the newest commit that changed it', () => {
    const log = 't:300\n\nM\tguides/a.mdx\nt:200\n\nM\tguides/a.mdx\nA\tguides/b.mdx\n';
    assert.deepEqual(
      parseGitLog(log),
      new Map([
        ['guides/a.mdx', at(300)],
        ['guides/b.mdx', at(200)],
      ]),
    );
  });

  // The `.md` to `.mdx` rename touched every page; it changed no content.
  test('a pure rename keeps the date of the last edit under the old name', () => {
    const log = 't:500\n\nR100\tguides/a.md\tguides/a.mdx\nt:100\n\nM\tguides/a.md\n';
    assert.deepEqual(parseGitLog(log), new Map([['guides/a.mdx', at(100)]]));
  });

  test('a rename that also edits the page dates it', () => {
    const log = 't:500\n\nR098\tguides/a.md\tguides/a.mdx\nt:100\n\nM\tguides/a.md\n';
    assert.deepEqual(parseGitLog(log), new Map([['guides/a.mdx', at(500)]]));
  });

  test('an edit after the rename, under the new name, wins', () => {
    const log =
      't:900\n\nM\tguides/a.mdx\nt:500\n\nR100\tguides/a.md\tguides/a.mdx\nt:100\n\nA\tguides/a.md\n';
    assert.deepEqual(parseGitLog(log), new Map([['guides/a.mdx', at(900)]]));
  });

  test('a deletion dates nothing', () => {
    assert.deepEqual(parseGitLog('t:300\n\nD\tgone.mdx\n'), new Map());
  });
});

describe('readPageDates', () => {
  test('a shallow clone has no dates, and says so', () => {
    const calls = [];
    const run = (args) => {
      calls.push(args[0]);
      return 'true\n';
    };
    assert.deepEqual(readPageDates('/docs', run), { shallow: true, dates: new Map() });
    assert.deepEqual(calls, ['rev-parse'], 'no log is read from a shallow clone');
  });

  test('a git failure is thrown, not turned into a site without dates', () => {
    const run = () => {
      throw new Error('fatal: not a git repository');
    };
    assert.throws(() => readPageDates('/docs', run), /not a git repository/);
  });

  test('reads a real repository, rename included', () => {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'prick-page-dates-'));
    try {
      const git = (args, date) =>
        execFileSync(
          'git',
          ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
          {
            cwd: repo,
            env: {
              ...gitEnv(),
              ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
              GIT_AUTHOR_NAME: 't',
              GIT_AUTHOR_EMAIL: 't@example.invalid',
              GIT_COMMITTER_NAME: 't',
              GIT_COMMITTER_EMAIL: 't@example.invalid',
            },
            stdio: 'pipe',
          },
        );
      git(['init', '-q', '-b', 'main']);
      mkdirSync(path.join(repo, 'docs', 'guides'), { recursive: true });
      writeFileSync(path.join(repo, 'docs', 'guides', 'a.md'), 'first\n');
      git(['add', '.']);
      git(['commit', '-q', '-m', 'add'], '2026-01-01T00:00:00Z');
      git(['mv', 'docs/guides/a.md', 'docs/guides/a.mdx']);
      git(['commit', '-q', '-m', 'rename'], '2026-06-01T00:00:00Z');

      const { shallow, dates } = readPageDates(path.join(repo, 'docs'));
      assert.equal(shallow, false);
      assert.deepEqual(dates, new Map([['guides/a.mdx', new Date('2026-01-01T00:00:00Z')]]));
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('gitEnv', () => {
  test('drops every GIT_ variable and keeps the rest', () => {
    assert.deepEqual(gitEnv({ PATH: '/bin', GIT_DIR: '/x', GIT_INDEX_FILE: '/y', HOME: '/h' }), {
      PATH: '/bin',
      HOME: '/h',
    });
  });
});

describe('sitemap URLs', () => {
  test('a URL names a page file or a directory index', () => {
    assert.deepEqual(pageCandidates('https://docs.getprick.dev/guides/secrets/'), [
      'guides/secrets.mdx',
      'guides/secrets/index.mdx',
    ]);
    assert.deepEqual(pageCandidates('https://docs.getprick.dev/'), ['index.mdx']);
  });

  test('a URL takes its page file’s date', () => {
    const dates = new Map([
      ['index.mdx', at(1)],
      ['reference/cli/index.mdx', at(2)],
    ]);
    assert.deepEqual(dateForUrl(dates, 'https://docs.getprick.dev/'), at(1));
    assert.deepEqual(dateForUrl(dates, 'https://docs.getprick.dev/reference/cli/'), at(2));
    assert.equal(dateForUrl(dates, 'https://docs.getprick.dev/nope/'), undefined);
  });
});
