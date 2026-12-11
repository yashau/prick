import type { IdentityKind, Role, ScopeType } from "@prick/shared";
import { BODY_MAX_BYTES, ENV_MAX_SECRETS, SECRET_VALUE_MAX_BYTES } from "@prick/shared";

import type { AccessServiceTokens } from "../cloudflare/access.js";
import type { Keyring } from "../crypto/index.js";
import type { Database } from "../db/index.js";
import { PrickError } from "./errors.js";

/**
 * Who is making the request, derived from a VERIFIED Access JWT and from
 * nothing else. Never from a header a client controls, never from a cookie.
 *
 *   sub !== '' && email        -> { kind: 'user',    subject: email.toLowerCase() }
 *   common_name && sub === ''  -> { kind: 'service', subject: common_name }
 */
export interface Actor {
  kind: IdentityKind;
  /** Lower-cased email, or a service token's `common_name`. */
  subject: string;
  /**
   * `identities.id`, or `null` when the subject has authenticated but has no
   * identity row yet. A denial for a null-identity actor is still audited --
   * that is what feeds the "Seen but not granted" screen.
   */
  identityId: string | null;
  /**
   * True while this actor is an admin only by virtue of `BOOTSTRAP_ADMINS`
   * rather than a real grant. The UI shows a banner for exactly as long as this
   * is true.
   */
  bootstrap: boolean;
  /**
   * `identities.display_name` -- a human's name, or a service token's label.
   *
   * COSMETIC. Never an input to an authorization decision and never an
   * identifier: `subject` is what this application authenticates on, and it
   * comes from the JWT this Worker verified. This is a string to draw.
   *
   * `null` until Access has been asked and had one to give. Readers fall back
   * to `subject`.
   */
  displayName: string | null;
}

/**
 * A resolved authorization scope. THE ONLY ONE -- `auth/authorize.ts` takes
 * this type directly and declares no widened scope of its own.
 *
 * A project-scoped grant covers every environment in that project, so resolving
 * an environment scope needs the environment's `project_id`. A caller that has
 * already loaded the environment row -- which is every caller in `core`, since
 * they all resolve the slug pair first -- knows it, and passing it here saves a
 * query per request. `projectId` is therefore OPTIONAL on the environment
 * variant: present when the caller knows it, looked up and memoised when not.
 *
 * That optional field is what collapsed the two types into one. Before it,
 * `authorize.ts` had to widen `Scope` locally to say what a grant covers, and
 * every signature between here and there read `AuthorizationScope | Scope`.
 */
export type Scope =
  | { type: Extract<ScopeType, "global"> }
  | { type: Extract<ScopeType, "project">; projectId: string }
  | {
      type: Extract<ScopeType, "environment">;
      environmentId: string;
      /** The environment's project. Optional; looked up when omitted. */
      projectId?: string;
    };

/**
 * Everything a `core/*` function needs, and nothing about HTTP.
 *
 * THIS IS THE ARCHITECTURAL SEAM. Hono routes and SvelteKit server loads both
 * build one of these and call the same function. Concretely, that is why a
 * server load can call `listProjects()` IN-PROCESS instead of making an HTTP
 * request to its own Worker: `event.fetch` does not forward arbitrary headers,
 * and the `CF_Authorization` cookie is documented as not guaranteed to be
 * passed, so an internal HTTP hop would have to re-solve authentication badly.
 *
 * It is also why authorization is written once. The bug class where one handler
 * checks scope and the neighbouring one forgets cannot occur when both
 * transports enter through the same function.
 */
export interface CoreContext {
  db: Database;
  actor: Actor;
  /** Echoed as `X-Request-Id` and stored on every audit row this request writes. */
  requestId: string;
  /** Injected rather than read from the clock, so expiry logic is testable. */
  now: number;
  config: RuntimeConfig;
  /**
   * The master key ring, resolved ONCE per request by the fail-closed
   * middleware before any route runs.
   *
   * OPTIONAL on the type, and never optional in practice on a request path: the
   * middleware in `http/app.ts` refuses the request with 500
   * `SERVER_MISCONFIGURED` before a handler is reached if the ring cannot be
   * built, so a context that arrives at `revealSecret` without one is a wiring
   * bug rather than a configuration one. `requireKeyring()` below is what turns
   * that bug into a fail-closed 500 instead of a `TypeError` reading `.active`
   * of undefined.
   *
   * It is optional at the type level so that the many `core` functions with no
   * cryptography in them -- every projects, environments, identities and audit
   * call -- can be exercised from a context that never built one.
   */
  keyring?: Keyring;
  /**
   * The Cloudflare Access service-token API, holding the `CF_API_TOKEN` secret
   * in a closure. Built by the HTTP transport when the feature is configured;
   * absent everywhere else, and `core/service-tokens.ts` answers 503 rather than
   * reaching for it.
   */
  serviceTokenApi?: AccessServiceTokens;
}

/**
 * The keyring, or a fail-closed 500.
 *
 * Never returns `undefined`, so no call site has to decide what to do without
 * one. There is no sensible degraded mode for a secrets manager that cannot
 * find its master key: skipping decryption would return an environment with
 * some of its values missing, which is the exact failure this whole design
 * exists to make impossible.
 */
export function requireKeyring(ctx: CoreContext): Keyring {
  if (ctx.keyring === undefined) {
    throw new PrickError(
      "SERVER_MISCONFIGURED",
      "The master key ring was not resolved for this request.",
      {
        hint: "Every route must run behind the keyring middleware. This is a wiring bug, not a configuration one.",
      },
    );
  }

  return ctx.keyring;
}

/**
 * Parsed, validated `vars`.
 *
 * Everything is read through this rather than off `env` directly, because
 * `cf workers types` gives `vars` string types and half of these are numbers or
 * booleans. Parsing once, at the edge, means no route ever compares a number to
 * the string "500".
 */
export interface RuntimeConfig {
  accessTeam: string;
  accessAud: string;
  /**
   * Overrides the team-derived JWKS URL, or `undefined` to derive it.
   *
   * REQUIRED, and `undefined` is a value rather than an absence, so that every
   * `RuntimeConfig` literal has to say which it means. `accessOptionsFromConfig`
   * is the only reader; it is also the only place outside this function that
   * used to parse a `var` at all, which is what made the certs URL worth
   * routing through here in the first place.
   *
   * (Deliberately not naming the fixtures module that also builds one of these.
   * A sentinel test greps every shipped source for references into the test
   * tree, because a Worker that mentions one is a Worker that might import one
   * -- and the one seam that makes the real JWT verifier testable,
   * `ACCESS_CERTS_URL`, has to stay configuration rather than a code path.)
   */
  accessCertsUrl: string | undefined;
  /** Parsed from the comma-separated var, lower-cased and de-duplicated. */
  bootstrapAdmins: readonly string[];
  requireCtxAccess: boolean;
  secretMaxBytes: number;
  envMaxSecrets: number;
  bodyMaxBytes: number;
  /** Whether this Worker can manage Cloudflare Access service tokens. */
  cloudflare: CloudflareConfig;
}

/**
 * The service-token feature's configuration, as a state rather than a pair of
 * optional strings.
 *
 * OPTIONAL BY DESIGN, so a problem here never fails the Worker. A missing or
 * half-set `CF_*` value disables one feature and says why; it must not take
 * secret reads down with it, which is what a refusal from `loadRuntimeConfig`
 * would do. Every route of the feature answers 503 with `problem` as its hint,
 * and `/capabilities` reports it to global admins.
 *
 * The API token itself is NOT here. It is a secret, and this object travels on
 * every `CoreContext`; `cloudflare/access.ts` reads it straight from the binding
 * into a closure. Only whether it is present is recorded.
 */
export type CloudflareConfig =
  | { state: "enabled"; accountId: string; baseUrl: string }
  | { state: "unconfigured"; problem: string };

/** Cloudflare's v4 API. Overridable only so the test harness can serve a fake one. */
export const CLOUDFLARE_API_BASE_URL = "https://api.cloudflare.com/client/v4";

/** Total order on roles. `reader < writer < admin`. */
export const ROLE_RANK: Record<Role, number> = {
  reader: 0,
  writer: 1,
  admin: 2,
};

// ---------------------------------------------------------------------------
// Parsing `vars`
// ---------------------------------------------------------------------------

/**
 * The `vars` this module reads, declared structurally.
 *
 * Not `Env`: `cf workers types` generates that from `cloudflare.config.ts`, so it
 * describes the deployed configuration exactly and describes a test harness's
 * partial one not at all. Structural typing lets both satisfy it.
 */
export interface RuntimeConfigEnv {
  ACCESS_TEAM?: string | undefined;
  ACCESS_AUD?: string | undefined;
  ACCESS_CERTS_URL?: string | undefined;
  BOOTSTRAP_ADMINS?: string | undefined;
  REQUIRE_CTX_ACCESS?: string | undefined;
  SECRET_MAX_BYTES?: string | undefined;
  ENV_MAX_SECRETS?: string | undefined;
  BODY_MAX_BYTES?: string | undefined;
  /** Secret. Read here only for whether it is set; see `CloudflareConfig`. */
  CF_API_TOKEN?: string | undefined;
  CF_ACCOUNT_ID?: string | undefined;
  CF_API_BASE_URL?: string | undefined;
}

/**
 * A numeric `var`, or the shared default.
 *
 * A var that is present but unparseable is a REFUSAL, not a silent fallback.
 * `ENV_MAX_SECRETS: "5OO"` (letter O) falling back to 500 would look like it
 * worked; the operator who meant to lower the cap to 50 would never find out
 * that they had not.
 */
function numericVar(raw: string | undefined, name: string, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;

  const parsed = Number(raw.trim());

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new PrickError("SERVER_MISCONFIGURED", `${name} must be a positive integer.`, {
      hint: `Set ${name} in cloudflare.config.ts to a positive integer, or remove it to use the default of ${String(fallback)}.`,
    });
  }

  return parsed;
}

/** A boolean `var`. Only the two literals; anything else is a refusal. */
function booleanVar(raw: string | undefined, name: string, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;

  const normalised = raw.trim().toLowerCase();
  if (normalised === "true") return true;
  if (normalised === "false") return false;

  throw new PrickError("SERVER_MISCONFIGURED", `${name} must be "true" or "false".`, {
    hint: `${name} is a string var, so a JSON boolean in cloudflare.config.ts arrives here as something else. Quote it.`,
  });
}

/**
 * Parse the comma-separated bootstrap admin list.
 *
 * Duplicated from `auth/bootstrap.ts:parseBootstrapAdmins` rather than imported,
 * to keep `core` free of an import from `auth` -- the dependency runs the other
 * way round everywhere else, and reversing it here would make the two directories
 * mutually recursive. The two implementations are three lines each and are
 * asserted to agree in `test/core/context.test.ts`.
 */
function parseAdmins(raw: string | undefined): readonly string[] {
  if (raw === undefined) return [];

  const seen = new Set<string>();
  for (const entry of raw.split(",")) {
    const normalised = entry.trim().toLowerCase();
    if (normalised !== "") seen.add(normalised);
  }

  return [...seen];
}

/**
 * Build the runtime config from Worker `vars`.
 *
 * Deliberately does NOT validate `ACCESS_TEAM` / `ACCESS_AUD` for emptiness:
 * `accessOptionsFromConfig` already fails closed on those at the point of use,
 * and duplicating the check here would mean `/health` -- which is
 * unauthenticated by design -- started failing on an Access misconfiguration
 * that does not affect it. The master key is the opposite case, and is handled
 * by the middleware.
 */
export function loadRuntimeConfig(env: RuntimeConfigEnv): RuntimeConfig {
  // An unset var and one set to whitespace both mean "derive the URL from the
  // team". Normalising both to `undefined` here is what lets the reader test
  // for exactly one thing.
  const certsUrl = env.ACCESS_CERTS_URL?.trim();

  return {
    accessTeam: (env.ACCESS_TEAM ?? "").trim(),
    accessAud: (env.ACCESS_AUD ?? "").trim(),
    accessCertsUrl: certsUrl === undefined || certsUrl === "" ? undefined : certsUrl,
    bootstrapAdmins: parseAdmins(env.BOOTSTRAP_ADMINS),
    requireCtxAccess: booleanVar(env.REQUIRE_CTX_ACCESS, "REQUIRE_CTX_ACCESS", false),
    secretMaxBytes: numericVar(env.SECRET_MAX_BYTES, "SECRET_MAX_BYTES", SECRET_VALUE_MAX_BYTES),
    envMaxSecrets: numericVar(env.ENV_MAX_SECRETS, "ENV_MAX_SECRETS", ENV_MAX_SECRETS),
    bodyMaxBytes: numericVar(env.BODY_MAX_BYTES, "BODY_MAX_BYTES", BODY_MAX_BYTES),
    cloudflare: cloudflareConfig(env),
  };
}

/** A Cloudflare account id: 32 lowercase hex characters. */
const ACCOUNT_ID = /^[0-9a-f]{32}$/;

function cloudflareConfig(env: RuntimeConfigEnv): CloudflareConfig {
  const hasToken = (env.CF_API_TOKEN ?? "").trim() !== "";
  const accountId = (env.CF_ACCOUNT_ID ?? "").trim();

  if (!hasToken && accountId === "") {
    return {
      state: "unconfigured",
      problem:
        "Set the CF_API_TOKEN secret and the CF_ACCOUNT_ID var on the Worker to manage service tokens from prick.",
    };
  }
  if (!hasToken) {
    return {
      state: "unconfigured",
      problem:
        "CF_ACCOUNT_ID is set but the CF_API_TOKEN secret is not. Run `cf workers secrets update CF_API_TOKEN`.",
    };
  }
  if (accountId === "") {
    return {
      state: "unconfigured",
      problem:
        "The CF_API_TOKEN secret is set but CF_ACCOUNT_ID is not. Set it to the account that owns the Access application.",
    };
  }
  if (!ACCOUNT_ID.test(accountId)) {
    return {
      state: "unconfigured",
      problem:
        "CF_ACCOUNT_ID must be the 32-character hexadecimal account id from the Cloudflare dashboard.",
    };
  }

  const base = (env.CF_API_BASE_URL ?? "").trim();
  return { state: "enabled", accountId, baseUrl: base === "" ? CLOUDFLARE_API_BASE_URL : base };
}
