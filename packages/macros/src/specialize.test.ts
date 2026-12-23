/**
 * Tests for specialize.ts — Specialization cache, result algebras,
 * instance method registry, and inline failure classification
 *
 * Covers:
 * - SpecializationCache: key computation, name generation, caching, hoisting
 * - Result algebra registry: registration, lookup (built-in algebras
 *   themselves now live with their owning packages — see PEP-055 Phase D)
 * - Instance method registry: AST registration, lookup
 * - Inline failure classification: all failure reasons
 * - getInlineFailureHelp: help text for each reason
 */

import * as ts from "typescript";
import { describe, it, expect, beforeEach } from "vitest";
import { stripPositions } from "@typesugar/core";
import {
  SpecializationCache,
  registerResultAlgebra,
  getResultAlgebras,
  getResultSources,
  registerResultSource,
  registerInstanceMethodsFromAST,
  getInstanceMethodsForDeclaration,
  getPrimitiveIntrinsicMethods,
  classifyInlineFailure,
  classifyInlineFailureDetailed,
  getInlineFailureHelp,
  type InlineFailureReason,
} from "./specialize.js";

// ============================================================================
// SpecializationCache
// ============================================================================

describe("SpecializationCache", () => {
  describe("computeKey", () => {
    it("creates key from symbol ID and brands", () => {
      const key = SpecializationCache.computeKey("fn1", ["Array"]);
      expect(key).toBe("fn1×Array");
    });

    it("keeps dictionary identities in argument order (order is significant — tc#9)", () => {
      const key = SpecializationCache.computeKey("fn1", ["Monad", "Functor", "Apply"]);
      expect(key).toBe("fn1×Monad,Functor,Apply");
    });

    it("handles numeric symbol ID", () => {
      const key = SpecializationCache.computeKey(42, ["Show"]);
      expect(key).toBe("42×Show");
    });

    it("handles empty brands", () => {
      const key = SpecializationCache.computeKey("fn1", []);
      expect(key).toBe("fn1×");
    });

    it("distinguishes the same dictionaries passed in a different order (tc#9)", () => {
      const key1 = SpecializationCache.computeKey("fn", ["0:#1", "1:#2"]);
      const key2 = SpecializationCache.computeKey("fn", ["0:#2", "1:#1"]);
      expect(key1).not.toBe(key2);
    });
  });

  describe("cache operations", () => {
    let cache: SpecializationCache;
    const factory = ts.factory;

    beforeEach(() => {
      cache = new SpecializationCache();
    });

    it("starts empty", () => {
      expect(cache.size).toBe(0);
      expect(cache.has("any-key")).toBe(false);
    });

    it("stores and retrieves entries", () => {
      const ident = factory.createIdentifier("__fn_Array");
      const decl = factory.createVariableStatement(
        undefined,
        factory.createVariableDeclarationList(
          [factory.createVariableDeclaration(ident, undefined, undefined, factory.createNull())],
          ts.NodeFlags.Const
        )
      );

      cache.set("key1", ident, decl);
      expect(cache.has("key1")).toBe(true);
      expect(cache.size).toBe(1);

      const entry = cache.get("key1");
      expect(entry).toBeDefined();
      expect(entry!.ident).toBe(ident);
      expect(entry!.declaration).toBe(decl);
    });

    it("returns undefined for missing key", () => {
      expect(cache.get("missing")).toBeUndefined();
    });

    it("tracks hoisted declarations", () => {
      const ident1 = factory.createIdentifier("__fn1");
      const ident2 = factory.createIdentifier("__fn2");
      const mkDecl = (id: ts.Identifier) =>
        factory.createVariableStatement(
          undefined,
          factory.createVariableDeclarationList(
            [factory.createVariableDeclaration(id, undefined, undefined, factory.createNull())],
            ts.NodeFlags.Const
          )
        );

      cache.set("key1", ident1, mkDecl(ident1));
      cache.set("key2", ident2, mkDecl(ident2));

      const hoisted = cache.getHoistedDeclarations();
      expect(hoisted).toHaveLength(2);
    });

    it("clears all state", () => {
      const ident = factory.createIdentifier("__fn");
      const decl = factory.createVariableStatement(
        undefined,
        factory.createVariableDeclarationList(
          [factory.createVariableDeclaration(ident, undefined, undefined, factory.createNull())],
          ts.NodeFlags.Const
        )
      );

      cache.set("key1", ident, decl);
      expect(cache.size).toBe(1);

      cache.clear();
      expect(cache.size).toBe(0);
      expect(cache.has("key1")).toBe(false);
      expect(cache.getHoistedDeclarations()).toHaveLength(0);
    });
  });
});

// ============================================================================
// Result Algebras
// ============================================================================

// The built-in Option/Either/Promise algebras no longer live in this
// package (PEP-055 Phase D relocation): `optionResultAlgebra`/
// `eitherResultAlgebra` are tested in `packages/fp/src/macros.test.ts`,
// `promiseResultAlgebra` in `packages/std/tests/result-algebra.test.ts`.
// This file only tests the registry mechanism itself, which stays here.
describe("Result algebra registry", () => {
  it("registerResultAlgebra adds an algebra to getResultAlgebras", () => {
    registerResultAlgebra({
      name: "TestAlgebra",
      targetTypes: [{ module: "test-lib", name: "TestType" }],
      rewriteOk: (_ctx, value) => value,
      rewriteErr: (_ctx, error) => error,
      preservesError: true,
    });

    const algebra = getResultAlgebras().find((a) => a.name === "TestAlgebra");
    expect(algebra!.targetTypes).toEqual([{ module: "test-lib", name: "TestType" }]);
  });

  it("algebras are keyed by the declarations they target, not by name", () => {
    const base = {
      rewriteOk: (_ctx: unknown, value: ts.Expression) => value,
      rewriteErr: (_ctx: unknown, error: ts.Expression) => error,
      preservesError: false,
    };
    // Same name, different targets: two algebras.
    registerResultAlgebra({
      ...base,
      name: "Twice",
      targetTypes: [{ module: "lib-a", name: "T" }],
    });
    registerResultAlgebra({
      ...base,
      name: "Twice",
      targetTypes: [{ module: "lib-b", name: "T" }],
    });
    expect(getResultAlgebras().filter((a) => a.name === "Twice")).toHaveLength(2);

    // Same targets (in any order): the later registration replaces the earlier.
    registerResultAlgebra({
      ...base,
      name: "First",
      targetTypes: [{ module: "lib-c", name: "X" }, { global: "Y" }],
    });
    registerResultAlgebra({
      ...base,
      name: "Second",
      targetTypes: [{ global: "Y" }, { module: "lib-c", name: "X" }],
    });
    const forC = getResultAlgebras().filter((a) =>
      a.targetTypes.some((t) => "module" in t && t.module === "lib-c")
    );
    expect(forC.map((a) => a.name)).toEqual(["Second"]);
  });

  it("sources are keyed by their Result type's declaration, not by name", () => {
    const mk = (module: string) => ({
      name: "SameName",
      type: { module, name: "Result" },
      ok: [{ module, name: "ok" }],
      err: [{ module, name: "err" }],
    });
    registerResultSource(mk("lib-d"));
    registerResultSource(mk("lib-e"));
    registerResultSource(mk("lib-e"));
    const same = getResultSources().filter((s) => s.name === "SameName");
    expect(same.map((s) => (s.type as { module: string }).module).sort()).toEqual([
      "lib-d",
      "lib-e",
    ]);
  });

  it("registerResultSource adds a source to getResultSources", () => {
    registerResultSource({
      name: "TestResult",
      type: { module: "test-lib", name: "Result" },
      ok: [{ module: "test-lib", name: "Result.ok" }],
      err: [{ module: "test-lib", name: "Result.err" }],
    });

    expect(getResultSources().find((s) => s.name === "TestResult")!.type).toEqual({
      module: "test-lib",
      name: "Result",
    });
  });
});

// ============================================================================
// Instance Method Registry
// ============================================================================

describe("instance method registry", () => {
  const firstInit = (code: string) => {
    const sf = ts.createSourceFile("test.ts", code, ts.ScriptTarget.Latest, true);
    const decl = (sf.statements[0] as ts.VariableStatement).declarationList.declarations[0];
    return { decl, init: decl.initializer! };
  };

  it("registerInstanceMethodsFromAST stores methods and brand under the declaration, per program", () => {
    const [program, rebuilt] = [ts.createProgram([], {}), ts.createProgram([], {})];
    const { decl, init } = firstInit(
      `const fn = (fa: number[], f: (a: number) => number) => fa.map(f);`
    );
    const astMethods = new Map<string, { node?: ts.Expression; params: string[] }>();
    astMethods.set("map", { node: init, params: ["fa", "f"] });
    registerInstanceMethodsFromAST(program, decl, "TestF", astMethods);

    // A watch rebuild reuses the SourceFile of an unchanged file, node for node.
    expect(getInstanceMethodsForDeclaration(rebuilt, decl)).toBeUndefined();
    const methods = getInstanceMethodsForDeclaration(program, decl);
    expect(methods!.brand).toBe("TestF");
    expect(methods!.methods.get("map")!.params).toEqual(["fa", "f"]);
    expect(methods!.methods.get("map")!.node).toBe(init);
  });

  it("an unregistered declaration has no entry", () => {
    const { decl } = firstInit(`const x = 1;`);
    expect(getInstanceMethodsForDeclaration(ts.createProgram([], {}), decl)).toBeUndefined();
  });

  it("getPrimitiveIntrinsicMethods returns undefined for an unknown name", () => {
    expect(getPrimitiveIntrinsicMethods("nonexistent_xyz_456")).toBeUndefined();
  });
});

// ============================================================================
// Primitive intrinsic registry — extracted from primitives.ts via reflection
// (PEP-052 Wave 7). See specialize.ts's "Primitive Typeclass Intrinsics"
// section for the mechanism: Function.prototype.toString() on the REAL
// primitives.ts exports, parsed back into an AST node — not a hand-written
// string, so there's nothing left to independently drift.
// ============================================================================

describe("primitive intrinsic registry (PEP-052 Wave 7 reflection extraction)", () => {
  // hashNumber/hashBigint's REAL bodies (primitives.ts) fall back to
  // `hashString.hash(...)` — a reference correctly bound when the function
  // actually runs (closed over its own module) but which would be an unbound
  // free identifier if inlined verbatim at a user's call site. The
  // registration-time free-identifier safety check rejects both; they are
  // deliberately NOT in this list. (An earlier draft of this wave inlined
  // them anyway, generating broken code with no `hashString` in scope — a
  // real bug caught by review.)
  const REGISTERED_INTRINSIC_NAMES = [
    "eqNumber",
    "eqString",
    "eqBoolean",
    "eqBigint",
    "ordNumber",
    "ordString",
    "ordBoolean",
    "ordBigint",
    "showNumber",
    "showString",
    "showBoolean",
    "showBigint",
    "hashBoolean",
    "hashString",
  ];

  for (const name of REGISTERED_INTRINSIC_NAMES) {
    it(`${name} is registered with a real AST node (not a source string)`, () => {
      const entry = getPrimitiveIntrinsicMethods(name);
      expect(entry).toBeDefined();
      expect(entry!.methods.size).toBeGreaterThan(0);
      for (const method of entry!.methods.values()) {
        expect(method.node).toBeDefined();
        expect(ts.isArrowFunction(method.node!)).toBe(true);
        expect(method.params.length).toBeGreaterThan(0);
      }
    });
  }

  it("rejects hashNumber/hashBigint at registration (their real bodies reference hashString, unbound at inline sites)", () => {
    expect(getPrimitiveIntrinsicMethods("hashNumber")).toBeUndefined();
    expect(getPrimitiveIntrinsicMethods("hashBigint")).toBeUndefined();
  });

  it("registry content is a direct function of primitives.ts's CURRENT live state, not a fixed/stale copy", async () => {
    // Genuinely proves reflection (not just "the final content happens to be
    // right"): re-derive each registered method's expected AST, independently
    // of specialize.ts's own loader, straight from primitives.ts's live
    // functions — then assert the registry's printed node is byte-identical.
    // Anything that could satisfy this without actually reflecting primitives.ts
    // (e.g. a hardcoded copy that happens to match today) would need to
    // continue matching this test after ANY edit to primitives.ts, which a
    // hand-written copy structurally cannot do.
    // Loosely typed: primitives.ts's namespace also exports generic HOFs
    // (showArray, etc.) that don't fit "record of plain functions" — this
    // test only ever indexes it by the curated REGISTERED_INTRINSIC_NAMES,
    // whose values genuinely are plain { methodName: (...) => ... } dicts.
    const primitivesMod: Record<string, unknown> = await import("./primitives.js");
    const printer = ts.createPrinter();
    const printNode = (node: ts.Node) =>
      printer.printNode(
        ts.EmitHint.Expression,
        node,
        ts.createSourceFile("t.ts", "", ts.ScriptTarget.Latest)
      );

    for (const name of REGISTERED_INTRINSIC_NAMES) {
      const entry = getPrimitiveIntrinsicMethods(name)!;
      const liveDict = primitivesMod[name] as Record<string, (...args: unknown[]) => unknown>;
      for (const [methodName, method] of entry.methods) {
        const liveFn = liveDict[methodName];
        const reparsed = ts.createSourceFile(
          "t.ts",
          `(${liveFn.toString()})`,
          ts.ScriptTarget.Latest,
          true
        );
        const liveExpr = (reparsed.statements[0] as ts.ExpressionStatement).expression;
        const liveNode = ts.isParenthesizedExpression(liveExpr) ? liveExpr.expression : liveExpr;
        expect(printNode(method.node!)).toBe(printNode(stripPositions(liveNode)));
      }
    }
  });

  it("showString/ordString reflect the FIXED bodies (JSON.stringify / non-locale compare) — the actual bugs this wave found and fixed in primitives.ts", () => {
    const printer = ts.createPrinter();
    const printNode = (node: ts.Node) =>
      printer.printNode(
        ts.EmitHint.Expression,
        node,
        ts.createSourceFile("t.ts", "", ts.ScriptTarget.Latest)
      );

    const showText = printNode(
      getPrimitiveIntrinsicMethods("showString")!.methods.get("show")!.node!
    );
    expect(showText).toContain("JSON.stringify");

    const compareText = printNode(
      getPrimitiveIntrinsicMethods("ordString")!.methods.get("compare")!.node!
    );
    expect(compareText).not.toContain("localeCompare");
  });
});

// ============================================================================
// Inline Failure Classification
// ============================================================================

describe("classifyInlineFailure", () => {
  /**
   * Helper to create a Block AST node from TypeScript source.
   */
  function parseBlock(body: string, modifier = ""): ts.Block {
    const source = `${modifier}function f() ${body}`;
    const sf = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true);
    const fn = sf.statements[0] as ts.FunctionDeclaration;
    return fn.body!;
  }

  it("returns null for simple return", () => {
    const block = parseBlock(`{ return 42; }`);
    expect(classifyInlineFailure(block)).toBeNull();
  });

  it("returns null for const + return", () => {
    const block = parseBlock(`{ const x = 1; return x; }`);
    expect(classifyInlineFailure(block)).toBeNull();
  });

  it("detects early return", () => {
    const block = parseBlock(`{ if (x) return 1; return 2; }`);
    const reason = classifyInlineFailure(block);
    expect(reason).toMatch(/early return/);
  });

  it("detects try/catch", () => {
    const block = parseBlock(`{ try { return 1; } catch(e) { return 2; } }`);
    expect(classifyInlineFailure(block)).toBe("try/catch");
  });

  it("detects for loop", () => {
    const block = parseBlock(`{ for (const i in obj) {} return 0; }`);
    expect(classifyInlineFailure(block)).toBe("loop");
  });

  it("detects while loop", () => {
    const block = parseBlock(`{ while (true) { break; } return 0; }`);
    expect(classifyInlineFailure(block)).toBe("loop");
  });

  it("detects do-while loop", () => {
    const block = parseBlock(`{ do { x--; } while (x > 0); return x; }`);
    expect(classifyInlineFailure(block)).toBe("loop");
  });

  it("detects a plain for (;;) loop", () => {
    const block = parseBlock(`{ for (let i = 0; i < 3; i++) { use(i); } return 0; }`);
    expect(classifyInlineFailure(block)).toBe("loop");
  });

  it("detects for-of loop", () => {
    const block = parseBlock(`{ for (const x of items) {} return 0; }`);
    expect(classifyInlineFailure(block)).toBe("loop");
  });

  it("detects mutable variable (let)", () => {
    const block = parseBlock(`{ let x = 0; return x; }`);
    expect(classifyInlineFailure(block)).toBe("mutable variable");
  });

  it.each(["using r = open();", "if (x) { using r = open(); }", "await using r = open();"])(
    "allows %s",
    (statement) => {
      const block = parseBlock(`{ ${statement} return x; }`, "async ");
      expect(classifyInlineFailure(block)).toBeNull();
    }
  );

  it("detects throw statement", () => {
    const block = parseBlock(`{ throw new Error("oops"); }`);
    expect(classifyInlineFailure(block)).toBe("throw statement");
  });

  it("detects no return statement", () => {
    const block = parseBlock(`{}`);
    expect(classifyInlineFailure(block)).toBe("no return statement");
  });

  it("allows const variable (not mutable)", () => {
    const block = parseBlock(`{ const x = 1; return x; }`);
    expect(classifyInlineFailure(block)).toBeNull();
  });

  it("detects statements with no return", () => {
    const block = parseBlock(`{ log("hello"); }`);
    expect(classifyInlineFailure(block)).toBe("no return statement");
  });

  it("detects nested try/catch in if statement", () => {
    const block = parseBlock(`{ if (x) { try { } catch(e) {} } return 0; }`);
    expect(classifyInlineFailure(block)).toBe("try/catch");
  });

  it("detects nested loop in if statement", () => {
    const block = parseBlock(`{ if (x) { for (const a of b) {} } return 0; }`);
    expect(classifyInlineFailure(block)).toBe("loop");
  });

  it.each([
    ["{ { while (x) f(); } return 0; }", "loop"],
    ["{ all: for (const a of b) f(); return 0; }", "loop"],
    ["{ if (x) { { do f(); while (x); } } return 0; }", "loop"],
    ["{ switch (x) { default: try { f(); } finally { g(); } } return 0; }", "try/catch"],
    ["{ const g = () => { while (x) f(); }; return g; }", null],
  ])("looks inside every statement, not inside a function: %s", (source, reason) => {
    expect(classifyInlineFailure(parseBlock(source))).toBe(reason);
  });
});

describe("classifyInlineFailureDetailed", () => {
  function parseBlock(body: string): ts.Block {
    const source = `function f() ${body}`;
    const sf = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true);
    const fn = sf.statements[0] as ts.FunctionDeclaration;
    return fn.body!;
  }

  it("provides canFlatten info for flattenable early returns", () => {
    const block = parseBlock(`{ if (x) { return 1; } return 2; }`);
    const result = classifyInlineFailureDetailed(block);
    expect(result).toEqual({ reason: "early return (flattenable)", canFlatten: true });
  });

  it("simple return is inlineable", () => {
    const block = parseBlock(`{ return 42; }`);
    const result = classifyInlineFailureDetailed(block);
    expect(result.reason).toBeNull();
    expect(result.canFlatten).toBe(false);
  });

  it("try/catch is not flattenable", () => {
    const block = parseBlock(`{ try { return 1; } catch(e) { return 2; } }`);
    const result = classifyInlineFailureDetailed(block);
    expect(result.reason).toBe("try/catch");
    expect(result.canFlatten).toBe(false);
  });
});

// ============================================================================
// getInlineFailureHelp
// ============================================================================

describe("getInlineFailureHelp", () => {
  const reasons: [InlineFailureReason, string][] = [
    ["early return", "Extract early-return"],
    ["early return (flattenable)", "ternary"],
    ["try/catch", "error handling"],
    ["loop", "Array methods"],
    ["mutable variable", "const bindings"],
    ["throw statement", "Result type"],
    ["no return statement", "Add a return statement"],
    ["expression statement", "side effects"],
  ];

  for (const [reason, advice] of reasons) {
    it(`provides help text for "${reason}"`, () => {
      expect(getInlineFailureHelp(reason)).toContain(advice);
    });
  }

  it("returns empty string for null (inlineable)", () => {
    expect(getInlineFailureHelp(null)).toBe("");
  });
});
