/**
 * @typesugar/contracts-refined is deprecated: it re-exports
 * @typesugar/contracts/refined (tested in
 * packages/contracts/tests/refined-subpath.test.ts).
 */
import { describe, it, expect } from "vitest";
import * as shim from "../src/index.js";
import * as refined from "@typesugar/contracts/refined";

describe("@typesugar/contracts-refined (deprecated)", () => {
  it("re-exports every runtime export of @typesugar/contracts/refined", () => {
    expect(Object.keys(shim).sort()).toEqual(Object.keys(refined).sort());
    for (const [name, value] of Object.entries(refined)) {
      expect((shim as Record<string, unknown>)[name], name).toBe(value);
    }
  });
});
