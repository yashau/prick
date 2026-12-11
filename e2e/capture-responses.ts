/**
 * Record what a release's Worker answers on every route `prk` calls.
 *
 * Run by hand, in a checkout of an `app-v*` tag with this file copied in, after
 * the release: the harness there builds and serves that release's Worker, and
 * this asks it each question the CLI asks, as the CLI asks it, writing the
 * answers to `PRICK_CAPTURE_OUT`. The result is committed as
 * `crates/prick-api/tests/fixtures/responses/<tag>/captured.json`, and
 * `crates/prick-api/tests/old_server.rs` feeds it to the current client: a
 * `prk` must keep reading what the previous server says.
 *
 *   pnpm --dir e2e exec tsx capture-responses.ts
 *
 * It needs only `globalSetup` and `readHandoff`, which every release since
 * 2026.1031.0 has. Each answer is keyed by method and the spec's path
 * template; the error envelopes, keyed by what provoked them, are kept apart.
 * Every value in them is one of the harness's invented constants.
 */

import { writeFileSync } from "node:fs";

import globalSetup from "./global-setup";
import { ApiClient, type RawResponse } from "./harness/api";
import { readHandoff } from "./harness/handoff";

interface Recorded {
  status: number;
  body: unknown;
}

const OUT = process.env["PRICK_CAPTURE_OUT"] ?? "";
if (OUT === "") throw new Error("Set PRICK_CAPTURE_OUT to the file to write.");

const P = "/projects/capture";
const E = `${P}/environments/production`;

const teardown = await globalSetup({} as never);
try {
  const handoff = readHandoff();
  const admin = new ApiClient(handoff.baseUrl, handoff.tokens.admin);
  const reader = new ApiClient(handoff.baseUrl, handoff.tokens.reader);
  const anonymous = new ApiClient(handoff.baseUrl, "");
  const tokens = new ApiClient(handoff.cloudflare.baseUrl, handoff.tokens.admin);

  const routes: Record<string, Recorded> = {};
  const errors: Record<string, Recorded & { route: string }> = {};

  const ok = async (
    client: ApiClient,
    route: string,
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<RawResponse> => {
    const response = await client.raw(path, init);
    if (response.status >= 300) {
      throw new Error(`${route} answered ${String(response.status)}: ${response.text}`);
    }
    if (route in routes) throw new Error(`${route} recorded twice`);
    routes[route] = { status: response.status, body: response.body ?? null };
    return response;
  };
  const failing = async (
    name: string,
    client: ApiClient,
    route: string,
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<void> => {
    const response = await client.raw(path, init);
    if (response.status < 400) throw new Error(`${name} answered ${String(response.status)}`);
    errors[name] = { route, status: response.status, body: response.body ?? response.text };
  };

  await ok(admin, "GET /api/v1/health", "/health");
  const whoami = await ok(admin, "GET /api/v1/whoami", "/whoami");
  await ok(admin, "GET /api/v1/capabilities", "/capabilities");

  await ok(admin, "POST /api/v1/projects", "/projects", {
    method: "POST",
    body: { slug: "capture", name: "Capture", description: "recorded responses" },
  });
  await ok(admin, "GET /api/v1/projects", "/projects");
  await ok(admin, "GET /api/v1/projects/{project}", P);
  await ok(admin, "PATCH /api/v1/projects/{project}", P, {
    method: "PATCH",
    body: { name: "Capture", description: "recorded" },
  });
  await ok(admin, "POST /api/v1/projects/{project}/environments", `${P}/environments`, {
    method: "POST",
    body: { slug: "production", name: "Production", description: "recorded" },
  });
  await ok(admin, "GET /api/v1/projects/{project}/environments", `${P}/environments`);
  await ok(admin, "GET /api/v1/projects/{project}/environments/{env}", E);

  const secrets = "/api/v1/projects/{project}/environments/{env}/secrets";
  await ok(admin, `POST ${secrets}:batch`, `${E}/secrets:batch`, {
    method: "POST",
    body: {
      mode: "merge",
      set: { DATABASE_URL: "postgres://capture", API_TOKEN: "capture-token" },
      descriptions: { DATABASE_URL: "recorded" },
      reason: "capture",
    },
  });
  await ok(admin, `POST ${secrets}:import`, `${E}/secrets:import`, {
    method: "POST",
    body: { format: "env", content: "API_TOKEN=capture-rotated\n", mode: "merge", dry_run: false },
  });
  await ok(admin, `GET ${secrets}`, `${E}/secrets`);
  await ok(admin, `GET ${secrets}/{key}`, `${E}/secrets/API_TOKEN?reason=run`);
  await ok(admin, `GET ${secrets}:export`, `${E}/secrets:export`);
  await ok(admin, `GET ${secrets}/{key}/versions`, `${E}/secrets/API_TOKEN/versions`);
  await ok(admin, `POST ${secrets}:rollback`, `${E}/secrets:rollback`, {
    method: "POST",
    body: { key: "API_TOKEN", to_version: 1, reason: "capture" },
  });

  const identities = (await ok(admin, "GET /api/v1/identities", "/identities")).body as {
    id: string;
    subject: string;
  }[];
  const reader_ = identities.find((identity) => identity.subject === "reader@example.com");
  if (reader_ === undefined) throw new Error("the seeded reader is missing");
  await ok(admin, "PATCH /api/v1/identities/{id}", `/identities/${reader_.id}`, {
    method: "PATCH",
    body: { display_name: "Captured reader" },
  });
  await ok(
    admin,
    "GET /api/v1/identities/{id}/effective-permissions",
    `/identities/${reader_.id}/effective-permissions`,
  );
  await ok(admin, "GET /api/v1/access/unknown-identities", "/access/unknown-identities");
  const grant = (
    await ok(admin, "POST /api/v1/grants", "/grants", {
      method: "POST",
      body: {
        scope_type: "environment",
        identity_id: reader_.id,
        role: "reader",
        project: "capture",
        environment: "production",
      },
    })
  ).body as { id: string };
  await ok(admin, "GET /api/v1/grants", "/grants");
  await ok(admin, "DELETE /api/v1/grants/{id}", `/grants/${grant.id}`, { method: "DELETE" });

  await ok(admin, "GET /api/v1/admin/keyring", "/admin/keyring");
  // The harness seeds a row sealed under a key this Worker does not hold, so a
  // rekey reaches it and refuses: a real 500 envelope, kept with the errors.
  await failing("rekey_unknown_kid", admin, "POST /api/v1/admin/rekey", "/admin/rekey", {
    method: "POST",
    body: { limit: 50 },
  });

  const created = (
    await ok(tokens, "POST /api/v1/service-tokens", "/service-tokens", {
      method: "POST",
      body: { name: "Capture", duration: "8760h" },
    })
  ).body as { token: { id: string } };
  const id = created.token.id;
  await ok(tokens, "GET /api/v1/service-tokens", "/service-tokens");
  await ok(tokens, "POST /api/v1/service-tokens/{id}/rotate", `/service-tokens/${id}/rotate`, {
    method: "POST",
    body: {},
  });
  await ok(tokens, "POST /api/v1/service-tokens/{id}/refresh", `/service-tokens/${id}/refresh`, {
    method: "POST",
  });
  await ok(tokens, "POST /api/v1/service-tokens/reconcile", "/service-tokens/reconcile", {
    method: "POST",
    body: { apply: false },
  });
  await ok(tokens, "DELETE /api/v1/service-tokens/{id}", `/service-tokens/${id}`, {
    method: "DELETE",
  });

  // What a client is refused with.
  await failing("unauthenticated", anonymous, "GET /api/v1/whoami", "/whoami");
  await failing("not_found", admin, "GET /api/v1/projects/{project}", "/projects/no-such-project");
  await failing("validation_failed", admin, "POST /api/v1/projects", "/projects", {
    method: "POST",
    body: { slug: "Not A Slug", name: "x" },
  });
  await failing("conflict", admin, "POST /api/v1/projects", "/projects", {
    method: "POST",
    body: { slug: "capture", name: "Capture" },
  });
  await failing("precondition_failed", admin, `POST ${secrets}:batch`, `${E}/secrets:batch`, {
    method: "POST",
    body: { mode: "merge", set: { X: "1" }, expected_rev: 999 },
  });
  await failing(
    "forbidden",
    reader,
    `POST ${secrets}:batch`,
    "/projects/atlas/environments/production/secrets:batch",
    {
      method: "POST",
      body: { mode: "merge", set: { X: "1" } },
    },
  );
  await failing(
    "service_tokens_unconfigured",
    admin,
    "GET /api/v1/service-tokens",
    "/service-tokens",
  );

  // The deletions last: everything above reads what they remove.
  await ok(admin, "DELETE /api/v1/projects/{project}/environments/{env}", E, { method: "DELETE" });
  await ok(admin, "DELETE /api/v1/projects/{project}", P, { method: "DELETE" });

  const instance = (whoami.body as { instance?: string }).instance;
  writeFileSync(OUT, `${JSON.stringify({ instance, routes, errors }, null, 2)}\n`);
  process.stdout.write(
    `captured ${String(Object.keys(routes).length)} routes and ${String(Object.keys(errors).length)} errors to ${OUT}\n`,
  );
} finally {
  await teardown();
}
