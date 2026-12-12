/**
 * The transport half of `test/core/prototype-keys.test.ts`.
 *
 * `constructor` and `toString` keys in a JSON body reach the write path and
 * come back out of an export. `__proto__` cannot cross a JSON body at all:
 * zod (4.6.7) strips an own `__proto__` key from every object and record it
 * parses, on purpose, so a batch naming it would answer 200 with the key
 * silently gone. Such a body is refused instead, by path, and the refusal
 * points at `:import`, whose content this server parses itself and which keeps
 * the key.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { seedEnvironment, seedProject } from "../auth/fixtures.js";
import { apiHarness, type ApiHarness } from "./harness.js";

let api: ApiHarness;
let token: string;

beforeEach(async () => {
  api = await apiHarness();
  const projectId = await seedProject(api.db, "acme");
  await seedEnvironment(api.db, projectId, "prod");
  token = await api.ownerToken();
});

const SECRETS = "/api/v1/p/acme/e/prod/secrets";

// Written by hand: `JSON.stringify` of an object literal would not carry an
// own `__proto__` key in the first place.
async function postRaw(path: string, raw: string): Promise<Response> {
  return api.fetch(`${SECRETS}${path}`, {
    method: "POST",
    token,
    headers: { "Content-Type": "application/json" },
    body: raw,
  });
}

async function exported(): Promise<Record<string, string>> {
  return JSON.parse(await (await api.fetch(`${SECRETS}:export`, { token })).text()) as Record<
    string,
    string
  >;
}

describe("a key named like an Object.prototype member", () => {
  it("round-trips through a batch and an export when it is constructor or toString", async () => {
    const response = await postRaw(
      ":batch",
      '{"mode":"merge","set":{"A":"y","constructor":"c","toString":"t"}}',
    );
    expect(response.status).toBe(200);
    const values = await exported();
    expect(Object.keys(values).sort()).toEqual(["A", "constructor", "toString"]);
    expect(values["constructor"]).toBe("c");
  });

  it("refuses __proto__ in a JSON body by path, rather than dropping it", async () => {
    const response = await postRaw(":batch", '{"mode":"merge","set":{"__proto__":"p","A":"y"}}');
    expect(response.status).toBe(422);
    const text = await response.text();
    const envelope = JSON.parse(text) as { code: string; issues: { path: string }[]; hint: string };
    expect(envelope.code).toBe("VALIDATION_FAILED");
    expect(envelope.issues.map((issue) => issue.path)).toEqual(["set.__proto__"]);
    expect(envelope.hint).toContain(":import");
    expect(text).not.toContain('"p"');
    expect(await exported()).toEqual({});
  });

  it("stores __proto__ through an import, and exports it", async () => {
    const response = await api.fetch(`${SECRETS}:import`, {
      method: "POST",
      token,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "json",
        mode: "merge",
        content: '{"__proto__":"p","A":"y"}',
      }),
    });
    expect(response.status).toBe(200);
    const values = await exported();
    expect(Object.keys(values).sort()).toEqual(["A", "__proto__"]);
    expect(Object.hasOwn(values, "__proto__") && values["__proto__"]).toBe("p");
  });
});
