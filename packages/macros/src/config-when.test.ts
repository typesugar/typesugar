/**
 * Tests for config-when.ts — the config.when macro.
 *
 * Covers:
 * - configWhenMacro (expression):
 *   * Condition true → returns the wrapped expression / invokes arrow.
 *   * Condition false → returns `undefined` identifier.
 *   * Condition false with else branch → returns the else expression.
 *   * Missing config key (falsy default).
 *   * Nested-path access (`features.x.y`).
 *   * Boolean / string / number value evaluation.
 *   * Equality predicates (`contracts.mode == 'full'`).
 *   * Arity errors (too few / too many args).
 *   * Non-string-literal condition error.
 * - State isolation: config.reset() in beforeEach/afterEach.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { createMacroContext, config } from "@typesugar/core";
import { configWhenMacro } from "./config-when.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createProgramFromSource(source: string): {
  program: ts.Program;
  sourceFile: ts.SourceFile;
  cleanup: () => void;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "config-when-test-"));
  const filePath = path.join(tmpDir, "test.ts");
  fs.writeFileSync(filePath, source);

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
  };

  const host = ts.createCompilerHost(options);
  const program = ts.createProgram([filePath], options, host);
  const sourceFile = program.getSourceFile(filePath)!;

  return {
    program,
    sourceFile,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function findFirst<T extends ts.Node>(root: ts.Node, pred: (n: ts.Node) => n is T): T | undefined {
  let found: T | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (pred(n)) {
      found = n;
      return;
    }
    n.forEachChild(visit);
  };
  visit(root);
  return found;
}

/**
 * Build a source file containing `configWhen(...)` as a call expression, then
 * invoke configWhenMacro.expand on the parsed call. Returns the expanded
 * expression plus diagnostics.
 */
function runExpressionMacro(source: string): {
  expanded: ts.Expression;
  diagnostics: ReturnType<ReturnType<typeof createMacroContext>["getDiagnostics"]>;
  printed: string;
} {
  const { program, sourceFile, cleanup } = createProgramFromSource(source);
  try {
    const callExpr = findFirst(
      sourceFile,
      (n): n is ts.CallExpression =>
        ts.isCallExpression(n) &&
        ts.isIdentifier(n.expression) &&
        n.expression.text === "configWhen"
    );
    if (!callExpr) throw new Error("configWhen call not found in source");

    let expanded: ts.Expression = ts.factory.createVoidZero();
    let diagnostics: ReturnType<ReturnType<typeof createMacroContext>["getDiagnostics"]> = [];
    const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
    let printed = "";

    const transformerFactory: ts.TransformerFactory<ts.SourceFile> = (transformContext) => {
      const ctx = createMacroContext(program, sourceFile, transformContext);
      expanded = ts.skipPartiallyEmittedExpressions(
        configWhenMacro.expand(ctx, callExpr, callExpr.arguments)
      ) as ts.Expression;
      diagnostics = ctx.getDiagnostics();
      printed = printer.printNode(ts.EmitHint.Unspecified, expanded, sourceFile);
      return (sf) => sf;
    };

    ts.transform(sourceFile, [transformerFactory]);
    return { expanded, diagnostics, printed };
  } finally {
    cleanup();
  }
}

// ---------------------------------------------------------------------------
// State isolation: reset config before/after each test
// ---------------------------------------------------------------------------

beforeEach(() => {
  config.reset();
});

afterEach(() => {
  config.reset();
});

// ===========================================================================
// macro metadata
// ===========================================================================

describe("macro metadata", () => {
  it("configWhenMacro is an expression macro named 'config.when'", () => {
    expect(configWhenMacro.kind).toBe("expression");
    expect(configWhenMacro.name).toBe("config.when");
    expect(configWhenMacro.module).toBe("@typesugar/core");
  });
});

// ===========================================================================
// configWhenMacro — expression form
// ===========================================================================

describe("configWhenMacro (expression)", () => {
  it("returns the then expression when the boolean condition is true", () => {
    config.set({ debug: true });
    const source = `const r = configWhen("debug", 42, 7);`;
    const { expanded, diagnostics, printed } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect(ts.isNumericLiteral(expanded)).toBe(true);
    expect((expanded as ts.NumericLiteral).text).toBe("42");
    expect(printed).toBe("42");
  });

  it("accepts a condition in backticks", () => {
    config.set({ debug: true });
    const source = `const r = configWhen(\`debug\`, 42, 7);`;
    const { expanded, diagnostics, printed } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect(ts.isNumericLiteral(expanded)).toBe(true);
    expect((expanded as ts.NumericLiteral).text).toBe("42");
    expect(printed).toBe("42");
  });

  it("returns the else expression when the condition is false", () => {
    config.set({ debug: false });
    const source = `const r = configWhen("debug", 42, 7);`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect(ts.isNumericLiteral(expanded)).toBe(true);
    expect((expanded as ts.NumericLiteral).text).toBe("7");
  });

  it("returns the identifier `undefined` when the condition is false and no else branch supplied", () => {
    config.set({ debug: false });
    const source = `const r = configWhen("debug", 42);`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect(ts.isIdentifier(expanded)).toBe(true);
    expect((expanded as ts.Identifier).text).toBe("undefined");
  });

  it("treats a missing config key as falsy (no diagnostic, returns undefined)", () => {
    const source = `const r = configWhen("missing.key", 1);`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect(ts.isIdentifier(expanded)).toBe(true);
    expect((expanded as ts.Identifier).text).toBe("undefined");
  });

  it("supports nested dotted paths in the condition", () => {
    // features is typed as Record<string, boolean>; use it for nested truthy.
    config.set({ features: { experimental: true } });
    const source = `const r = configWhen("features.experimental", "on", "off");`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect(ts.isStringLiteral(expanded)).toBe(true);
    expect((expanded as ts.StringLiteral).text).toBe("on");
  });

  it("treats string config values as truthy", () => {
    config.set({ mode: "production" } as never);
    const source = `const r = configWhen("mode", 1, 2);`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect((expanded as ts.NumericLiteral).text).toBe("1");
  });

  it("treats numeric zero as falsy", () => {
    config.set({ count: 0 } as never);
    const source = `const r = configWhen("count", 1, 2);`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect((expanded as ts.NumericLiteral).text).toBe("2");
  });

  it("supports equality predicates (== 'value')", () => {
    config.set({ contracts: { mode: "full" } });
    const source = `const r = configWhen("contracts.mode == 'full'", "verbose", "quiet");`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect((expanded as ts.StringLiteral).text).toBe("verbose");
  });

  it("invokes an arrow-function then-branch when the condition is true", () => {
    config.set({ debug: true });
    const source = `const r = configWhen("debug", () => 99);`;
    const { expanded, diagnostics, printed } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect(ts.isCallExpression(expanded)).toBe(true);
    const call = expanded as ts.CallExpression;
    expect(ts.isParenthesizedExpression(call.expression)).toBe(true);
    expect(call.arguments.length).toBe(0);
    expect(printed.replace(/\s+/g, "")).toBe("(()=>99)()");
  });

  it("invokes an arrow-function else-branch when the condition is false", () => {
    config.set({ debug: false });
    const source = `const r = configWhen("debug", 1, () => 99);`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics).toEqual([]);
    expect(ts.isCallExpression(expanded)).toBe(true);
    expect(ts.isParenthesizedExpression((expanded as ts.CallExpression).expression)).toBe(true);
  });

  it("reports an error and returns the original call when too few arguments are given", () => {
    const source = `const r = configWhen("debug");`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].severity).toBe("error");
    expect(diagnostics[0].message).toMatch(/2-3 arguments/);
    // Returns the original CallExpression untouched.
    expect(ts.isCallExpression(expanded)).toBe(true);
  });

  it("reports an error and returns the original call when too many arguments are given", () => {
    const source = `const r = configWhen("debug", 1, 2, 3);`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].severity).toBe("error");
    expect(ts.isCallExpression(expanded)).toBe(true);
  });

  it("reports an error when the condition argument is not a string literal", () => {
    const source = `const cond = "debug"; const r = configWhen(cond, 1, 2);`;
    const { expanded, diagnostics } = runExpressionMacro(source);

    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].severity).toBe("error");
    expect(diagnostics[0].message).toMatch(/string literal/);
    expect(ts.isCallExpression(expanded)).toBe(true);
  });
});

describe("configWhenMacro unsupported condition (review: ConfigConditionError)", () => {
  it("reports ConfigConditionError via ctx.reportError at the call site", () => {
    config.set({ level: 3 });
    const { printed, diagnostics } = runExpressionMacro(`const r = configWhen("level > 1", 1, 2);`);
    expect(
      diagnostics.some(
        (d) => d.severity === "error" && /Unsupported config condition/.test(d.message)
      )
    ).toBe(true);
    expect(printed).toContain("configWhen(");
  });
});
