/**
 * Tests for auto-derive.ts — GenericDerivation registry and Scala 3-style
 * compile-time typeclass derivation via Mirror/Generic.
 *
 * Covers:
 * - Registry: registerGenericDerivation / getGenericDerivation / hasGenericDerivation
 *   for registering new strategies, overwriting, missing lookups, and behaviour
 *   after clearDerivationCaches().
 * - tryDeriveViaGeneric end-to-end against a real ts.Program:
 *   • unknown typeclass → null with `derivation-strategy` not-found trace
 *   • registered TC + product declaration → expression + trace
 *   • registered TC + discriminated-union declaration → expression via deriveSum
 *   • meta extracted from TypeChecker for interface / class / type-alias product
 *   • discriminated-union type alias → sum meta with switch-based output
 *   • type not in scope → null with `generic-meta` not-found trace
 *   • field-instance check failure → null with rejected trace
 *   • derivation strategy returns null → null with `code-generation` rejected trace
 *   • in-memory cache hit on second call
 * - makePrimitiveChecker: primitive types true, nullable wrappers, array element
 *   types, object types false, unknown types false.
 * - clearDerivationCaches: clears mirror + derivation caches.
 *
 * Built-in registrations (Show, Eq, Ord, Hash, Clone, Debug, Default, Json,
 * TypeGuard, Semigroup, Monoid) are populated at module load — tests below use
 * unique typeclass names with a "TestTC_" prefix to avoid colliding with them.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as ts from "typescript";
import { createMacroContext } from "@typesugar/core";
import { createTestProgram } from "@typesugar/test-host";
import {
  registerGenericDerivation,
  getGenericDerivation,
  hasGenericDerivation,
  tryDeriveViaGeneric,
  clearDerivationCaches,
  makePrimitiveChecker,
  stdTypeclass,
  type GenericDerivation,
  type TypeclassKey,
} from "./auto-derive.js";
import { type GenericMeta } from "./generic.js";

// ---------------------------------------------------------------------------
// Test-registration tracking — auto-derive has no unregister API, so we
// overwrite removed entries with a stub on cleanup. Tests always use unique
// names (TestTC_*) so they don't shadow the built-in derivations.
// ---------------------------------------------------------------------------

const TEST_TC_PREFIX = "TestTC_";
/** The module the test typeclasses are registered under (PEP-060 item 13). */
const TEST_MODULE = "auto-derive-test";
const tc = (name: string): TypeclassKey => ({ module: TEST_MODULE, name });
let registeredNames: string[] = [];

function makeStrategyObject(
  name: string,
  overrides: Partial<GenericDerivation> = {}
): GenericDerivation {
  return {
    typeclassName: name,
    fieldTypeclass: null,
    hasFieldInstance: () => true,
    deriveProduct: () => null,
    ...overrides,
  };
}

function makeStrategy(name: string, overrides: Partial<GenericDerivation> = {}): GenericDerivation {
  const strategy: GenericDerivation = {
    typeclassName: name,
    fieldTypeclass: null,
    hasFieldInstance: () => true,
    deriveProduct: (_ctx, typeName, meta) =>
      `({ name: "${typeName}", fields: ${JSON.stringify(meta.fieldNames ?? [])} })`,
    ...overrides,
  };
  registerGenericDerivation(tc(name), strategy);
  registeredNames.push(name);
  return strategy;
}

afterEach(() => {
  // Best-effort cleanup: overwrite any test-only registrations with a stub
  // that always returns null, then clear the meta + derivation caches so
  // nothing leaks into the next test.
  for (const n of registeredNames) {
    registerGenericDerivation(tc(n), {
      typeclassName: n,
      fieldTypeclass: null,
      hasFieldInstance: () => false,
      deriveProduct: () => null,
    });
  }
  registeredNames = [];
  clearDerivationCaches();
});

beforeEach(() => {
  clearDerivationCaches();
});

/**
 * Run a closure with a fully-wired MacroContext rooted at the given source.
 * The transformer is a no-op — we only need the context.
 */
function withMacroContext<T>(
  source: string,
  fn: (
    ctx: ReturnType<typeof createMacroContext>,
    sourceFile: ts.SourceFile,
    program: ts.Program
  ) => T
): T {
  const { program, sourceFile } = createTestProgram(source, {
    target: ts.ScriptTarget.ES2020,
  });
  let result!: T;
  const transformerFactory: ts.TransformerFactory<ts.SourceFile> = (transformContext) => {
    const ctx = createMacroContext(program, sourceFile, transformContext);
    result = fn(ctx, sourceFile, program);
    return (sf) => sf;
  };
  ts.transform(sourceFile, [transformerFactory]);
  return result;
}

// ===========================================================================
// Registry — register / get / has
// ===========================================================================

describe("registerGenericDerivation / getGenericDerivation / hasGenericDerivation", () => {
  it("registers and retrieves a new derivation strategy", () => {
    const name = `${TEST_TC_PREFIX}RegNew`;
    const strategy = makeStrategy(name);
    expect(getGenericDerivation(tc(name))).toBe(strategy);
  });

  it("hasGenericDerivation returns true after registration", () => {
    const name = `${TEST_TC_PREFIX}RegHas`;
    expect(hasGenericDerivation(tc(name))).toBe(false);
    makeStrategy(name);
    expect(hasGenericDerivation(tc(name))).toBe(true);
  });

  it("getGenericDerivation returns undefined for missing typeclass", () => {
    expect(getGenericDerivation(tc(`${TEST_TC_PREFIX}DefinitelyMissing_xyz`))).toBeUndefined();
  });

  it("hasGenericDerivation returns false for missing typeclass", () => {
    expect(hasGenericDerivation(tc(`${TEST_TC_PREFIX}DefinitelyMissing_xyz`))).toBe(false);
  });

  it("overwriting an existing registration replaces the old strategy", () => {
    const name = `${TEST_TC_PREFIX}Overwrite`;
    const a = makeStrategy(name, {
      deriveProduct: () => `({ tag: "v1" })`,
    });
    expect(getGenericDerivation(tc(name))).toBe(a);

    const b = makeStrategy(name, {
      deriveProduct: () => `({ tag: "v2" })`,
    });
    expect(getGenericDerivation(tc(name))).toBe(b);
    expect(getGenericDerivation(tc(name))).not.toBe(a);
  });

  it("exposes the built-in Show / Eq / Ord registrations (module-load side-effects)", () => {
    // These are registered when auto-derive.ts is loaded.
    expect(hasGenericDerivation(stdTypeclass("Show"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("Eq"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("Ord"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("Hash"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("Clone"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("Default"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("Json"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("TypeGuard"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("Debug"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("Semigroup"))).toBe(true);
    expect(hasGenericDerivation(stdTypeclass("Monoid"))).toBe(true);
  });

  it("a strategy applies to its own module's typeclass, not a same-named one (PEP-060 item 13)", () => {
    expect(hasGenericDerivation({ module: "some-other-package", name: "Eq" })).toBe(false);
    expect(hasGenericDerivation({ name: "Eq" })).toBe(false);
    const name = `${TEST_TC_PREFIX}Scoped`;
    makeStrategy(name);
    expect(hasGenericDerivation({ module: "some-other-package", name })).toBe(false);
  });

  it("rejects a registration by bare name", () => {
    expect(() =>
      registerGenericDerivation("Eq" as unknown as TypeclassKey, makeStrategyObject("Eq"))
    ).toThrow(/module/);
  });
});

// ===========================================================================
// clearDerivationCaches
// ===========================================================================

describe("clearDerivationCaches", () => {
  it("clearing caches does NOT unregister derivation strategies", () => {
    // Strategy registry is separate from the mirror/derivation caches.
    const name = `${TEST_TC_PREFIX}ClearKeep`;
    makeStrategy(name);
    clearDerivationCaches();
    expect(getGenericDerivation(tc(name))).toBeDefined();
    expect(hasGenericDerivation(tc(name))).toBe(true);
  });

  it("clears the in-memory derivation cache (second call regenerates)", () => {
    const name = `${TEST_TC_PREFIX}ClearMem`;
    const typeName = `${TEST_TC_PREFIX}ClearMemType`;
    const source = `export interface ${typeName} { x: number; }`;

    let invocations = 0;
    makeStrategy(name, {
      deriveProduct: () => {
        invocations += 1;
        return `({ count: ${invocations} })`;
      },
    });

    withMacroContext(source, (ctx) => {
      tryDeriveViaGeneric(ctx, tc(name), typeName);
      tryDeriveViaGeneric(ctx, tc(name), typeName); // cache hit
      expect(invocations).toBe(1);

      clearDerivationCaches();

      tryDeriveViaGeneric(ctx, tc(name), typeName); // regenerates
      expect(invocations).toBe(2);
    });
  });
});

// ===========================================================================
// Disk cache: built-in strategies only
// ===========================================================================

describe("derivation disk cache", () => {
  // The key names the typeclass and the type, not the strategy, so only this
  // build's own built-ins may write it: output from a strategy a package
  // registered would outlive that package's upgrade or removal (review of #124).
  function withStubCache<T>(
    source: string,
    fn: (ctx: ReturnType<typeof createMacroContext>, writes: string[]) => T
  ): T {
    const writes: string[] = [];
    return withMacroContext(source, (ctx) => {
      (ctx as { expansionCache?: unknown }).expansionCache = {
        computeStructuralKey: (tc: string, s: string) => `${tc}:${s}`,
        get: () => undefined,
        set: (key: string) => void writes.push(key),
      };
      return fn(ctx, writes);
    });
  }

  it("a built-in strategy's output is written", () => {
    const typeName = `${TEST_TC_PREFIX}DiskBuiltin`;
    withStubCache(`export interface ${typeName} { x: number; }`, (ctx, writes) => {
      expect(tryDeriveViaGeneric(ctx, stdTypeclass("Eq"), typeName).expression).not.toBeNull();
      expect(writes.some((k) => k.startsWith("Eq:"))).toBe(true);
    });
  });

  // The key doesn't say which instances are in scope for a primitive or an array.
  it("output that can use an instance of the file is not, and none is read for it", () => {
    const item = (own: string) => `import type { Eq } from "@typesugar/std";
${own}const caseless: Eq<string> = { equals: () => true, notEquals: () => false };
export interface Item { name: string }`;
    const derive = (own: string) =>
      withStubCache(item(own), (ctx, writes) => {
        clearDerivationCaches();
        const { expansionCache } = ctx as { expansionCache?: { get: () => string } };
        expansionCache!.get = () => `"from the cache"`;
        const { expression } = tryDeriveViaGeneric(ctx, stdTypeclass("Eq"), "Item");
        const code = ts
          .createPrinter()
          .printNode(ts.EmitHint.Expression, expression!, ctx.sourceFile);
        return { code, writes };
      });
    expect(derive("").code).toBe(`"from the cache"`);
    const { code, writes } = derive("/** @impl */ ");
    expect(code).toContain("caseless.equals(a.name, b.name)");
    expect(writes).toEqual([]);
  });

  it("a registered strategy's output is not", () => {
    const name = `${TEST_TC_PREFIX}DiskCustom`;
    const typeName = `${TEST_TC_PREFIX}DiskCustomType`;
    makeStrategy(name);
    withStubCache(`export interface ${typeName} { x: number; }`, (ctx, writes) => {
      expect(tryDeriveViaGeneric(ctx, tc(name), typeName).expression).not.toBeNull();
      expect(writes).toEqual([]);
    });
  });
});

// ===========================================================================
// tryDeriveViaGeneric — error / trace paths
// ===========================================================================

describe("tryDeriveViaGeneric — error and trace paths", () => {
  it("returns null with derivation-strategy not-found trace for unknown typeclass", () => {
    withMacroContext("export {};", (ctx) => {
      const result = tryDeriveViaGeneric(ctx, tc(`${TEST_TC_PREFIX}NoStrategy`), "AnyType");
      expect(result.expression).toBeNull();
      expect(result.trace).toHaveLength(1);
      expect(result.trace[0].step).toBe("derivation-strategy");
      expect(result.trace[0].result).toBe("not-found");
      expect(result.trace[0].reason).toMatch(/no GenericDerivation registered/);
    });
  });

  it("returns null with generic-meta not-found trace when type is not in scope", () => {
    const name = `${TEST_TC_PREFIX}MissingMeta`;
    makeStrategy(name);
    withMacroContext("export {};", (ctx) => {
      const result = tryDeriveViaGeneric(ctx, tc(name), `${TEST_TC_PREFIX}NotDeclaredAnywhere`);
      expect(result.expression).toBeNull();
      // Trace should include the strategy-found step followed by a generic-meta failure.
      const stepNames = result.trace.map((t) => t.step);
      expect(stepNames).toContain("derivation-strategy");
      expect(stepNames).toContain("generic-meta");
      const metaStep = result.trace.find((t) => t.step === "generic-meta")!;
      expect(metaStep.result).toBe("not-found");
    });
  });

  it("returns null with field-check rejection trace when a field lacks an instance", () => {
    const name = `${TEST_TC_PREFIX}FieldReject`;
    const typeName = `${TEST_TC_PREFIX}FieldRejectType`;
    makeStrategy(name, {
      fieldTypeclass: tc(name),
      hasFieldInstance: (ft) => ft === "number",
    });
    const source = `export interface ${typeName} { good: number; bad: WeirdType; } export interface WeirdType { w: number }`;
    withMacroContext(source, (ctx) => {
      const result = tryDeriveViaGeneric(ctx, tc(name), typeName);
      expect(result.expression).toBeNull();
      const metaStep = result.trace.find((t) => t.step === "generic-meta");
      expect(metaStep).toBeDefined();
      expect(metaStep!.result).toBe("rejected");
      expect(metaStep!.children).toBeDefined();
      const badField = metaStep!.children!.find((c) => c.target.includes("`bad`"));
      expect(badField).toBeDefined();
      expect(badField!.result).toBe("rejected");
    });
  });

  it("returns null with code-generation rejected trace when deriveProduct returns null", () => {
    const name = `${TEST_TC_PREFIX}CodegenNull`;
    const typeName = `${TEST_TC_PREFIX}CodegenNullType`;
    makeStrategy(name, {
      deriveProduct: () => null,
    });
    const source = `export interface ${typeName} { x: number; }`;
    withMacroContext(source, (ctx) => {
      const result = tryDeriveViaGeneric(ctx, tc(name), typeName);
      expect(result.expression).toBeNull();
      const codegenStep = result.trace.find((t) => t.step === "code-generation");
      expect(codegenStep).toBeDefined();
      expect(codegenStep!.result).toBe("rejected");
    });
  });

  it("returns null when the meta is a sum type but the strategy has no deriveSum", () => {
    const name = `${TEST_TC_PREFIX}SumNoSupport`;
    const typeName = `${TEST_TC_PREFIX}SumNoSupportType`;
    makeStrategy(name, {
      // deriveSum intentionally omitted
    });
    const source = `export interface A_${typeName} { kind: "a"; v: number } export interface B_${typeName} { kind: "b"; v: number } export type ${typeName} = A_${typeName} | B_${typeName};`;
    withMacroContext(source, (ctx) => {
      const result = tryDeriveViaGeneric(ctx, tc(name), typeName);
      expect(result.expression).toBeNull();
      const codegenStep = result.trace.find((t) => t.step === "code-generation");
      expect(codegenStep).toBeDefined();
      expect(codegenStep!.result).toBe("rejected");
    });
  });
});

// ===========================================================================
// tryDeriveViaGeneric — success paths with registered meta
// ===========================================================================

describe("tryDeriveViaGeneric — success paths", () => {
  it("derives a product via pre-registered GenericMeta and returns an expression", () => {
    const name = `${TEST_TC_PREFIX}OkProduct`;
    const typeName = `${TEST_TC_PREFIX}OkProductType`;
    makeStrategy(name, {
      deriveProduct: (_ctx, t, meta) =>
        `({ kind: "product", type: "${t}", fields: ${JSON.stringify(meta.fieldNames)} })`,
    });
    const source = `export interface ${typeName} { x: number; y: number; }`;
    withMacroContext(source, (ctx) => {
      const result = tryDeriveViaGeneric(ctx, tc(name), typeName);
      expect(result.expression).not.toBeNull();
      // The derivation strategy emits a parenthesised object literal,
      // ts.parseExpression preserves that.
      const expr = result.expression!;
      // Could be wrapped in a ParenthesizedExpression
      const inner = ts.isParenthesizedExpression(expr) ? expr.expression : expr;
      expect(ts.isObjectLiteralExpression(inner)).toBe(true);

      // Trace should end with a code-generation found step.
      const codegen = result.trace.find((t) => t.step === "code-generation");
      expect(codegen).toBeDefined();
      expect(codegen!.result).toBe("found");
    });
  });

  it("derives a sum type via deriveSum and returns an expression", () => {
    const name = `${TEST_TC_PREFIX}OkSum`;
    const typeName = `${TEST_TC_PREFIX}OkSumType`;
    makeStrategy(name, {
      deriveSum: (_ctx, t, meta) => `({ kind: "sum", type: "${t}", disc: "${meta.discriminant}" })`,
    });
    const source = `export interface A_${typeName} { kind: "a"; v: number } export interface B_${typeName} { kind: "b"; v: number } export type ${typeName} = A_${typeName} | B_${typeName};`;
    withMacroContext(source, (ctx) => {
      const result = tryDeriveViaGeneric(ctx, tc(name), typeName);
      expect(result.expression).not.toBeNull();
      const codegen = result.trace.find((t) => t.step === "code-generation");
      expect(codegen).toBeDefined();
      expect(codegen!.result).toBe("found");
    });
  });

  it("on second call returns a cache-hit trace and the same code", () => {
    const name = `${TEST_TC_PREFIX}CacheHit`;
    const typeName = `${TEST_TC_PREFIX}CacheHitType`;
    let invocations = 0;
    makeStrategy(name, {
      deriveProduct: (_ctx, t) => {
        invocations += 1;
        return `({ name: "${t}", inv: ${invocations} })`;
      },
    });
    const source = `export interface ${typeName} { a: number; }`;
    withMacroContext(source, (ctx) => {
      const first = tryDeriveViaGeneric(ctx, tc(name), typeName);
      expect(first.expression).not.toBeNull();
      expect(invocations).toBe(1);

      const second = tryDeriveViaGeneric(ctx, tc(name), typeName);
      expect(second.expression).not.toBeNull();
      expect(invocations).toBe(1); // not regenerated

      const cacheStep = second.trace.find((t) => t.step === "cache-lookup");
      expect(cacheStep).toBeDefined();
      expect(cacheStep!.result).toBe("found");
    });
  });

  it("passes typeName + meta unchanged to deriveProduct", () => {
    const name = `${TEST_TC_PREFIX}PassThrough`;
    const typeName = `${TEST_TC_PREFIX}PassThroughType`;
    let captured: { t: string; meta: GenericMeta | null } = { t: "", meta: null };
    makeStrategy(name, {
      deriveProduct: (_ctx, t, meta) => {
        captured = { t, meta };
        return `({})`;
      },
    });
    const source = `export interface ${typeName} { alpha: string; beta: boolean; }`;

    withMacroContext(source, (ctx) => {
      tryDeriveViaGeneric(ctx, tc(name), typeName);
    });

    expect(captured.t).toBe(typeName);
    expect(captured.meta?.kind).toBe("product");
    expect(captured.meta?.fieldNames).toEqual(["alpha", "beta"]);
    expect(captured.meta?.fieldTypes).toEqual(["string", "boolean"]);
  });
});

// ===========================================================================
// tryDeriveViaGeneric — TypeChecker mirror synthesis
// ===========================================================================

describe("tryDeriveViaGeneric — TypeChecker mirror synthesis", () => {
  it("extracts meta from an interface declaration (no pre-registered meta)", () => {
    const name = `${TEST_TC_PREFIX}IfaceExtract`;
    let capturedMeta: GenericMeta | null = null;
    makeStrategy(name, {
      deriveProduct: (_ctx, t, meta) => {
        capturedMeta = meta;
        return `({ type: "${t}" })`;
      },
    });
    const source = `export interface AdIfacePoint { x: number; y: number; }`;
    withMacroContext(source, (ctx, sf) => {
      const iface = sf.statements.find(ts.isInterfaceDeclaration)!;
      const result = tryDeriveViaGeneric(ctx, tc(name), "AdIfacePoint", iface);
      expect(result.expression).not.toBeNull();
    });
    expect(capturedMeta).not.toBeNull();
    expect(capturedMeta!.kind).toBe("product");
    expect(capturedMeta!.fieldNames).toEqual(["x", "y"]);
    expect(capturedMeta!.fieldTypes).toEqual(["number", "number"]);
  });

  it("extracts meta from a class declaration", () => {
    const name = `${TEST_TC_PREFIX}ClassExtract`;
    let capturedMeta: GenericMeta | null = null;
    makeStrategy(name, {
      deriveProduct: (_ctx, _t, meta) => {
        capturedMeta = meta;
        return `({})`;
      },
    });
    const source = `
      export class AdClassPair {
        left: number = 0;
        right: string = "";
      }
    `;
    withMacroContext(source, (ctx, sf) => {
      const cls = sf.statements.find(ts.isClassDeclaration)!;
      tryDeriveViaGeneric(ctx, tc(name), "AdClassPair", cls);
    });
    expect(capturedMeta!.kind).toBe("product");
    expect(capturedMeta!.fieldNames?.sort()).toEqual(["left", "right"]);
  });

  it("extracts meta from a type alias product", () => {
    const name = `${TEST_TC_PREFIX}AliasExtract`;
    let capturedMeta: GenericMeta | null = null;
    makeStrategy(name, {
      deriveProduct: (_ctx, _t, meta) => {
        capturedMeta = meta;
        return `({})`;
      },
    });
    const source = `export type AdAliasPoint = { a: string; b: boolean; };`;
    withMacroContext(source, (ctx, sf) => {
      const alias = sf.statements.find(ts.isTypeAliasDeclaration)!;
      tryDeriveViaGeneric(ctx, tc(name), "AdAliasPoint", alias);
    });
    expect(capturedMeta!.kind).toBe("product");
    expect(capturedMeta!.fieldNames).toEqual(["a", "b"]);
    expect(capturedMeta!.fieldTypes).toEqual(["string", "boolean"]);
  });

  it("detects a discriminated-union type alias and produces sum meta with switch-style output", () => {
    const name = `${TEST_TC_PREFIX}DUExtract`;
    let capturedMeta: GenericMeta | null = null;
    let capturedTypeName = "";
    makeStrategy(name, {
      deriveSum: (_ctx, t, meta) => {
        capturedMeta = meta;
        capturedTypeName = t;
        const cases = meta
          .variants!.map((v) => `case "${v.tag}": return "${v.typeName}"`)
          .join("; ");
        return `({ show: (a) => { switch (a.${meta.discriminant}) { ${cases}; default: return "unknown" } } })`;
      },
      deriveProduct: () => null,
    });
    const source = `
      export interface AdCircle { kind: "circle"; radius: number }
      export interface AdSquare { kind: "square"; side: number }
      export type AdShape = AdCircle | AdSquare;
    `;
    let result!: ReturnType<typeof tryDeriveViaGeneric>;
    withMacroContext(source, (ctx, sf) => {
      const alias = sf.statements
        .filter(ts.isTypeAliasDeclaration)
        .find((a) => a.name.text === "AdShape")!;
      result = tryDeriveViaGeneric(ctx, tc(name), "AdShape", alias);
    });
    expect(result.expression).not.toBeNull();
    expect(capturedTypeName).toBe("AdShape");
    expect(capturedMeta!.kind).toBe("sum");
    expect(capturedMeta!.discriminant).toBe("kind");
    expect(capturedMeta!.variants?.map((v) => v.tag).sort()).toEqual(["circle", "square"]);

    // Render the produced expression and verify it is a switch on the discriminant.
    const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
    const rendered = printer.printNode(
      ts.EmitHint.Unspecified,
      result.expression!,
      ts.createSourceFile("x.ts", "", ts.ScriptTarget.ES2020, true)
    );
    expect(rendered).toContain("switch");
    expect(rendered).toContain("kind");
    expect(rendered).toContain('"circle"');
    expect(rendered).toContain('"square"');
  });

  it("scope-search fallback (no AST node) finds an interface exported from the same file", () => {
    // This used to be a pinned limitation: getSymbolsInScope returns the
    // LOCAL symbol of `export interface X`, which is only the export's
    // stand-in (ExportType), so it was skipped and derivation failed with a
    // generic-meta miss. The scope search now follows it to the export
    // symbol, so derived<TC<X>>() / summon<TC<X>>() work for a type
    // exported from the file they are written in.
    const name = `${TEST_TC_PREFIX}ScopeFallback`;
    let invoked = false;
    makeStrategy(name, {
      deriveProduct: () => {
        invoked = true;
        return `({})`;
      },
    });
    const source = `
      export interface AdScopeIface { x: number; }
      export const adScopeUse: AdScopeIface = { x: 0 };
    `;
    withMacroContext(source, (ctx) => {
      const result = tryDeriveViaGeneric(ctx, tc(name), "AdScopeIface");
      expect(result.expression).not.toBeNull();
      const metaStep = result.trace.find((t) => t.step === "generic-meta");
      expect(metaStep?.result).toBe("found");
    });
    expect(invoked).toBe(true);
  });

  it("scope-search fallback DOES work when the AST node is passed (interface path)", () => {
    // Confirms the workaround real callers use: pass the declaring node so
    // getSymbolAtLocation(node.name) returns a fully-populated symbol.
    const name = `${TEST_TC_PREFIX}ScopeFallbackWithNode`;
    let invoked = false;
    makeStrategy(name, {
      deriveProduct: () => {
        invoked = true;
        return `({})`;
      },
    });
    const source = `export interface AdScopeIface2 { x: number; }`;
    withMacroContext(source, (ctx, sf) => {
      const iface = sf.statements.find(ts.isInterfaceDeclaration)!;
      const result = tryDeriveViaGeneric(ctx, tc(name), "AdScopeIface2", iface);
      expect(result.expression).not.toBeNull();
    });
    expect(invoked).toBe(true);
  });

  it("returns null when meta has only methods (no data fields)", () => {
    const name = `${TEST_TC_PREFIX}AllMethods`;
    makeStrategy(name);
    const source = `
      export interface AdMethodsOnly { foo(): number; bar(): string; }
    `;
    withMacroContext(source, (ctx, sf) => {
      const iface = sf.statements.find(ts.isInterfaceDeclaration)!;
      const result = tryDeriveViaGeneric(ctx, tc(name), "AdMethodsOnly", iface);
      expect(result.expression).toBeNull();
      const metaStep = result.trace.find((t) => t.step === "generic-meta");
      expect(metaStep).toBeDefined();
      expect(metaStep!.result).toBe("not-found");
    });
  });
});

// ===========================================================================
// makePrimitiveChecker
// ===========================================================================

describe("makePrimitiveChecker", () => {
  const PRIMITIVES = new Set(["number", "string", "boolean", "bigint", "null", "undefined"]);
  const check = makePrimitiveChecker(PRIMITIVES);

  it("returns true for each registered primitive", () => {
    expect(check("number")).toBe(true);
    expect(check("string")).toBe(true);
    expect(check("boolean")).toBe(true);
    expect(check("bigint")).toBe(true);
    expect(check("null")).toBe(true);
    expect(check("undefined")).toBe(true);
  });

  it("returns false for object / unknown types", () => {
    expect(check("MyType")).toBe(false);
    expect(check("{ x: number }")).toBe(false);
    expect(check("Map<string, number>")).toBe(false);
    expect(check("any")).toBe(false);
    expect(check("unknown")).toBe(false);
  });

  it("strips ` | null` and ` | undefined` wrappers", () => {
    expect(check("number | null")).toBe(true);
    expect(check("null | number")).toBe(true);
    expect(check("string | undefined")).toBe(true);
    expect(check("undefined | string")).toBe(true);
  });

  it("recurses through array types via [] suffix", () => {
    expect(check("number[]")).toBe(true);
    expect(check("string[]")).toBe(true);
    expect(check("MyType[]")).toBe(false);
  });

  it("recurses through Array<T> syntax", () => {
    expect(check("Array<number>")).toBe(true);
    expect(check("Array<string>")).toBe(true);
    expect(check("Array<MyType>")).toBe(false);
  });

  it("returns false when the primitive set is empty", () => {
    const none = makePrimitiveChecker(new Set());
    expect(none("number")).toBe(false);
    expect(none("string")).toBe(false);
  });

  it("respects a custom restricted primitive set", () => {
    const numericOnly = makePrimitiveChecker(new Set(["number"]));
    expect(numericOnly("number")).toBe(true);
    expect(numericOnly("string")).toBe(false);
    expect(numericOnly("number[]")).toBe(true);
    expect(numericOnly("number | null")).toBe(true);
  });
});

// ===========================================================================
// Built-in Clone derivation (Turf case study, Stage 1)
// ===========================================================================

describe("built-in Clone derivation", () => {
  /**
   * Derive Clone<typeName> from `source`, print it, and evaluate it to the
   * instance. `prelude` is JS evaluated before it (classes the clone uses).
   */
  function deriveClone(
    source: string,
    typeName: string,
    prelude = ""
  ): { clone: (a: unknown) => any; text: string; warnings: string[] } {
    return withMacroContext(source, (ctx, sf) => {
      const decl = sf.statements.find(
        (s): s is ts.TypeAliasDeclaration | ts.InterfaceDeclaration =>
          (ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) && s.name.text === typeName
      );
      const result = tryDeriveViaGeneric(ctx, stdTypeclass("Clone"), typeName, decl);
      expect(result.expression).not.toBeNull();
      const text = ts.createPrinter().printNode(ts.EmitHint.Expression, result.expression!, sf);
      const js = ts.transpileModule(`${prelude}\nexport default ${text};`, {
        compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
      }).outputText;
      const mod = { exports: {} as Record<string, any> };
      new Function("module", "exports", js)(mod, mod.exports);
      const warnings = ctx
        .getDiagnostics()
        .filter((d) => d.severity === "warning")
        .map((d) => d.message);
      return { clone: mod.exports.default.clone, text, warnings };
    });
  }

  it("leaves an absent optional field absent, and keeps undeclared properties", () => {
    const { clone } = deriveClone(
      `export interface CloneOpt { type: "P"; xs: number[]; bbox?: number[] }`,
      "CloneOpt"
    );
    const original = { type: "P", xs: [1, 2], extra: "kept" };
    const copy = clone(original);
    expect(copy).not.toBe(original);
    expect(Object.keys(copy)).toEqual(["type", "xs", "extra"]);
    expect(copy).toEqual(original);
    // Field-wise: the array is cloned, not shared.
    expect(copy.xs).not.toBe(original.xs);
    // A present optional field is cloned too, and keeps its key position.
    const withBbox = { type: "P", bbox: [0, 1], xs: [3] };
    const c2 = clone(withBbox);
    expect(Object.keys(c2)).toEqual(["type", "bbox", "xs"]);
    expect(c2.bbox).toEqual([0, 1]);
    expect(c2.bbox).not.toBe(withBbox.bbox);
  });

  it("emits a hand-written-style clone: a spread, then the fields that need cloning", () => {
    const { text } = deriveClone(
      `export interface Shape { id: number; name: string; pts: number[]; rows: number[][]; bbox?: [number, number]; tag: "s" | "t" }`,
      "Shape"
    );
    expect(text).toBe(
      "({ clone: (a: Shape): Shape => ({ ...a, pts: a.pts.slice(), " +
        "rows: a.rows.map(e => e.slice()), " +
        "...(a.bbox && { bbox: a.bbox.slice() as typeof a.bbox }) }) })"
    );
  });

  it("an all-primitive type is a plain spread", () => {
    const { text } = deriveClone(
      `export interface Pt { x: number; y: number; label?: string }`,
      "Pt"
    );
    expect(text).toBe("({ clone: (a: Pt): Pt => ({ ...a }) })");
  });

  it("clones nested objects, arrays of objects, and nullable fields; the clone is independent", () => {
    const { clone, text } = deriveClone(
      `interface Inner { tags: string[]; n: number }
       export interface Outer {
         id: number;
         inner: Inner;
         items: Inner[];
         maybe: Inner | null;
         opt?: Inner;
         grid: readonly (readonly number[])[];
       }`,
      "Outer"
    );
    // No runtime instance lookup: Inner (no instance in scope) is inlined.
    expect(text).not.toMatch(/\.clone\(/);
    const original = {
      id: 1,
      inner: { tags: ["a"], n: 1 },
      items: [{ tags: ["b"], n: 2 }],
      maybe: null,
      grid: [[1, 2]],
    };
    const copy = clone(original);
    expect(copy).toEqual(original);
    expect(Object.keys(copy)).toEqual(Object.keys(original)); // `opt` stays absent
    copy.inner.tags.push("x");
    copy.items[0].tags.push("y");
    copy.items.push({ tags: [], n: 0 });
    copy.grid[0].push(3);
    expect(original.inner.tags).toEqual(["a"]);
    expect(original.items).toEqual([{ tags: ["b"], n: 2 }]);
    expect(original.grid).toEqual([[1, 2]]);
    expect(copy.maybe).toBeNull();

    const withOpt = { ...original, maybe: { tags: ["m"], n: 3 }, opt: { tags: ["o"], n: 4 } };
    const c2 = clone(withOpt);
    expect(c2.maybe).toEqual(withOpt.maybe);
    expect(c2.maybe).not.toBe(withOpt.maybe);
    expect(c2.opt.tags).not.toBe(withOpt.opt.tags);
  });

  it("derives for a discriminated union (sum type), per variant", () => {
    const { clone, text } = deriveClone(
      `interface CA { type: "A"; xs: number[] }
       interface CB { type: "B"; y: string }
       interface CC { type: "C"; xs: number[] }
       export type CloneAB = CA | CB | CC;`,
      "CloneAB"
    );
    // Variants with the same clone share a case group.
    expect(text).toBe(
      "({ clone: (a: CloneAB): CloneAB => { switch (a.type) {\n" +
        '        case "A":\n' +
        '        case "C": return { ...a, xs: a.xs.slice() };\n' +
        '        case "B": return { ...a };\n' +
        "    } } })"
    );
    const a = { type: "A", xs: [1] };
    const b = { type: "B", y: "s" };
    expect(clone(a)).toEqual(a);
    expect(clone(a).xs).not.toBe(a.xs);
    expect(clone(b)).toEqual(b);
    expect(clone(b)).not.toBe(b);
  });

  it("a recursive type derives (no compile-time loop) through a local helper", () => {
    const { clone, text } = deriveClone(
      `export interface Tree { value: number; children: Tree[]; parent?: Tree }`,
      "Tree"
    );
    expect(text).toBe(
      "(() => { const cloneTree = (a: Tree): Tree => ({ ...a, children: a.children.map(cloneTree), " +
        "...(a.parent && { parent: cloneTree(a.parent) }) }); return { clone: cloneTree }; })()"
    );
    const t = { value: 1, children: [{ value: 2, children: [] }] };
    const c = clone(t);
    expect(c).toEqual(t);
    c.children[0].children.push({ value: 3, children: [] });
    expect(t.children[0].children).toEqual([]);
  });

  it("recursion through a union (GeometryCollection-shaped)", () => {
    const { clone, text } = deriveClone(
      `interface Pt { type: "Point"; coordinates: number[] }
       interface Coll { type: "Collection"; geometries: Geom[] }
       export type Geom = Pt | Coll;`,
      "Geom"
    );
    expect(text).toBe(
      "(() => { const cloneGeom = (a: Geom): Geom => { switch (a.type) {\n" +
        '    case "Point": return { ...a, coordinates: a.coordinates.slice() };\n' +
        '    case "Collection": return { ...a, geometries: a.geometries.map(cloneGeom) };\n' +
        "} }; return { clone: cloneGeom }; })()"
    );
    const g = { type: "Collection", geometries: [{ type: "Point", coordinates: [1, 2] }] };
    const c = clone(g);
    expect(c).toEqual(g);
    c.geometries[0].coordinates.reverse();
    expect(g.geometries[0].coordinates).toEqual([1, 2]);
  });

  it("any, unknown and function fields are copied by reference", () => {
    const { clone, text, warnings } = deriveClone(
      `export interface Bag { data: any; meta: unknown; fn: () => number; list: any[] }`,
      "Bag"
    );
    expect(text).toBe("({ clone: (a: Bag): Bag => ({ ...a, list: a.list.slice() }) })");
    expect(warnings.filter((w) => w.includes("derived Clone"))).toEqual([]);
    const data = { deep: [1] };
    const bag = { data, meta: data, fn: () => 1, list: [data] };
    const c = clone(bag);
    expect(c.data).toBe(data);
    expect(c.meta).toBe(data);
    expect(c.fn).toBe(bag.fn);
    expect(c.list).not.toBe(bag.list);
    expect(c.list[0]).toBe(data);
  });

  it("an in-scope Clone<any> instance is used for any fields", () => {
    const { text } = deriveClone(
      `import type { Clone } from "@typesugar/std";
       /** @impl Clone<any> */
       const cloneAny = { clone: (x: any): any => structuredClone(x) };
       export interface Bag { data: any; n: number }`,
      "Bag"
    );
    expect(text).toBe("({ clone: (a: Bag): Bag => ({ ...a, data: cloneAny.clone(a.data) }) })");
  });

  it("Date, Map, Set, RegExp, typed arrays and Record values are copied into new ones", () => {
    const { clone } = deriveClone(
      `export interface Lib { when: Date; byId: Map<string, number[]>; ids: Set<number>; rec: Record<string, number[]>; re: RegExp; bytes: Uint8Array }`,
      "Lib"
    );
    const v = {
      when: new Date(5),
      byId: new Map([["a", [1]]]),
      ids: new Set([1]),
      rec: { r: [2] },
      re: /x/g,
      bytes: new Uint8Array([7]),
    };
    const c = clone(v);
    expect(c.when).not.toBe(v.when);
    expect(c.when.getTime()).toBe(5);
    expect(c.byId).not.toBe(v.byId);
    expect(c.byId.get("a")).toEqual([1]);
    expect(c.byId.get("a")).not.toBe(v.byId.get("a"));
    expect(c.ids).not.toBe(v.ids);
    expect([...c.ids]).toEqual([1]);
    expect(c.rec.r).toEqual([2]);
    expect(c.rec.r).not.toBe(v.rec.r);
    expect(c.re).not.toBe(v.re);
    expect(String(c.re)).toBe("/x/g");
    expect(c.bytes).not.toBe(v.bytes);
    expect([...c.bytes]).toEqual([7]);
  });

  it("tuples: element-wise, keeping the tuple type", () => {
    const { clone, text } = deriveClone(
      `interface P { xs: number[] }
       export interface T { pair: [P, number]; bbox: [number, number] | [number, number, number] }`,
      "T"
    );
    expect(text).toBe(
      "({ clone: (a: T): T => ({ ...a, pair: [{ ...a.pair[0], xs: a.pair[0].xs.slice() }, a.pair[1]] as typeof a.pair, " +
        "bbox: a.bbox.slice() as typeof a.bbox }) })"
    );
    const v = { pair: [{ xs: [1] }, 2], bbox: [1, 2] };
    const c = clone(v);
    expect(c).toEqual(v);
    expect(c.pair[0].xs).not.toBe((v.pair[0] as { xs: number[] }).xs);
    expect(c.bbox).not.toBe(v.bbox);
  });

  it("a nested class without a Clone instance is copied by reference, with a warning", () => {
    const { clone, warnings } = deriveClone(
      `class Conn { constructor(public url: string) {} }
       export interface Holder { conn: Conn; n: number }`,
      "Holder"
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/'Conn' is a class with no Clone instance in scope/);
    const conn = { url: "x" };
    expect(clone({ conn, n: 1 }).conn).toBe(conn);
  });

  it("a nested type with an @derive(Clone) companion is cloned through it", () => {
    const { text } = deriveClone(
      `import type { Clone } from "typesugar";
       /** @derive(Clone) */
       export interface Address { city: string; lines: string[] }
       export interface Person { name: string; address: Address }`,
      "Person",
      "var Address = { Clone: { clone: (a) => ({ ...a, lines: a.lines.slice() }) } };"
    );
    expect(text).toBe(
      "({ clone: (a: Person): Person => ({ ...a, address: Address.Clone.clone(a.address) }) })"
    );
  });
});
