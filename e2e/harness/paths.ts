/**
 * Where the harness puts the things it makes.
 *
 * EVERYTHING generated lands under `e2e/.playwright/`, which the repository
 * root `.gitignore` already covers, and which is deleted and recreated on every
 * run. Two consequences worth stating:
 *
 *   1. `packages/app` is only BUILT, never configured. The harness does NOT
 *      create `packages/app/.dev.vars`, so running the suite cannot clobber a
 *      developer's local Worker configuration, and cannot leave a `MASTER_KEY`
 *      behind that makes the next `pnpm dev` decrypt a database it did not
 *      write.
 *   2. D1 is genuinely cold. Each Worker's state lives inside its own directory
 *      here, so "it passed for me" cannot mean "it passed against rows I
 *      created by hand three days ago".
 *
 * Each Worker the suite runs is a directory of its own: a copy of the app's
 * Build Output whose Worker configuration is DERIVED from the built one -- see
 * `worker-config.ts` -- plus the `.dev.vars`, D1 state and dev registry that
 * belong to that Worker and no other.
 */

import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

/** `e2e/` */
export const E2E_ROOT = resolve(here, "..");

/** The repository root. */
export const REPO_ROOT = resolve(E2E_ROOT, "..");

/** `packages/app` -- read from, never written to. */
export const APP_ROOT = join(REPO_ROOT, "packages", "app");

/** Everything this harness generates. Deleted at the start of every run. */
export const WORK_ROOT = join(E2E_ROOT, ".playwright");

export const PATHS = {
  /** The TLS material for the mock Access origin. */
  certificate: join(WORK_ROOT, "access-ca.pem"),
  certificateKey: join(WORK_ROOT, "access-ca.key.pem"),
  /** Per-role Playwright storage state, holding the `CF_Authorization` cookie. */
  storage: join(WORK_ROOT, "storage"),
  /** The handoff between `globalSetup` and the workers that run the specs. */
  handoff: join(WORK_ROOT, "harness.json"),
  /** The seed applied before the Worker starts. */
  seedSql: join(E2E_ROOT, "seed.sql"),
  /** The Build Output `vite build` writes, copied into each Worker directory. */
  buildOutput: join(APP_ROOT, ".cloudflare", "output"),
  migrations: join(APP_ROOT, "drizzle", "migrations"),
  /** Resolved from `packages/app`, so the pinned cf is the one that runs. */
  cfBin: join(APP_ROOT, "node_modules", "cf", "bin", "cf"),
  /** Likewise for Vite: the version the lockfile pinned, not one on PATH. */
  viteBin: join(APP_ROOT, "node_modules", "vite", "bin", "vite.js"),
  /** Serves one Worker directory with `vite preview`. */
  previewServer: join(E2E_ROOT, "harness", "preview-server.mjs"),
} as const;

/**
 * One Worker the harness runs. Two exist: `primary`, the one every spec talks
 * to by default, with no Cloudflare API token; and `cloudflare`, which manages
 * service tokens against the fake Cloudflare API. Separate directories mean
 * neither sees the other's rows or secrets.
 */
export interface WorkerTarget {
  /** The Worker's directory: the `vite preview` root and `.dev.vars` location. */
  root: string;
  /** The copied Build Output, holding the derived `worker.config.json`. */
  buildOutput: string;
  /** The derived Worker configuration the preview server runs. */
  workerConfig: string;
  /** Read by the preview server because it sits in the root. */
  devVars: string;
  /** D1 and cache state, shared by `cf --local` and the preview server. */
  persist: string;
  /** The miniflare dev registry, kept out of the per-user default. */
  registry: string;
  /** The preview server's stdout and stderr, so a boot failure is readable. */
  log: string;
}

function workerTarget(name: string): WorkerTarget {
  const root = join(WORK_ROOT, name);
  const buildOutput = join(root, ".cloudflare", "output");
  return {
    root,
    buildOutput,
    workerConfig: join(buildOutput, "v1", "workers", "default", "worker.config.json"),
    devVars: join(root, ".dev.vars"),
    persist: join(root, "state"),
    registry: join(root, "registry"),
    log: join(WORK_ROOT, `preview-${name}.log`),
  };
}

export const PRIMARY_WORKER = workerTarget("primary");
export const CLOUDFLARE_WORKER = workerTarget("cloudflare");

export function storageStatePath(role: string): string {
  return join(PATHS.storage, `${role}.json`);
}
