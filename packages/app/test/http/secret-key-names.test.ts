/**
 * The transport half of `test/core/secret-key-names.test.ts`: a JSON import
 * with a key outside the grammar is a 422 naming the keys, and a batch may
 * `delete` a key an older release stored outside it -- that name, exactly, and
 * nothing else the grammar refuses.
 */

import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { secrets, secretVersions } from "../../src/lib/server/db/schema.js";
import { seedEnvironment, seedProject } from "../auth/fixtures.js";
import { apiHarness, body, type ApiHarness } from "./harness.js";

let api: ApiHarness;
let token: string;
let environmentId: string;

beforeEach(async () => {
  api = await apiHarness();
  const projectId = await seedProject(api.db, "acme");
  environmentId = await seedEnvironment(api.db, projectId, "prod");
  token = await api.ownerToken();
});

const SECRETS = "/api/v1/p/acme/e/prod/secrets";

async function post(path: string, payload: unknown): Promise<Response> {
  return api.fetch(`${SECRETS}${path}`, { method: "POST", token, ...body(payload) });
}

/** Renames a stored key in place, the shape an older release's import left. */
async function renameStored(from: string, to: string): Promise<void> {
  for (const table of [secrets, secretVersions]) {
    await api.db
      .update(table)
      .set({ key: to })
      .where(and(eq(table.environmentId, environmentId), eq(table.key, from)));
  }
}

async function keys(): Promise<string[]> {
  const listed = (await (await api.fetch(SECRETS, { token })).json()) as { key: string }[];
  return listed.map((row) => row.key);
}

describe("a JSON import", () => {
  it("is a 422 naming every key outside the grammar, and writes nothing", async () => {
    const response = await post(":import", {
      format: "json",
      mode: "merge",
      dry_run: false,
      content: JSON.stringify({
        GOOD: "value-one",
        "API-KEY": "value-two",
        "A;id;B": "value-three",
      }),
    });

    expect(response.status).toBe(422);
    const text = await response.text();
    const envelope = JSON.parse(text) as { code: string; message: string };
    expect(envelope.code).toBe("VALIDATION_FAILED");
    expect(envelope.message).toContain("API-KEY");
    expect(envelope.message).toContain("A;id;B");
    for (const value of ["value-one", "value-two", "value-three"])
      expect(text).not.toContain(value);
    expect(await keys()).toEqual([]);
  });
});

describe("a batch delete", () => {
  it("removes a key an older release stored outside the grammar, named exactly", async () => {
    await post(":batch", { mode: "merge", set: { PLACEHOLDER: "x", KEPT: "y" } });
    await renameStored("PLACEHOLDER", "API-KEY");

    const response = await post(":batch", { mode: "merge", delete: ["API-KEY"] });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ removed: ["API-KEY"] });
    expect(await keys()).toEqual(["KEPT"]);
  });

  it("refuses a name outside the grammar that is not stored", async () => {
    const response = await post(":batch", { mode: "merge", delete: ["NOT-STORED"] });
    expect(response.status).toBe(422);
    expect(((await response.json()) as { message: string }).message).toContain("NOT-STORED");
  });

  it("still refuses such a name in set", async () => {
    const response = await post(":batch", { mode: "merge", set: { "API-KEY": "x" } });
    expect(response.status).toBe(422);
  });

  it("still deletes an absent valid key as a no-op", async () => {
    const response = await post(":batch", { mode: "merge", delete: ["ABSENT"] });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ removed: [] });
  });
});
