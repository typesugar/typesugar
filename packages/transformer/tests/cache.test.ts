/**
 * Tests for TransformCache and DependencyGraph
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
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
import type { CurrentState, ResultRecord } from "../src/result-record.js";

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

  it("keeps one function that tells any two texts apart, loaded in time or not", async () => {
    vi.resetModules();
    const { hashContent, initHasher } = await import("../src/cache.js");
    const before = hashContent("Aa");
    expect(hashContent("BB")).not.toBe(before); // of one length, and the same to a 31-based hash
    await initHasher();
    expect(hashContent("Aa")).toBe(before);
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

const record = (contentHash: string, more: Partial<ResultRecord> = {}): ResultRecord => ({
  contentHash,
  key: "key",
  dependencies: {},
  imports: [],
  forAll: "globals",
  installed: "lists",
  answers: [],
  notCacheable: [],
  ...more,
});

describe("TransformCache", () => {
  let cache: TransformCache;

  beforeEach(() => {
    cache = new TransformCache({ maxSize: 5 });
  });

  describe("transformed cache", () => {
    it("stores and retrieves transformed entries", () => {
      const result = makeResult("transformed code");

      cache.setTransformed("test.ts", {
        result,
        record: record("hash123"),
      });

      const entry = cache.getTransformed("test.ts");
      expect(entry).toBeDefined();
      expect(entry?.result.code).toBe("transformed code");
    });

    it("holds while the text, the key, the dependencies, the imports, the project and the answers do", () => {
      const others = { forAll: "globals", installed: "lists", texts: "texts", imports: "imports" };
      const now = (change: Partial<CurrentState> = {}): CurrentState => ({
        key: "key",
        hashOf: (dep) => (dep === "dep.ts" ? "dephash" : undefined),
        leadsTo: (file, specifier) =>
          file === "test.ts" && specifier === "./dep" ? "dep.ts" : null,
        project: () => others,
        answer: () => "answer",
        ...change,
      });
      const entry = {
        result: makeResult(),
        record: record("hash123", {
          dependencies: { "dep.ts": "dephash" },
          imports: [["test.ts", "./dep", "dep.ts", undefined]],
          answers: [["env", "HOME", "answer"]],
        }),
      };
      cache.setTransformed("test.ts", entry);
      const holds = (change?: Partial<CurrentState>, contentHash = "hash123") =>
        cache.holds("test.ts", contentHash, now(change));

      expect(holds()).toBe(true);
      expect(holds({}, "different")).toBe(false);
      expect(holds({ key: "different" })).toBe(false);
      expect(holds({ hashOf: () => "different" })).toBe(false);
      // The dependency is as it was, but the import leads to another file, or none.
      expect(holds({ leadsTo: () => "dep/index.ts" })).toBe(false);
      expect(holds({ leadsTo: () => null })).toBe(false);
      expect(holds({ answer: () => "different" })).toBe(false);
      expect(holds({ project: () => ({ ...others, forAll: "more" }) })).toBe(false);
      expect(holds({ project: () => ({ ...others, installed: "more" }) })).toBe(false);
      // Another text of some file matters only to what looked at all of them.
      const edited = { project: () => ({ ...others, texts: "different" }) };
      expect(holds(edited)).toBe(true);
      cache.setTransformed("test.ts", {
        ...entry,
        record: { ...entry.record, projectTexts: "texts" },
      });
      expect(holds()).toBe(true);
      expect(holds(edited)).toBe(false);
      // Only what they import matters to what looked at nothing else of them.
      cache.setTransformed("test.ts", {
        ...entry,
        record: { ...entry.record, projectImports: "imports" },
      });
      expect(holds(edited)).toBe(true);
      expect(holds({ project: () => ({ ...others, imports: "different" }) })).toBe(false);
    });
  });

  describe("invalidation", () => {
    it("invalidates single file", () => {
      cache.setTransformed("test.ts", {
        result: makeResult(),
        record: record("hash"),
      });

      cache.invalidate("test.ts");

      expect(cache.getTransformed("test.ts")).toBeUndefined();
    });

    it("invalidates dependent files", () => {
      // a.ts depends on b.ts
      cache.setTransformed("a.ts", {
        result: makeResult(),
        record: record("hashA", { dependencies: { "b.ts": "hashB" } }),
      });

      cache.setTransformed("b.ts", {
        result: makeResult(),
        record: record("hashB"),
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
          record: record(`hash${i}`),
        });
      }

      // Add one more
      cache.setTransformed("file5.ts", {
        result: makeResult("code 5"),
        record: record("hash5"),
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
        record: record("hash0"),
      });
      cache.setTransformed("file1.ts", {
        result: makeResult(),
        record: record("hash1"),
      });
      cache.setTransformed("file2.ts", {
        result: makeResult(),
        record: record("hash2"),
      });

      // Access file0 to make it "recently used"
      cache.getTransformed("file0.ts");

      // Fill up to force eviction
      cache.setTransformed("file3.ts", {
        result: makeResult(),
        record: record("hash3"),
      });
      cache.setTransformed("file4.ts", {
        result: makeResult(),
        record: record("hash4"),
      });
      cache.setTransformed("file5.ts", {
        result: makeResult(),
        record: record("hash5"),
      });

      // file0 should still exist (was accessed recently)
      expect(cache.getTransformed("file0.ts")).toBeDefined();

      // file1 should be evicted (oldest unused)
      expect(cache.getTransformed("file1.ts")).toBeUndefined();
    });
  });

  describe("cache stats", () => {
    it("reports cache statistics", () => {
      cache.setTransformed("b.ts", {
        result: makeResult(),
        record: record("hash"),
      });

      const stats = cache.getStats();

      expect(stats.transformedCount).toBe(1);
      expect(stats.accessOrderLength).toBeGreaterThanOrEqual(1);
    });
  });

  describe("clear", () => {
    it("clears all caches", () => {
      cache.setTransformed("b.ts", {
        result: makeResult(),
        record: record("hash"),
      });

      cache.clear();

      expect(cache.getTransformed("b.ts")).toBeUndefined();
    });
  });
});
