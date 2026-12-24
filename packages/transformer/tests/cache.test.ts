/**
 * Tests for TransformCache and DependencyGraph
 */

import { describe, it, expect, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  TransformCache,
  DependencyGraph,
  computeCacheConfigKey,
  hashContent,
} from "../src/cache.js";
import { parseTsConfig } from "../src/tsconfig-utils.js";
import { IdentityPositionMapper } from "../src/position-mapper.js";
import type { TransformResult } from "../src/pipeline.js";

function makeResult(code: string = "test"): TransformResult {
  return {
    original: code,
    code,
    sourceMap: null,
    mapper: new IdentityPositionMapper(),
    changed: false,
    diagnostics: [],
  };
}

describe("hashContent", () => {
  it("produces consistent hashes", () => {
    const hash1 = hashContent("test content");
    const hash2 = hashContent("test content");

    expect(hash1).toBe(hash2);
  });

  it("produces different hashes for different content", () => {
    const hash1 = hashContent("content A");
    const hash2 = hashContent("content B");

    expect(hash1).not.toBe(hash2);
  });

  it("produces reasonably short hashes", () => {
    const hash = hashContent("some test content");

    // Hash should be a reasonable length
    expect(hash.length).toBeLessThan(20);
    expect(hash.length).toBeGreaterThan(4);
  });
});

describe("computeCacheConfigKey", () => {
  it("follows a tsconfig's options, not its layout", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-cache-key-"));
    const keyFor = (tsconfig: string): string => {
      fs.writeFileSync(path.join(dir, "tsconfig.json"), tsconfig);
      const { options } = parseTsConfig(path.join(dir, "tsconfig.json"));
      return computeCacheConfigKey({ compilerOptions: options });
    };
    const key = keyFor(`{ "compilerOptions": { "strict": true } }`);
    // A JSDoc comment's node links back to its parent.
    expect(keyFor(`{\n  /** on */\n  "compilerOptions": { "strict": true }\n}`)).toBe(key);
    expect(keyFor(`{ "compilerOptions": { "strict": false } }`)).not.toBe(key);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("DependencyGraph", () => {
  let graph: DependencyGraph;

  beforeEach(() => {
    graph = new DependencyGraph();
  });

  it("tracks dependencies", () => {
    graph.setDependencies("a.ts", new Set(["b.ts", "c.ts"]));

    expect(graph.getDependencies("a.ts")).toEqual(new Set(["b.ts", "c.ts"]));
  });

  it("tracks dependents (reverse dependencies)", () => {
    graph.setDependencies("a.ts", new Set(["b.ts"]));
    graph.setDependencies("c.ts", new Set(["b.ts"]));

    expect(graph.getDependents("b.ts")).toEqual(new Set(["a.ts", "c.ts"]));
  });

  it("computes transitive dependents", () => {
    // a.ts → b.ts → c.ts
    graph.setDependencies("a.ts", new Set(["b.ts"]));
    graph.setDependencies("b.ts", new Set(["c.ts"]));

    // c.ts is depended on transitively by both a.ts and b.ts
    const dependents = graph.getTransitiveDependents("c.ts");

    expect(dependents).toContain("b.ts");
    expect(dependents).toContain("a.ts");
  });

  it("handles circular dependencies", () => {
    // a.ts ↔ b.ts
    graph.setDependencies("a.ts", new Set(["b.ts"]));
    graph.setDependencies("b.ts", new Set(["a.ts"]));

    // Should not infinite loop
    const dependentsOfA = graph.getTransitiveDependents("a.ts");
    const dependentsOfB = graph.getTransitiveDependents("b.ts");

    expect(dependentsOfA).toContain("b.ts");
    expect(dependentsOfB).toContain("a.ts");
  });

  it("updates dependencies correctly", () => {
    graph.setDependencies("a.ts", new Set(["b.ts", "c.ts"]));
    graph.setDependencies("a.ts", new Set(["d.ts"])); // Update

    // Old dependencies should be removed
    expect(graph.getDependents("b.ts")).not.toContain("a.ts");
    expect(graph.getDependents("c.ts")).not.toContain("a.ts");

    // New dependency should be tracked
    expect(graph.getDependents("d.ts")).toContain("a.ts");
  });

  it("removes file from graph", () => {
    graph.setDependencies("a.ts", new Set(["b.ts"]));
    graph.remove("a.ts");

    expect(graph.getDependencies("a.ts")).toEqual(new Set());
    expect(graph.getDependents("b.ts")).not.toContain("a.ts");
  });

  it("clears all dependencies", () => {
    graph.setDependencies("a.ts", new Set(["b.ts"]));
    graph.setDependencies("c.ts", new Set(["d.ts"]));

    graph.clear();

    expect(graph.getDependencies("a.ts")).toEqual(new Set());
    expect(graph.getDependents("b.ts")).toEqual(new Set());
  });
});

describe("TransformCache", () => {
  let cache: TransformCache;

  beforeEach(() => {
    cache = new TransformCache({ maxSize: 5 });
  });

  describe("preprocessed cache", () => {
    it("stores and retrieves preprocessed entries", () => {
      cache.setPreprocessed("test.ts", {
        code: "const x = 1;",
        map: null,
        contentHash: "hash123",
      });

      const entry = cache.getPreprocessed("test.ts");
      expect(entry).toBeDefined();
      expect(entry?.code).toBe("const x = 1;");
    });

    it("validates by content hash", () => {
      cache.setPreprocessed("test.ts", {
        code: "const x = 1;",
        map: null,
        contentHash: "hash123",
      });

      expect(cache.isPreprocessedValid("test.ts", "hash123")).toBe(true);
      expect(cache.isPreprocessedValid("test.ts", "different")).toBe(false);
    });
  });

  describe("transformed cache", () => {
    it("stores and retrieves transformed entries", () => {
      const result = makeResult("transformed code");

      cache.setTransformed("test.ts", {
        result,
        contentHash: "hash123",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });

      const entry = cache.getTransformed("test.ts");
      expect(entry).toBeDefined();
      expect(entry?.result.code).toBe("transformed code");
    });

    it("validates by content hash, dependencies and where the imports lead", () => {
      cache.setTransformed("test.ts", {
        result: makeResult(),
        contentHash: "hash123",
        dependencies: new Set(["dep.ts"]),
        dependencyHashes: new Map([["dep.ts", "dephash"]]),
        imports: [["test.ts", "./dep", "dep.ts"]],
      });

      const isValid = (contentHash: string, depHash: string, leadsTo: string | null) =>
        cache.isTransformedValid(
          "test.ts",
          contentHash,
          (dep) => (dep === "dep.ts" ? depHash : undefined),
          (file, specifier) => (file === "test.ts" && specifier === "./dep" ? leadsTo : null)
        );
      expect(isValid("hash123", "dephash", "dep.ts")).toBe(true);
      expect(isValid("different", "dephash", "dep.ts")).toBe(false);
      expect(isValid("hash123", "different", "dep.ts")).toBe(false);
      // The dependency is as it was, but the import leads to another file, or none.
      expect(isValid("hash123", "dephash", "dep/index.ts")).toBe(false);
      expect(isValid("hash123", "dephash", null)).toBe(false);
    });
  });

  describe("invalidation", () => {
    it("invalidates single file", () => {
      cache.setTransformed("test.ts", {
        result: makeResult(),
        contentHash: "hash",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });

      cache.invalidate("test.ts");

      expect(cache.getTransformed("test.ts")).toBeUndefined();
    });

    it("invalidates dependent files", () => {
      // a.ts depends on b.ts
      cache.setTransformed("a.ts", {
        result: makeResult(),
        contentHash: "hashA",
        dependencies: new Set(["b.ts"]),
        dependencyHashes: new Map([["b.ts", "hashB"]]),
        imports: [],
      });

      cache.setTransformed("b.ts", {
        result: makeResult(),
        contentHash: "hashB",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });

      // Invalidate b.ts
      cache.invalidate("b.ts");

      // a.ts should also be invalidated
      expect(cache.getTransformed("a.ts")).toBeUndefined();
      expect(cache.getTransformed("b.ts")).toBeUndefined();
    });
  });

  describe("LRU eviction", () => {
    it("evicts oldest entries when max size exceeded", () => {
      // Fill cache to capacity
      for (let i = 0; i < 5; i++) {
        cache.setTransformed(`file${i}.ts`, {
          result: makeResult(`code ${i}`),
          contentHash: `hash${i}`,
          dependencies: new Set(),
          dependencyHashes: new Map(),
          imports: [],
        });
      }

      // Add one more
      cache.setTransformed("file5.ts", {
        result: makeResult("code 5"),
        contentHash: "hash5",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });

      // Oldest entry should be evicted
      expect(cache.getTransformed("file0.ts")).toBeUndefined();

      // Newest should still exist
      expect(cache.getTransformed("file5.ts")).toBeDefined();
    });

    it("updates access order on get", () => {
      // Add entries
      cache.setTransformed("file0.ts", {
        result: makeResult(),
        contentHash: "hash0",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });
      cache.setTransformed("file1.ts", {
        result: makeResult(),
        contentHash: "hash1",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });
      cache.setTransformed("file2.ts", {
        result: makeResult(),
        contentHash: "hash2",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });

      // Access file0 to make it "recently used"
      cache.getTransformed("file0.ts");

      // Fill up to force eviction
      cache.setTransformed("file3.ts", {
        result: makeResult(),
        contentHash: "hash3",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });
      cache.setTransformed("file4.ts", {
        result: makeResult(),
        contentHash: "hash4",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });
      cache.setTransformed("file5.ts", {
        result: makeResult(),
        contentHash: "hash5",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });

      // file0 should still exist (was accessed recently)
      expect(cache.getTransformed("file0.ts")).toBeDefined();

      // file1 should be evicted (oldest unused)
      expect(cache.getTransformed("file1.ts")).toBeUndefined();
    });
  });

  describe("cache stats", () => {
    it("reports cache statistics", () => {
      cache.setPreprocessed("a.ts", {
        code: "code",
        map: null,
        contentHash: "hash",
      });
      cache.setTransformed("b.ts", {
        result: makeResult(),
        contentHash: "hash",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });

      const stats = cache.getStats();

      expect(stats.preprocessedCount).toBe(1);
      expect(stats.transformedCount).toBe(1);
      // accessOrderLength tracks preprocessed entries separately from transformed
      // so it should reflect transformed count
      expect(stats.accessOrderLength).toBeGreaterThanOrEqual(1);
    });
  });

  describe("clear", () => {
    it("clears all caches", () => {
      cache.setPreprocessed("a.ts", {
        code: "code",
        map: null,
        contentHash: "hash",
      });
      cache.setTransformed("b.ts", {
        result: makeResult(),
        contentHash: "hash",
        dependencies: new Set(),
        dependencyHashes: new Map(),
        imports: [],
      });

      cache.clear();

      expect(cache.getPreprocessed("a.ts")).toBeUndefined();
      expect(cache.getTransformed("b.ts")).toBeUndefined();
    });
  });
});
