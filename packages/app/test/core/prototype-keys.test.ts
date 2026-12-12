/**
 * A key named like an `Object.prototype` member is an ordinary key.
 *
 * `__proto__`, `constructor` and `toString` are inside the key-name grammar
 * and are real environment variable names. A map of keys built on a plain
 * object loses `__proto__` -- assigning a string to it changes nothing -- and
 * reads `constructor` back as a function when it is absent. Every map from a
 * key to a value on the write, import and export paths is built so that each
 * of these round-trips.
 */

import { beforeEach, describe, expect, it } from "vitest";

import {
  exportSecrets,
  importSecrets,
  listSecrets,
  writeSecrets,
} from "../../src/lib/server/core/secrets.js";
import type { Keyring } from "../../src/lib/server/crypto/index.js";
import type { Database } from "../../src/lib/server/db/client.js";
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
const NAMES = ["__proto__", "constructor", "toString"];

let db: Database;
let keyring: Keyring;

beforeEach(async () => {
  db = await freshDatabase();
  keyring = await testKeyring();
  await seedGlobalAdmin(db, ADMIN);
  const projectId = await seedProject(db, "acme");
  await seedEnvironment(db, projectId, "prod");
});

function ctx() {
  return secretsContext(db, userActor(ADMIN), keyring);
}

async function stored(): Promise<[string, string][]> {
  const values = await exportSecrets(ctx(), "acme", "prod");
  return Object.keys(values)
    .sort()
    .map((key) => [key, Object.hasOwn(values, key) ? String(values[key]) : "(inherited)"]);
}

const EXPECTED: [string, string][] = [
  ["A", "y"],
  ["__proto__", "p"],
  ["constructor", "c"],
  ["toString", "t"],
];

describe("a key named like an Object.prototype member", () => {
  it("is stored by a JSON import, and exported", async () => {
    const result = await importSecrets(ctx(), "acme", "prod", {
      format: "json",
      mode: "merge",
      dry_run: false,
      content: '{"__proto__":"p","A":"y","constructor":"c","toString":"t"}',
    });
    expect(result.added.sort()).toEqual(["A", ...NAMES]);
    expect(await stored()).toEqual(EXPECTED);
  });

  it("is stored by a .env import, and exported", async () => {
    await importSecrets(ctx(), "acme", "prod", {
      format: "env",
      mode: "merge",
      dry_run: false,
      content: "__proto__=p\nA=y\nconstructor=c\ntoString=t\n",
    });
    expect(await stored()).toEqual(EXPECTED);
  });

  it("is stored by a batch whose set came from JSON", async () => {
    await writeSecrets(ctx(), "acme", "prod", {
      mode: "merge",
      set: JSON.parse('{"__proto__":"p","A":"y","constructor":"c","toString":"t"}') as Record<
        string,
        string
      >,
    });
    expect(await stored()).toEqual(EXPECTED);
    expect((await listSecrets(ctx(), "acme", "prod")).map((row) => row.key).sort()).toEqual([
      "A",
      ...NAMES,
    ]);
  });
});
