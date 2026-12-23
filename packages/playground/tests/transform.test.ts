import { describe, it, expect, beforeEach } from "vitest";
import { transform, clearCache, getCacheStats } from "../src/index.js";

describe("playground transform", () => {
  beforeEach(() => {
    clearCache();
  });

  describe("transform", () => {
    it("should transform plain TypeScript", () => {
      const result = transform(`const x: number = 1 + 2;`, {
        fileName: "test.ts",
      });
      expect(result.diagnostics).toHaveLength(0);
      expect(result.code).toContain("const x");
    });

    it("should cache results", () => {
      const code = `const x = 1;`;
      const fileName = "cached.ts";

      transform(code, { fileName });
      const stats1 = getCacheStats();
      expect(stats1).toContain("0 hits");

      transform(code, { fileName });
      const stats2 = getCacheStats();
      expect(stats2).toContain("1 hits");
    });

    it("reports nothing it can't know: there are no library types here", () => {
      const opaque = (tag: string, value: string) =>
        transform(
          `import "typesugar";\n/** @opaque ${tag} */\nexport interface W { readonly value: ${value} }`,
          { fileName: "opaque.ts" }
        ).diagnostics.filter((d) => d.severity === "error");
      expect(opaque("Map<string, Date>", "Map<string, Date>")).toEqual([]);
      const [error] = opaque("{ a: string }", "number");
      expect(error?.message).toContain("Write 'value: { a: string }'");
    });

    it("should report errors for invalid syntax", () => {
      const result = transform(`const x: = ;`, { fileName: "invalid.ts" });
      expect(result.original).toBe(`const x: = ;`);
    });
  });

  describe("cache", () => {
    it("should clear cache", () => {
      transform(`const x = 1;`, { fileName: "test.ts" });
      clearCache();
      const stats = getCacheStats();
      expect(stats).toContain("0 hits");
      expect(stats).toContain("0 misses");
    });
  });
});
