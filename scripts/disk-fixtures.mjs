#!/usr/bin/env node
// Record what a released `prk` writes to disk, as fixtures the current code
// must keep reading.
//
//   mise run fixtures:disk <path to prk> <release, e.g. v2026.1119.0>
//
// Run by hand, once per release, with that release's own binary; never in CI.
// It writes crates/prk/tests/fixtures/on-disk/<release>/, one directory per
// case, and crates/prk/tests/on_disk.rs loads every case of every release
// with the current build. See AGENTS.md, rule 11.
//
// Each case is a configuration directory the binary wrote (config.toml,
// credentials.json, credentials/<id>.json), and, where the case pins a
// project, the `.prick.toml` / `.prick.local.toml` it wrote. Beside them,
// `expect.json` is the binary's own `prk --json profile list` for that
// directory, and `expect-project.json` its `prk --json profile show` run from
// the project: what the release itself resolved, which the current build must
// resolve the same way.
//
// The URL forms come from crates/prk/tests/fixtures/on-disk/urls.txt, one per
// line; a new form is one line there and a re-run here. A form the release
// refuses when typed is recorded as that refusal, `refused.json`, since it
// writes nothing for it. The other shapes --
// sign-ins, two servers, defaults, a rename, project pins -- are the
// scenarios below.
//
// Sign-ins go to a stub on loopback that plays Cloudflare Access (managed
// OAuth, PKCE) and the two routes a sign-in reads, with a fixed instance id per
// server, so the files come out the same on every run except for token expiry
// times. Nothing here reaches the network. The ports are fixed so a fixture
// names the same URL every time; nothing listens on them when the tests run,
// and a test that tries to revoke a session there is refused at once.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const FIXTURES = join(ROOT, 'crates', 'prk', 'tests', 'fixtures', 'on-disk');
export const URLS = join(FIXTURES, 'urls.txt');

/** The two stub servers: a fixed port and instance id each. */
export const SERVERS = {
  primary: { port: 47919, instance: '5eed0000000000000000000000000001' },
  secondary: { port: 47920, instance: '5eed0000000000000000000000000002' },
};

/**
 * The URL forms in urls.txt: one per line, `#` starts a comment line, and `\t`,
 * `\n` and `\\` are the escapes for what a line cannot hold.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function parseUrls(text) {
  return String(text)
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
    .map((line) =>
      line.replace(/\\(.)/g, (whole, ch) => ({ t: '\t', n: '\n', '\\': '\\' })[ch] ?? whole),
    );
}

/**
 * The case directory name for a URL form: stable whatever order the lines are in.
 *
 * @param {string} url
 */
export function urlCaseName(url) {
  return `url-${createHash('sha256').update(url).digest('hex').slice(0, 12)}`;
}

/** A stub of Access and the routes a sign-in reads, on loopback. */
async function startStub({ port, instance }) {
  const origin = `http://127.0.0.1:${port}`;
  const clients = new Map();
  const codes = new Map();
  const tokens = new Set();
  let counter = 0;
  const next = (what) => `fixture-${what}-${port}-${(counter += 1)}`;

  const read = async (request) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  };
  const json = (response, status, body, headers = {}) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(`${JSON.stringify(body)}\n`);
  };

  const server = createServer((request, response) => {
    (async () => {
      const url = new URL(request.url ?? '/', 'http://request.invalid');
      const path = url.pathname;
      if (path.startsWith('/.well-known/oauth-protected-resource')) {
        return json(response, 200, { resource: origin, authorization_servers: [origin] });
      }
      if (path === '/.well-known/oauth-authorization-server') {
        return json(response, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          revocation_endpoint: `${origin}/revoke`,
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (path === '/register') {
        const body = JSON.parse(await read(request));
        const id = next('client');
        clients.set(id, body.redirect_uris);
        return json(response, 201, { client_id: id });
      }
      if (path === '/authorize') {
        const q = url.searchParams;
        if (!(clients.get(q.get('client_id')) ?? []).includes(q.get('redirect_uri'))) {
          return json(response, 400, { error: 'invalid_request' });
        }
        const code = next('code');
        codes.set(code, q.get('code_challenge'));
        const location = new URL(q.get('redirect_uri'));
        location.searchParams.set('code', code);
        location.searchParams.set('state', q.get('state') ?? '');
        response.writeHead(302, { location: location.toString() });
        return response.end();
      }
      if (path === '/token') {
        const form = new URLSearchParams(await read(request));
        const challenge = codes.get(form.get('code'));
        const proof = createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url');
        if (challenge === undefined || challenge !== proof) {
          return json(response, 400, { error: 'invalid_grant' });
        }
        const access = next('access');
        tokens.add(access);
        return json(response, 200, {
          access_token: access,
          refresh_token: next('refresh'),
          token_type: 'Bearer',
          expires_in: 86400,
        });
      }
      if (path === '/revoke') {
        response.writeHead(200);
        return response.end();
      }
      const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
      if (bearer === undefined || !tokens.has(bearer)) {
        response.writeHead(401, {
          'www-authenticate': `Bearer realm="prick", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
        });
        return response.end();
      }
      const headers = { 'prick-instance': instance };
      if (path === '/api/v1/health') {
        return json(response, 200, { service: 'prick', version: 'fixture' }, headers);
      }
      if (path === '/api/v1/whoami') {
        return json(
          response,
          200,
          {
            kind: 'user',
            subject: 'fixture@example.com',
            role: 'admin',
            bootstrap: false,
            instance,
          },
          headers,
        );
      }
      return json(
        response,
        404,
        { code: 'NOT_FOUND', message: 'Not in the fixture stub.' },
        headers,
      );
    })().catch((error) => {
      // The failure goes to this terminal, never into the response: the
      // response is read by the binary under test, and the text is not its.
      process.stderr.write(`disk-fixtures: stub ${request.method} ${request.url}: ${error}\n`);
      response.writeHead(500, { 'content-type': 'text/plain' });
      response.end('fixture stub failed\n');
    });
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { url: origin, close: () => new Promise((done) => server.close(done)) };
}

/**
 * Runs the binary and reports how it exited.
 *
 * Asynchronous, because the stub it may talk to is served from this process.
 *
 * @param {string} prk
 * @param {string[]} args
 * @param {{ config: string, cwd?: string, home: string }} where
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
async function attempt(prk, args, where) {
  const child = spawn(prk, ['--no-input', '--color', 'never', ...args], {
    cwd: where.cwd ?? where.home,
    env: { PATH: process.env.PATH ?? '', HOME: where.home, PRK_CONFIG_DIR: where.config },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk.toString()));
  child.stderr.on('data', (chunk) => (stderr += chunk.toString()));
  const [code] = await once(child, 'close');
  return { code, stdout, stderr };
}

/**
 * Runs the binary, failing loudly on a non-zero exit.
 *
 * @param {string} prk
 * @param {string[]} args
 * @param {{ config: string, cwd?: string, home: string }} where
 * @returns {Promise<string>} stdout
 */
async function run(prk, args, where) {
  const { code, stdout, stderr } = await attempt(prk, args, where);
  if (code !== 0) throw new Error(`prk ${args.join(' ')} exited ${code}:\n${stderr}`);
  return stdout;
}

/**
 * The error of a `prk profile add` that refused its URL as not a server URL,
 * or null for any other outcome.
 *
 * A release that checks a typed URL refuses some forms in urls.txt outright,
 * as a usage error (exit 2) that names the URL. Any other failure is a broken
 * recording and stays one. The whole message is kept: the URL it quotes may
 * itself hold a newline.
 *
 * @param {{ code: number | null, stderr: string }} outcome
 * @returns {string | null}
 */
export function urlRefusal({ code, stderr }) {
  if (code !== 2 || !stderr.includes(' is not a server URL')) return null;
  return stderr.trim();
}

/** `prk login`, with this process playing the browser. */
async function login(prk, args, where) {
  const child = spawn(prk, ['--no-input', '--color', 'never', 'login', ...args, '--no-browser'], {
    cwd: where.home,
    env: { PATH: process.env.PATH ?? '', HOME: where.home, PRK_CONFIG_DIR: where.config },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  const opened = new Promise((done) => {
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = /Open this URL to continue:\s+(\S+)/.exec(stderr);
      if (match) done(match[1]);
    });
  });
  const closed = once(child, 'close');
  const authorize = await Promise.race([opened, closed.then(() => null)]);
  if (authorize !== null) {
    const redirect = await fetch(authorize, { redirect: 'manual' });
    await (await fetch(redirect.headers.get('location'))).arrayBuffer();
  }
  const [code] = await closed;
  if (code !== 0) throw new Error(`prk login ${args.join(' ')} exited ${code}:\n${stderr}`);
}

/** Whether this binary has profiles at all: releases before 2026.1031.0 do not. */
function hasProfiles(prk) {
  return spawnSync(prk, ['profile', '--help'], { encoding: 'utf8' }).status === 0;
}

/**
 * Records one case: runs `steps` against a fresh directory, then copies what
 * the binary wrote into the fixture tree with its own account of it.
 *
 * Where `steps` returns `{ refused }` -- a URL form the release refused, with
 * its error line -- the case is that refusal instead: `refused.json`, and no
 * configuration, since the release wrote none.
 */
async function record(prk, release, name, steps, scratch) {
  const home = join(scratch, name);
  const where = { home, config: join(home, 'config'), project: join(home, 'project') };
  // A real repository, because `.prick.local.toml` must be one git ignores.
  mkdirSync(where.project, { recursive: true });
  // Only PATH and HOME: an inherited GIT_DIR (run from a git hook, say) would
  // make `git init` re-initialise that repository instead of creating this one.
  const init = spawnSync('git', ['init', '--quiet', where.project], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: where.home },
  });
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  if (!existsSync(join(where.project, '.git'))) throw new Error('git init made no repository');
  writeFileSync(join(where.project, '.gitignore'), '.prick.local.toml\n');
  const outcome = await steps(where);

  const out = join(FIXTURES, release, name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  if (outcome?.refused) {
    if (existsSync(join(where.config, 'config.toml'))) {
      throw new Error(
        `${release}/${name}: the release refused the URL and still wrote config.toml`,
      );
    }
    writeFileSync(join(out, 'refused.json'), `${JSON.stringify(outcome.refused, null, 2)}\n`);
    process.stdout.write(`  ${release}/${name} (refused)\n`);
    return;
  }
  if (existsSync(where.config)) cpSync(where.config, join(out, 'config'), { recursive: true });
  // Not the `.gitignore`: committed beside the fixture, it would make git skip
  // the `.prick.local.toml` it ignores. The test writes its own.
  for (const file of ['.prick.toml', '.prick.local.toml']) {
    if (existsSync(join(where.project, file))) {
      mkdirSync(join(out, 'project'), { recursive: true });
      cpSync(join(where.project, file), join(out, 'project', file));
    }
  }
  if (hasProfiles(prk)) {
    const list = await run(prk, ['--json', 'profile', 'list'], where);
    writeFileSync(join(out, 'expect.json'), `${JSON.stringify(JSON.parse(list), null, 2)}\n`);
    if (existsSync(join(out, 'project', '.prick.toml'))) {
      const shown = await run(prk, ['--json', 'profile', 'show'], { ...where, cwd: where.project });
      writeFileSync(
        join(out, 'expect-project.json'),
        `${JSON.stringify(JSON.parse(shown), null, 2)}\n`,
      );
    }
  }
  process.stdout.write(`  ${release}/${name}\n`);
}

/** @param {string[]} argv */
export async function main(argv) {
  const [binary, release] = argv;
  if (!binary || !release || !/^v\d{4}\.\d{3,4}\.\d+$/.test(release)) {
    throw new Error('usage: mise run fixtures:disk <path to prk> <release, e.g. v2026.1119.0>');
  }
  const prk = resolve(binary);
  const version = spawnSync(prk, ['version'], { encoding: 'utf8' }).stdout.trim();
  if (version !== `prk ${release.slice(1)}`) {
    throw new Error(`${prk} reports "${version}", not prk ${release.slice(1)}`);
  }

  rmSync(join(FIXTURES, release), { recursive: true, force: true });
  await withScratch((scratch) => recordAll(prk, release, scratch));
}

/**
 * Runs `work` in a new private directory under the temporary directory
 * (`$TMPDIR` where set), removed afterwards whatever happens.
 *
 * `mkdtemp` names it at random and creates it owner-only, so nothing else on
 * the machine can predict the path, place a file there first, or read the
 * sessions the binary writes into it.
 *
 * @template T
 * @param {(dir: string) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withScratch(work) {
  const dir = mkdtempSync(join(tmpdir(), 'prick-fixtures-'));
  try {
    return await work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Every case, recorded into `scratch` and copied out to the fixture tree. */
async function recordAll(prk, release, scratch) {
  const primary = await startStub(SERVERS.primary);
  const secondary = await startStub(SERVERS.secondary);
  try {
    // A sign-in: credentials.json, and from 2026.1031.0 a profile pinned to
    // the instance.
    await record(prk, release, 'signed-in', (w) => login(prk, [primary.url], w), scratch);

    if (hasProfiles(prk)) {
      for (const url of parseUrls(readFileSync(URLS, 'utf8'))) {
        await record(
          prk,
          release,
          urlCaseName(url),
          async (w) => {
            const outcome = await attempt(prk, ['profile', 'add', 'p', url], w);
            if (outcome.code === 0) return undefined;
            const error = urlRefusal(outcome);
            if (error === null) {
              throw new Error(
                `prk profile add p ${url} exited ${outcome.code}:\n${outcome.stderr}`,
              );
            }
            return { refused: { url, error } };
          },
          scratch,
        );
      }

      // Two servers, each signed in and pinned, the second in credentials/<id>.json,
      // with every field `profile set` writes, and the default moved.
      await record(
        prk,
        release,
        'two-servers',
        async (w) => {
          await login(prk, [primary.url], w);
          await run(prk, ['profile', 'add', 'staging', secondary.url], w);
          await login(prk, ['--profile', 'staging'], w);
          await run(prk, ['profile', 'add', 'unpinned', 'https://prick.example.com'], w);
          await run(
            prk,
            [
              'profile',
              'set',
              'staging',
              '--default-project',
              'atlas',
              '--default-env',
              'production',
              '--service-token-client-id',
              '1f0c2b8a4d6e9350f7a1c3b5d8e02f46.access',
            ],
            w,
          );
          await run(prk, ['profile', 'use', 'staging'], w);
        },
        scratch,
      );

      // A rename leaves a tombstone behind.
      await record(
        prk,
        release,
        'renamed',
        async (w) => {
          await login(prk, [primary.url], w);
          await run(prk, ['profile', 'rename', 'default', 'production'], w);
        },
        scratch,
      );

      // A project that allows one deployment, and a checkout that chooses
      // between two.
      await record(
        prk,
        release,
        'project-pins',
        async (w) => {
          await login(prk, [primary.url], w);
          await run(prk, ['profile', 'add', 'staging', secondary.url], w);
          await login(prk, ['--profile', 'staging'], w);
          await run(prk, ['--profile', 'default', 'profile', 'pin'], { ...w, cwd: w.project });
          await run(prk, ['--profile', 'staging', 'profile', 'pin'], { ...w, cwd: w.project });
          await run(prk, ['--profile', 'staging', 'profile', 'pin', '--local'], {
            ...w,
            cwd: w.project,
          });
        },
        scratch,
      );
    }
  } finally {
    await primary.close();
    await secondary.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `disk-fixtures: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
