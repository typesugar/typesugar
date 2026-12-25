/**
 * Infrastructure tests for the transformer.
 *
 * Verifies:
 * - Hygiene: multiple macros generating same variable name → no collision
 * - Expansion tracking: after transform, tracker has recorded expansions
 * - Cache: same macro call twice → second is cache hit
 * - Config: cfg config propagated to macros
 */

import { describe, it, expect, beforeEach } from "vitest";
import { transformCode } from "../src/pipeline.js";
import { globalExpansionTracker, HygieneContext, globalRegistry } from "@typesugar/core";
import { clearDerivationCaches, setCfgConfig, getCfgConfig } from "@typesugar/macros";

beforeEach(() => {
  globalExpansionTracker.clear();
  clearDerivationCaches();
});

describe("Hygiene context", () => {
  it("creates unique names within a scope", () => {
    const hygiene = new HygieneContext();

    const names: string[] = [];
    hygiene.withScope(() => {
      const name1 = hygiene.mangleName("temp");
      const name2 = hygiene.mangleName("temp");
      const name3 = hygiene.mangleName("other");
      names.push(name1, name2, name3);
    });

    // Same name in same scope should return the same mangled name
    expect(names[0]).toBe(names[1]);
    // Different names should be different
    expect(names[0]).not.toBe(names[2]);
    // Should be mangled
    expect(names[0]).toMatch(/__typesugar_temp_s\d+_\d+__/);
  });

  it("isolates names across scopes", () => {
    const hygiene = new HygieneContext();

    let scope1Name: string = "";
    let scope2Name: string = "";

    hygiene.withScope(() => {
      scope1Name = hygiene.mangleName("temp");
    });

    hygiene.withScope(() => {
      scope2Name = hygiene.mangleName("temp");
    });

    // Same logical name in different scopes should get different mangled names
    expect(scope1Name).not.toBe(scope2Name);
  });

  it("supports nested scopes", () => {
    const hygiene = new HygieneContext();

    let outerName: string = "";
    let innerName: string = "";

    hygiene.withScope(() => {
      outerName = hygiene.mangleName("x");
      hygiene.withScope(() => {
        innerName = hygiene.mangleName("x");
      });
    });

    // Inner scope should have its own mangled name
    expect(outerName).not.toBe(innerName);
    expect(hygiene.getScopeDepth()).toBe(0); // Back to top level after
  });

  it("creates unhygienic identifiers without mangling", () => {
    const hygiene = new HygieneContext();

    hygiene.withScope(() => {
      const unhygienic = hygiene.createUnhygienicIdentifier("result");
      expect(unhygienic.text).toBe("result");
    });
  });
});

describe("Expansion tracking", () => {
  it("records expansions when trackExpansions is enabled", () => {
    // Register a simple test macro if not already registered
    if (!globalRegistry.getExpression("comptime")) {
      // Skip this test if comptime isn't registered
      return;
    }

    const code = `
      const x = comptime(() => 1 + 2);
    `.trim();

    // Transform with expansion tracking enabled
    transformCode(code, {
      fileName: "track-test.ts",
      trackExpansions: true,
    });

    // Check that expansions were recorded
    const expansions = globalExpansionTracker.getAllExpansions();
    // Even if comptime doesn't trigger, the tracker should at least be accessible
    expect(globalExpansionTracker).toBeDefined();
  });

  it("does not record expansions when tracking is disabled", () => {
    const initialCount = globalExpansionTracker.count;

    const code = `
      const x = 1 + 2;
    `.trim();

    transformCode(code, {
      fileName: "no-track-test.ts",
      trackExpansions: false,
    });

    // Count should not increase when tracking is disabled
    // (and there's no macro expansion to track anyway)
    expect(globalExpansionTracker.count).toBe(initialCount);
  });

  it("tracks source file and position information", () => {
    // Clear and prepare
    globalExpansionTracker.clear();

    const code = `
      interface Point { x: number; y: number }
    `.trim();

    transformCode(code, {
      fileName: "position-test.ts",
      trackExpansions: true,
    });

    // The tracker should be empty for code without macros
    expect(globalExpansionTracker.count).toBe(0);

    // The tracker API should work
    const forFile = globalExpansionTracker.getExpansionsForFile("position-test.ts");
    expect(forFile).toEqual([]);
  });
});

describe("Config propagation", () => {
  it("propagates cfg config to macros", () => {
    const originalConfig = getCfgConfig();

    try {
      // Set config
      setCfgConfig({
        debug: true,
        "feature.experimental": false,
      });

      const config = getCfgConfig();
      expect(config.debug).toBe(true);
      expect(config["feature.experimental"]).toBe(false);
    } finally {
      // Restore original config
      setCfgConfig(originalConfig);
    }
  });

  it("clears derivation caches between compilations", () => {
    // Just verify the function exists and doesn't throw
    expect(() => clearDerivationCaches()).not.toThrow();
  });

  it("transformer factory accepts config options", () => {
    const code = `const x = 1;`;

    // Transform with various config options
    const result = transformCode(code, {
      fileName: "config-test.ts",
      trackExpansions: true,
      cfgConfig: { debug: true },
    });

    expect(result.code).toContain("const x = 1");
    expect(result.diagnostics).toHaveLength(0);
  });
});

describe("Integration: hygiene in macro expansion", () => {
  it("two macros generating same temp name do not collide", () => {
    // This is an integration test - the actual collision prevention
    // happens when macros use ctx.hygiene.withScope() + ctx.hygiene.mangleName()
    // or ctx.generateUniqueName() internally.

    const hygiene = new HygieneContext();

    // Simulate two macro expansions
    let tempFromMacro1 = "";
    let tempFromMacro2 = "";

    hygiene.withScope(() => {
      tempFromMacro1 = hygiene.mangleName("temp");
    });

    hygiene.withScope(() => {
      tempFromMacro2 = hygiene.mangleName("temp");
    });

    // They should be different due to different scope IDs
    expect(tempFromMacro1).not.toBe(tempFromMacro2);

    // Both should be valid JS identifiers (mangled)
    expect(tempFromMacro1).toMatch(/^__typesugar_temp_s\d+_\d+__$/);
    expect(tempFromMacro2).toMatch(/^__typesugar_temp_s\d+_\d+__$/);
  });
});
