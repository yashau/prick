import { describe, expect, it } from "vitest";

import { toDotenv, toJson } from "../../src/lib/client/dotenv.js";

/** An export as the browser receives it: parsed JSON, `__proto__` an own key. */
const EXPORT = JSON.parse('{"__proto__":"p","A":"y","constructor":"c","toString":"t"}') as Record<
  string,
  string
>;

describe("the browser's export renderers", () => {
  it("keep a key named like an Object.prototype member in JSON", () => {
    const parsed = JSON.parse(toJson(EXPORT)) as Record<string, string>;
    expect(Object.keys(parsed)).toEqual(["A", "__proto__", "constructor", "toString"]);
    expect(Object.hasOwn(parsed, "__proto__") && parsed["__proto__"]).toBe("p");
  });

  it("keep it in .env", () => {
    expect(toDotenv(EXPORT)).toBe('A="y"\n__proto__="p"\nconstructor="c"\ntoString="t"\n');
  });
});
