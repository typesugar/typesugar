/**
 * Layer Graph Utilities Tests
 *
 * Tests for the shared dependency graph resolution used by both
 * layerMake<R>() (explicit wiring) and resolveLayer<R>() (implicit wiring).
 */
import { describe, it, expect } from "vitest";
import {
  resolveGraph,
  formatDebugTree,
  CircularDependencyError,
  type GraphResolution,
} from "../src/macros/layer-graph.js";
import type { LayerInfo } from "../src/macros/layer.js";

// ============================================================================
// Helpers
// ============================================================================

function makeLayer(name: string, provides: string, requires: string[] = []): LayerInfo {
  return {
    name,
    provides,
    requires,
    sourceFile: "test.ts",
    layerType: "effect",
  };
}

function makeLookup(layers: LayerInfo[]): (service: string) => LayerInfo[] {
  const byService = new Map<string, LayerInfo[]>();
  for (const l of layers) {
    const existing = byService.get(l.provides) ?? [];
    existing.push(l);
    byService.set(l.provides, existing);
  }
  return (s) => byService.get(s) ?? [];
}

// ============================================================================
// resolveGraph
// ============================================================================

describe("resolveGraph", () => {
  it("records a service with two candidate layers as ambiguous, picking neither", () => {
    const layers = [
      makeLayer("prodLive", "Database"),
      makeLayer("testLive", "Database"),
      makeLayer("userRepoLive", "UserRepo", ["Database"]),
    ];

    const resolution = resolveGraph(["UserRepo"], makeLookup(layers));

    expect(resolution.ambiguous).toEqual([
      { service: "Database", candidates: [layers[0], layers[1]] },
    ]);
    expect(resolution.missing).toEqual([]);
    expect(resolution.graph.has("Database")).toBe(false);
  });

  it("prefers the one candidate declared in the given file", () => {
    const dbLive = makeLayer("dbLive", "Database");
    dbLive.sourceFile = "prod.ts";
    const dbTest = makeLayer("dbTest", "Database");
    dbTest.sourceFile = "app.ts";

    const resolution = resolveGraph(
      ["Database"],
      makeLookup([dbLive, dbTest]),
      undefined,
      "app.ts"
    );

    expect(resolution.ambiguous).toEqual([]);
    expect(resolution.graph.get("Database")?.layer.name).toBe("dbTest");
  });

  it("should resolve simple graph", () => {
    const layers = [
      makeLayer("dbLive", "Database"),
      makeLayer("userRepoLive", "UserRepo", ["Database"]),
    ];

    const resolution = resolveGraph(["UserRepo"], makeLookup(layers));

    expect(resolution.missing).toEqual([]);
    expect(resolution.sorted).toContain("Database");
    expect(resolution.sorted).toContain("UserRepo");
    expect(resolution.graph.size).toBe(2);
  });

  it("should produce correct topological order", () => {
    const layers = [
      makeLayer("dbLive", "Database"),
      makeLayer("userRepoLive", "UserRepo", ["Database"]),
    ];

    const resolution = resolveGraph(["UserRepo"], makeLookup(layers));

    expect(resolution.sorted.indexOf("Database")).toBeLessThan(
      resolution.sorted.indexOf("UserRepo")
    );
  });

  it("should resolve transitive dependencies automatically", () => {
    const layers = [
      makeLayer("spoonLive", "Spoon"),
      makeLayer("chocolateLive", "Chocolate", ["Spoon"]),
      makeLayer("flourLive", "Flour", ["Spoon"]),
      makeLayer("cakeLive", "Cake", ["Chocolate", "Flour"]),
    ];

    // Only request Cake — should pull in Chocolate, Flour, Spoon transitively
    const resolution = resolveGraph(["Cake"], makeLookup(layers));

    expect(resolution.missing).toEqual([]);
    expect(resolution.graph.size).toBe(4);
    expect(resolution.sorted).toContain("Spoon");
    expect(resolution.sorted).toContain("Chocolate");
    expect(resolution.sorted).toContain("Flour");
    expect(resolution.sorted).toContain("Cake");
  });

  it("should maintain dependency ordering in diamond graph", () => {
    const layers = [
      makeLayer("spoonLive", "Spoon"),
      makeLayer("chocolateLive", "Chocolate", ["Spoon"]),
      makeLayer("flourLive", "Flour", ["Spoon"]),
      makeLayer("cakeLive", "Cake", ["Chocolate", "Flour"]),
    ];

    const resolution = resolveGraph(["Cake"], makeLookup(layers));
    const idx = (s: string) => resolution.sorted.indexOf(s);

    expect(idx("Spoon")).toBeLessThan(idx("Chocolate"));
    expect(idx("Spoon")).toBeLessThan(idx("Flour"));
    expect(idx("Chocolate")).toBeLessThan(idx("Cake"));
    expect(idx("Flour")).toBeLessThan(idx("Cake"));
  });

  it("should report missing dependencies", () => {
    const layers = [makeLayer("userRepoLive", "UserRepo", ["Database"])];

    const resolution = resolveGraph(["UserRepo"], makeLookup(layers));

    expect(resolution.missing).toContain("Database");
  });

  it("should detect unused layers", () => {
    const layers = [
      makeLayer("dbLive", "Database"),
      makeLayer("loggerLive", "Logger"),
      makeLayer("userRepoLive", "UserRepo", ["Database"]),
    ];

    const resolution = resolveGraph(["UserRepo"], makeLookup(layers), layers);

    expect(resolution.unused.map((l) => l.name)).toContain("loggerLive");
  });

  it("should throw on circular dependencies", () => {
    const layers = [makeLayer("aLive", "A", ["B"]), makeLayer("bLive", "B", ["A"])];

    expect(() => resolveGraph(["A"], makeLookup(layers))).toThrow(CircularDependencyError);
  });

  it("should throw CircularDependencyError with cycle path", () => {
    const layers = [
      makeLayer("aLive", "A", ["B"]),
      makeLayer("bLive", "B", ["C"]),
      makeLayer("cLive", "C", ["A"]),
    ];

    try {
      resolveGraph(["A"], makeLookup(layers));
      expect.fail("Should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(CircularDependencyError);
      const err = e as CircularDependencyError;
      expect(err.cycle).toEqual(["A", "B", "C", "A"]);
    }
  });

  it("reports one cycle without listing all of them, which grow exponentially", () => {
    // Listing them takes seconds for 11 layers, over the limit below. More would hang the run.
    const services = Array.from({ length: 11 }, (_, i) => `S${i}`);
    const layers = services.map((s) =>
      makeLayer(
        `${s}Live`,
        s,
        services.filter((other) => other !== s)
      )
    );

    expect(() => resolveGraph(["S0"], makeLookup(layers))).toThrow(CircularDependencyError);
  }, 1_000);

  it("records an ambiguous service once when it is asked for twice", () => {
    const layers = [makeLayer("prodLive", "Database"), makeLayer("testLive", "Database")];

    const { ambiguous } = resolveGraph(["Database", "Database"], makeLookup(layers));
    expect(ambiguous).toEqual([{ service: "Database", candidates: layers }]);
  });
});

// ============================================================================
// formatDebugTree
// ============================================================================

describe("formatDebugTree", () => {
  it("should format a simple tree", () => {
    const layers = [
      makeLayer("dbLive", "Database"),
      makeLayer("userRepoLive", "UserRepo", ["Database"]),
    ];

    const resolution = resolveGraph(["UserRepo"], makeLookup(layers));
    const tree = formatDebugTree(resolution);

    expect(tree).toContain("Layer Wiring Graph");
    expect(tree).toContain("userRepoLive");
    expect(tree).toContain("dbLive");
  });

  it("should format a diamond dependency tree", () => {
    const layers = [
      makeLayer("spoonLive", "Spoon"),
      makeLayer("chocolateLive", "Chocolate", ["Spoon"]),
      makeLayer("flourLive", "Flour", ["Spoon"]),
      makeLayer("cakeLive", "Cake", ["Chocolate", "Flour"]),
    ];

    const resolution = resolveGraph(["Cake"], makeLookup(layers));
    const tree = formatDebugTree(resolution);

    expect(tree).toContain("cakeLive");
    expect(tree).toContain("chocolateLive");
    expect(tree).toContain("flourLive");
    expect(tree).toContain("spoonLive");
  });

  it("should handle empty graph", () => {
    const resolution: GraphResolution = {
      sorted: [],
      missing: [],
      graph: new Map(),
      unused: [],
      ambiguous: [],
    };
    const tree = formatDebugTree(resolution);
    expect(tree).toContain("(empty)");
  });
});

// ============================================================================
// CircularDependencyError
// ============================================================================

describe("CircularDependencyError", () => {
  it("should store the cycle path", () => {
    const err = new CircularDependencyError(["A", "B", "C", "A"]);
    expect(err.cycle).toEqual(["A", "B", "C", "A"]);
    expect(err.message).toContain("A → B → C → A");
    expect(err.name).toBe("CircularDependencyError");
  });
});
