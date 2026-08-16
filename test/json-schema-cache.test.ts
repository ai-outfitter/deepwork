import { beforeEach, describe, expect, it } from "vitest";

import {
  clearOutputJsonSchemaCacheForTests,
  compileOutputJsonSchema,
  outputJsonSchemaCacheSizeForTests,
} from "../src/workflows/json-schema.js";

beforeEach(() => {
  clearOutputJsonSchemaCacheForTests();
});

describe("output JSON Schema cache", () => {
  // Covers PI-REQ-002.6.11 by bounding repeated compilation of job-relative schemas.
  it("reuses recent validators and evicts the least recently used entry", () => {
    const firstSchema = { type: "string", title: "schema-0" };
    const firstValidator = compileOutputJsonSchema(firstSchema);

    for (let index = 1; index <= 128; index += 1) {
      compileOutputJsonSchema({ type: "string", title: `schema-${index}` });
    }

    expect(outputJsonSchemaCacheSizeForTests()).toBe(128);
    expect(compileOutputJsonSchema(firstSchema)).not.toBe(firstValidator);
    expect(outputJsonSchemaCacheSizeForTests()).toBe(128);

    const recentSchema = { type: "number", title: "recent" };
    const recentValidator = compileOutputJsonSchema(recentSchema);
    expect(compileOutputJsonSchema(recentSchema)).toBe(recentValidator);
    expect(outputJsonSchemaCacheSizeForTests()).toBe(128);
  });
});
