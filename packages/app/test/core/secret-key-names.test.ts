/**
 * Every key a write stores is a key-name-grammar key, whichever path it came
 * in by -- and a key an older release stored outside it can still be removed.
 *
 * Releases up to app-v2026.1119.0 stored the keys of a JSON import without
 * checking them, so a production database can hold `API-KEY` or `A;id;B`. The
 * CLI refuses to render such a key (a `.env` or `eval` of it is broken or worse)
 * and the per-key routes refuse the name, so the one way out is a batch
 * `delete` naming the key exactly as it is stored.
 */

import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { getEnvironment } from "../../src/lib/server/core/environments.js";
import { exportSecrets, importSecrets, writeSecrets } from "../../src/lib/server/core/secrets.js";
import { listSecrets } from "../../src/lib/server/core/secrets.js";
import { encryptSecretValue, type Keyring } from "../../src/lib/server/crypto/index.js";
import type { Database } from "../../src/lib/server/db/client.js";
import { auditLog, secrets, secretVersions } from "../../src/lib/server/db/schema.js";
import { rejectsWith } from "../auth/rejects.js";
import {
  freshDatabase,
  secretsContext,
  seedEnvironment,
  seedGlobalAdmin,
  seedProject,
  testKeyring,
  userActor,
} from "./fixtures.js";

const ADMIN = "admin@example.com";

let db: Database;
let keyring: Keyring;
let environmentId: string;

beforeEach(async () => {
  db = await freshDatabase();
  keyring = await testKeyring();
  await seedGlobalAdmin(db, ADMIN);
  const projectId = await seedProject(db, "acme");
  environmentId = await seedEnvironment(db, projectId, "prod");
});

function ctx() {
  return secretsContext(db, userActor(ADMIN), keyring);
}

/**
 * Stores `key` the way an older release's JSON import did: a real, decryptable
 * row whose name breaks the grammar. Written as a valid key and renamed in
 * place, re-sealed under the new name so its AAD matches.
 */
async function storeAsAnOlderReleaseDid(key: string, value: string): Promise<void> {
  await writeSecrets(ctx(), "acme", "prod", { mode: "merge", set: { PLACEHOLDER: value } });
  const ciphertext = await encryptSecretValue({
    ringKey: keyring.active,
    environmentId,
    key,
    version: 1,
    plaintext: value,
  });
  await db
    .update(secretVersions)
    .set({ key, ciphertext })
    .where(
      and(eq(secretVersions.environmentId, environmentId), eq(secretVersions.key, "PLACEHOLDER")),
    );
  await db
    .update(secrets)
    .set({ key })
    .where(and(eq(secrets.environmentId, environmentId), eq(secrets.key, "PLACEHOLDER")));
}

describe("a JSON import", () => {
  for (const dryRun of [false, true]) {
    it(`refuses every key outside the grammar, naming each and no value (dry_run ${String(dryRun)})`, async () => {
      await writeSecrets(ctx(), "acme", "prod", { mode: "merge", set: { KEPT: "stored-value" } });
      const before = (await getEnvironment(ctx(), "acme", "prod")).rev;

      const error = await rejectsWith(
        () =>
          importSecrets(ctx(), "acme", "prod", {
            format: "json",
            mode: "merge",
            dry_run: dryRun,
            content: JSON.stringify({
              GOOD: "incoming-good",
              "API-KEY": "incoming-dash",
              "A;id;B": "incoming-semicolon",
              "1LEADING": "incoming-digit",
            }),
          }),
        "VALIDATION_FAILED",
      );

      for (const key of ["API-KEY", "A;id;B", "1LEADING"]) expect(error.message).toContain(key);
      expect(error.message).not.toContain("GOOD");
      for (const value of ["incoming-good", "incoming-dash", "incoming-semicolon"]) {
        expect(error.message).not.toContain(value);
      }

      // All or nothing: not even the valid key was written.
      expect(await exportSecrets(ctx(), "acme", "prod")).toEqual({ KEPT: "stored-value" });
      expect((await getEnvironment(ctx(), "acme", "prod")).rev).toBe(before);
    });
  }

  it("refuses a key longer than the limit, as the .env import does", async () => {
    await rejectsWith(
      () =>
        importSecrets(ctx(), "acme", "prod", {
          format: "json",
          mode: "merge",
          dry_run: false,
          content: JSON.stringify({ ["K".repeat(257)]: "v" }),
        }),
      "VALIDATION_FAILED",
    );
  });

  it("still imports keys inside the grammar", async () => {
    const result = await importSecrets(ctx(), "acme", "prod", {
      format: "json",
      mode: "merge",
      dry_run: false,
      content: JSON.stringify({ API_KEY: "v", _private: "w" }),
    });
    expect(result.added.sort()).toEqual(["API_KEY", "_private"]);
  });
});

describe("a write in core", () => {
  it("refuses a key outside the grammar whichever transport sent it", async () => {
    await rejectsWith(
      () => writeSecrets(ctx(), "acme", "prod", { mode: "merge", set: { "A B": "v" } }),
      "VALIDATION_FAILED",
    );
    expect(await exportSecrets(ctx(), "acme", "prod")).toEqual({});
  });
});

describe("a key an older release stored outside the grammar", () => {
  it("is deleted by a batch naming it exactly, audited in the same write", async () => {
    await storeAsAnOlderReleaseDid("API-KEY", "legacy-value");
    await writeSecrets(ctx(), "acme", "prod", { mode: "merge", set: { KEPT: "kept-value" } });

    const result = await writeSecrets(ctx(), "acme", "prod", {
      mode: "merge",
      delete: ["API-KEY"],
    });

    expect(result.removed).toEqual(["API-KEY"]);
    expect((await listSecrets(ctx(), "acme", "prod")).map((row) => row.key)).toEqual(["KEPT"]);
    const audit = (await db.select().from(auditLog)).filter((row) => row.action === "secret.write");
    expect(JSON.parse(audit.at(-1)?.detail ?? "{}")).toMatchObject({ removed: ["API-KEY"] });
  });

  it("is matched exactly: another spelling deletes nothing and is refused", async () => {
    await storeAsAnOlderReleaseDid("API-KEY", "legacy-value");

    for (const near of ["api-key", "API-KEY ", "API_KEY-"]) {
      const error = await rejectsWith(
        () => writeSecrets(ctx(), "acme", "prod", { mode: "merge", delete: [near] }),
        "VALIDATION_FAILED",
      );
      expect(error.message).toContain("not stored");
    }
    expect((await listSecrets(ctx(), "acme", "prod")).map((row) => row.key)).toEqual(["API-KEY"]);
  });

  it("cannot be written again, only removed", async () => {
    await storeAsAnOlderReleaseDid("API-KEY", "legacy-value");
    await rejectsWith(
      () => writeSecrets(ctx(), "acme", "prod", { mode: "merge", set: { "API-KEY": "new" } }),
      "VALIDATION_FAILED",
    );
  });
});
