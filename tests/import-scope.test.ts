/**
 * Tests for import-scoped macro resolution
 *
 * Verifies that macros with a `module` field are only activated when
 * the user imports the placeholder from the declared module (or a
 * re-export barrel).
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  createRegistry,
  defineExpressionMacro,
  defineAttributeMacro,
  defineTaggedTemplateMacro,
  defineTypeMacro,
} from "@typesugar/core";
import type { MacroRegistry } from "@typesugar/core";

describe("Import-scoped macro resolution - Registry", () => {
  let registry: MacroRegistry;

  beforeEach(() => {
    registry = createRegistry();
  });

  describe("module-scoped registration", () => {
    it("should index macros by module+exportName", () => {
      const macro = defineExpressionMacro({
        name: "comptime",
        module: "typesugar",
        expand: (_ctx, callExpr) => callExpr,
      });

      registry.register(macro);

      const byModule = registry.getByModuleExport("typesugar", "comptime");
      expect(byModule).toBeDefined();
      expect(byModule?.name).toBe("comptime");
    });

    it("should return undefined for wrong export name", () => {
      const macro = defineExpressionMacro({
        name: "comptime",
        module: "typesugar",
        expand: (_ctx, callExpr) => callExpr,
      });

      registry.register(macro);

      const result = registry.getByModuleExport("typesugar", "wrongName");
      expect(result).toBeUndefined();
    });
  });

  describe("isImportScoped", () => {
    it("should return false for non-existent macros", () => {
      expect(registry.isImportScoped("nonExistent", "expression")).toBe(false);
    });

    it("should work for all macro kinds", () => {
      const expr = defineExpressionMacro({
        name: "scopedExpr",
        module: "typesugar",
        expand: (_ctx, callExpr) => callExpr,
      });

      const attr = defineAttributeMacro({
        name: "scopedAttr",
        module: "typesugar",
        validTargets: ["class"],
        expand: (_ctx, _decorator, target) => target,
      });

      const tagged = defineTaggedTemplateMacro({
        name: "scopedTag",
        module: "typesugar",
        expand: (_ctx, node) => node.tag,
      });

      const typeMacro = defineTypeMacro({
        name: "ScopedType",
        module: "typesugar",
        expand: (_ctx, typeRef) => typeRef,
      });

      registry.register(expr);
      registry.register(attr);
      registry.register(tagged);
      registry.register(typeMacro);

      expect(registry.isImportScoped("scopedExpr", "expression")).toBe(true);
      expect(registry.isImportScoped("scopedAttr", "attribute")).toBe(true);
      expect(registry.isImportScoped("scopedTag", "tagged-template")).toBe(true);
      expect(registry.isImportScoped("ScopedType", "type")).toBe(true);
    });
  });
});

describe("Module matching - umbrella ↔ sub-package", () => {
  it("should expand macros with module 'typesugar' when imported from @typesugar/* sub-package", async () => {
    const { transformCode } = await import("@typesugar/transformer");

    const code = `
import { comptime } from "typesugar";
const buildTime = comptime(new Date().toISOString());
    `.trim();

    const result = transformCode(code, { fileName: "sub-pkg-import.ts" });
    expect(result.code).not.toContain("comptime(");
    expect(result.code).toContain("const buildTime =");
  });

  it("should expand macros with module 'typesugar' when imported from 'typesugar' umbrella", async () => {
    const { transformCode } = await import("@typesugar/transformer");

    const code = `
import { comptime } from "typesugar";
const x = comptime(() => 2 + 3);
    `.trim();

    const result = transformCode(code, { fileName: "umbrella-import.ts" });
    expect(result.code).not.toContain("comptime(");
    expect(result.code).toContain("const x = 5");
  });

  it("should NOT expand macros when imported from an unrelated package", async () => {
    const { transformCode } = await import("@typesugar/transformer");

    const code = `
import { comptime } from "some-other-package";
const x = comptime(() => 1 + 1);
    `.trim();

    const result = transformCode(code, { fileName: "wrong-pkg-import.ts" });
    expect(result.code).toContain("comptime(");
  });
});

describe("Built-in macros have module field", () => {
  // Verify that all built-in macros from the typesugar package
  // declare their module for import-scoped resolution

  it("should have module set on all core expression macros", async () => {
    // Import the macros to trigger registration
    const {
      comptimeMacro,
      pipeMacro,
      composeMacro,
      typeInfoMacro,
      fieldNamesMacro,
      validatorMacro,
      summonMacro,
      extendMacro,
    } = await import("@typesugar/macros");

    for (const macro of [
      comptimeMacro,
      pipeMacro,
      composeMacro,
      typeInfoMacro,
      fieldNamesMacro,
      validatorMacro,
      summonMacro,
      extendMacro,
    ]) {
      expect(macro.module, `${macro.name} should have module set`).toBeTruthy();
      expect(typeof macro.module).toBe("string");
      expect((macro.module as string).length).toBeGreaterThan(0);
    }
  });

  it("should have module set on all core attribute macros", async () => {
    const { reflectAttribute, typeclassAttribute, implAttribute } =
      await import("@typesugar/macros");

    for (const macro of [reflectAttribute, typeclassAttribute, implAttribute]) {
      expect(macro.module, `${macro.name} should have module set`).toBeTruthy();
      expect(typeof macro.module).toBe("string");
      expect((macro.module as string).length).toBeGreaterThan(0);
    }
  });
});
