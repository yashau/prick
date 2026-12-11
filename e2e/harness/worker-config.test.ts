/**
 * The derived Worker configuration, without a build.
 *
 * `deriveWorkerConfig` is the one place the e2e Workers' configuration departs
 * from what `cf deploy` would upload, so what it changes -- and what it refuses
 * -- is pinned here rather than discovered as a puzzling e2e failure.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { ACCESS_AUD, ACCESS_TEAM } from "./constants";
import { databaseId, deriveWorkerConfig } from "./worker-config";

/** The shape `vite build` writes, trimmed to what matters here. */
function built(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "prick",
    compatibilityDate: "2026-08-01",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: false,
    previewUrls: false,
    env: {
      ASSETS: { type: "assets" },
      DB: { type: "d1", name: "prick", id: "00000000-0000-4000-8000-000000000000" },
      ACCESS_TEAM: { type: "text", value: "your-team" },
      ACCESS_AUD: { type: "text", value: "" },
      BOOTSTRAP_ADMINS: { type: "text", value: "" },
      REQUIRE_CTX_ACCESS: { type: "text", value: "false" },
      SECRET_MAX_BYTES: { type: "text", value: "65536" },
    },
    manifest: { type: "partial", mainModule: "index.js", modules: {} },
    ...overrides,
  };
}

const input = { certsUrl: "https://127.0.0.1:4443/cdn-cgi/access/certs" };

describe("the deployment guard", () => {
  test("refuses a build with workers.dev on", () => {
    assert.throws(
      () => deriveWorkerConfig(built({ workersDev: true }), input),
      /workersDev:false and previewUrls:false/,
    );
  });

  test("refuses a build with preview URLs on", () => {
    assert.throws(
      () => deriveWorkerConfig(built({ previewUrls: true }), input),
      /workersDev:false and previewUrls:false/,
    );
  });

  test("refuses a build that leaves either unset", () => {
    const { workersDev: _omitted, ...rest } = built();
    assert.throws(() => deriveWorkerConfig(rest, input), /workersDev:false/);
  });

  test("refuses something that is not a configuration object", () => {
    assert.throws(() => deriveWorkerConfig([], input), /not a JSON object/);
  });
});

describe("the derived configuration", () => {
  test("points Access at the harness and switches bootstrap off", () => {
    const { env } = deriveWorkerConfig(built(), input);

    assert.deepEqual(env?.["ACCESS_TEAM"], { type: "text", value: ACCESS_TEAM });
    assert.deepEqual(env?.["ACCESS_AUD"], { type: "text", value: ACCESS_AUD });
    assert.deepEqual(env?.["ACCESS_CERTS_URL"], { type: "text", value: input.certsUrl });
    assert.deepEqual(env?.["BOOTSTRAP_ADMINS"], { type: "text", value: "" });
    assert.deepEqual(env?.["REQUIRE_CTX_ACCESS"], { type: "text", value: "false" });
  });

  test("adds the service-token Worker's extra text bindings", () => {
    const { env } = deriveWorkerConfig(built(), {
      ...input,
      extraVars: { CF_ACCOUNT_ID: "acct", CF_API_BASE_URL: "http://127.0.0.1:9" },
    });

    assert.deepEqual(env?.["CF_ACCOUNT_ID"], { type: "text", value: "acct" });
    assert.deepEqual(env?.["CF_API_BASE_URL"], { type: "text", value: "http://127.0.0.1:9" });
  });

  test("leaves everything else exactly as built", () => {
    const original = built();
    const derived = deriveWorkerConfig(original, input);

    for (const key of ["name", "compatibilityDate", "compatibilityFlags", "manifest"]) {
      assert.deepEqual(derived[key], original[key], key);
    }
    const env = original["env"] as Record<string, unknown>;
    for (const name of ["ASSETS", "DB", "SECRET_MAX_BYTES"]) {
      assert.deepEqual(derived.env?.[name], env[name], name);
    }
  });

  test("does not modify the object it was given", () => {
    const original = built();
    const snapshot = structuredClone(original);
    deriveWorkerConfig(original, input);
    assert.deepEqual(original, snapshot);
  });

  test("declares each .dev.vars secret, so a local run fills it", () => {
    const { env } = deriveWorkerConfig(built(), {
      ...input,
      secretNames: ["MASTER_KEY", "CF_API_TOKEN"],
    });

    assert.deepEqual(env?.["MASTER_KEY"], { type: "secret" });
    assert.deepEqual(env?.["CF_API_TOKEN"], { type: "secret" });
  });

  test("refuses a secret that shadows a built binding", () => {
    assert.throws(
      () => deriveWorkerConfig(built(), { ...input, secretNames: ["DB"] }),
      /already binds DB/,
    );
  });

  test("refuses to turn a non-text binding into text", () => {
    const original = built();
    (original["env"] as Record<string, unknown>)["ACCESS_TEAM"] = { type: "secret" };
    assert.throws(() => deriveWorkerConfig(original, input), /binds ACCESS_TEAM as "secret"/);
  });
});

describe("the database id", () => {
  test("is read from the DB binding", () => {
    assert.equal(
      databaseId(deriveWorkerConfig(built(), input)),
      "00000000-0000-4000-8000-000000000000",
    );
  });

  test("is an error when there is no D1 binding named DB", () => {
    assert.throws(() => databaseId({ env: {} }), /no D1 binding named DB/);
  });
});
