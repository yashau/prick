/**
 * The Worker configuration the suite runs against, DERIVED from the built one.
 *
 * ---------------------------------------------------------------------------
 * WHY DERIVED RATHER THAN WRITTEN
 * ---------------------------------------------------------------------------
 * `vite build` writes the deployable Worker to `packages/app/.cloudflare/output`
 * -- the bundle, the assets, and a `worker.config.json` resolved from
 * `cloudflare.config.ts`. That file is exactly what `cf deploy` uploads, so it
 * is the configuration worth testing. A hand-written config under `e2e/` would
 * be a second statement of the deployment, and it would be wrong within a
 * month: a new binding, a changed compatibility date or a new text binding
 * would be added to the real one and the suite would keep passing against the
 * old shape.
 *
 * So each Worker the suite runs gets a COPY of the Build Output, and exactly two
 * things in the copy's `worker.config.json` change:
 *
 *   text bindings    the Access team, AUD and certs URL the harness actually
 *                    mints against, the bootstrap and `ctx.access` switches,
 *                    and -- for the service-token Worker -- the Cloudflare
 *                    account and API base URL of the fake.
 *   secret bindings  one per value in the Worker's `.dev.vars`. A local run
 *                    fills a binding declared as a secret from `.dev.vars`
 *                    and ignores every other line, and the deployment
 *                    declares none: its secrets are installed on the Worker
 *                    with `cf workers secrets update`, not named in the
 *                    configuration.
 *
 * Everything else -- the compatibility date and flags, the D1 and assets
 * bindings, observability -- arrives from the build unchanged.
 *
 * A copy rather than a link, because the Build Output reader refuses symlinks,
 * and because two Workers need two different configurations of one build.
 *
 * `workersDev` and `previewUrls` are asserted to be `false` on the way past. They
 * are non-negotiable in the deployment, and this is the resolved configuration a
 * deploy uploads, so this is the cheapest possible place to notice if they ever
 * stop being.
 */

import { cp, readFile, rm, writeFile } from "node:fs/promises";

import { ACCESS_AUD, ACCESS_TEAM } from "./constants";
import { PATHS, type WorkerTarget } from "./paths";

export interface WorkerConfigInput {
  /** The HTTPS URL of the mock Access origin. */
  certsUrl: string;
  /**
   * Further text bindings, for the Worker that manages service tokens: its
   * `CF_ACCOUNT_ID` and the `CF_API_BASE_URL` of the fake Cloudflare API.
   */
  extraVars?: Record<string, string>;
  /** The names of the secrets the Worker's `.dev.vars` supplies. */
  secretNames?: string[];
}

/** The parts of a Build Output `worker.config.json` this module reads. */
interface OutputWorkerConfig {
  workersDev?: unknown;
  previewUrls?: unknown;
  env?: Record<string, { type?: unknown; [key: string]: unknown }>;
  [key: string]: unknown;
}

/** The text bindings the derived configuration sets. */
export function harnessVars(input: WorkerConfigInput): Record<string, string> {
  return {
    ACCESS_TEAM,
    ACCESS_AUD,
    ACCESS_CERTS_URL: input.certsUrl,
    /*
     * EMPTY ON PURPOSE.
     *
     * `seed.sql` installs a real `scope_type = 'global'` admin GRANT instead of
     * naming an address here. Two reasons: the bootstrap path is a different
     * code path (it self-heals a grant and flags the actor `bootstrap: true`),
     * so leaning on it would mean the role fixtures never exercise the ordinary
     * one; and `NO_ADMINS_CONFIGURED` is only reachable when both this var and
     * every global grant are empty, which is a state a spec can then construct
     * deliberately rather than one the whole suite sits in.
     */
    BOOTSTRAP_ADMINS: "",
    REQUIRE_CTX_ACCESS: "false",
    ...input.extraVars,
  };
}

/**
 * The built Worker configuration with the harness's text bindings in place.
 *
 * Pure: it takes the parsed `worker.config.json` and returns the derived one,
 * so the guard and the substitution are tested without a build.
 */
export function deriveWorkerConfig(built: unknown, input: WorkerConfigInput): OutputWorkerConfig {
  if (built === null || typeof built !== "object" || Array.isArray(built)) {
    throw new Error("The built worker.config.json is not a JSON object.");
  }

  const config = built as OutputWorkerConfig;

  /*
   * THE DEPLOYMENT GUARD, re-asserted here.
   *
   * A `*.workers.dev` hostname -- or a per-version preview URL -- that Access is
   * not attached to serves this Worker with no authentication at all. CI checks
   * the built configuration for both; this is the same check, run by the suite
   * that would otherwise be the one place a regression looked harmless.
   */
  if (config.workersDev !== false || config.previewUrls !== false) {
    throw new Error(
      "The built Worker configuration must have workersDev:false and previewUrls:false " +
        "(set in packages/app/cloudflare.config.ts). A hostname Access is not in front of " +
        "is a complete bypass of the authorization model.",
    );
  }

  const env = { ...config.env };

  for (const [name, value] of Object.entries(harnessVars(input))) {
    const existing = env[name];
    if (existing !== undefined && existing.type !== "text") {
      throw new Error(
        `The built Worker binds ${name} as "${String(existing.type)}", not as text. ` +
          "The harness only replaces text bindings.",
      );
    }
    env[name] = { type: "text", value };
  }

  for (const name of input.secretNames ?? []) {
    if (env[name] !== undefined) {
      throw new Error(
        `The built Worker already binds ${name}. A secret must not share a name with a binding.`,
      );
    }
    env[name] = { type: "secret" };
  }

  return { ...config, env };
}

/** The D1 database id the built Worker binds as `DB`. */
export function databaseId(config: OutputWorkerConfig): string {
  const binding = config.env?.["DB"];
  if (binding?.type !== "d1" || typeof binding["id"] !== "string") {
    throw new Error("The built Worker has no D1 binding named DB with an id.");
  }
  return binding["id"];
}

/**
 * Make one Worker's directory: a fresh copy of the Build Output with the
 * derived configuration, and its `.dev.vars`. Returns the derived
 * configuration.
 */
export async function stageWorker(
  target: WorkerTarget,
  input: WorkerConfigInput,
  secrets: Record<string, string>,
): Promise<OutputWorkerConfig> {
  await rm(target.buildOutput, { recursive: true, force: true });
  await cp(PATHS.buildOutput, target.buildOutput, { recursive: true });

  const built: unknown = JSON.parse(await readFile(target.workerConfig, "utf8"));
  const derived = deriveWorkerConfig(built, { ...input, secretNames: Object.keys(secrets) });

  await writeFile(target.workerConfig, `${JSON.stringify(derived, null, 2)}\n`, "utf8");
  await writeFile(target.devVars, buildDevVars(secrets), "utf8");

  return derived;
}

/**
 * The `.dev.vars` in a Worker's directory: the test master key, and for the
 * service-token Worker the fake Cloudflare API token, which the fake accepts
 * and nothing else does.
 */
export function buildDevVars(secrets: Record<string, string>): string {
  return [
    "# Generated by e2e/global-setup.ts. Deleted and rewritten on every run.",
    "# This master key protects a database that exists for the length of one",
    "# test run and is deleted afterwards.",
    ...Object.entries(secrets).map(([name, value]) => `${name}="${value}"`),
    "",
  ].join("\n");
}
