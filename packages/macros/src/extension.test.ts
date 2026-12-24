/**
 * Tests for extension.ts — Standalone extension methods for concrete types.
 *
 * Covers:
 * - extensionAttribute: validation only; the target is returned unchanged and
 *   nothing is emitted or registered (PEP-060 D2).
 * - localExtensionDeclarations / findLocalExtensionMatches: what a file's own
 *   `@extension` declarations supply, decided from the declarations.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { createMacroContext } from "@typesugar/core";
import { extensionAttribute } from "./extension.js";
import {
  findLocalExtensionMatches,
  localExtensionDeclarations,
  mayHaveLocalExtension,
  type ExtensionImportEnv,
} from "./extension-imports.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createProgramFromSource(source: string): {
  program: ts.Program;
  sourceFile: ts.SourceFile;
  cleanup: () => void;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "extension-test-"));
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

/**
 * Run `extensionAttribute.expand` against the first matching target in the
 * source file. The selector picks the target node (function/namespace/var).
 */
function runExtensionAttribute(
  source: string,
  pick: (sf: ts.SourceFile) => ts.Declaration | undefined
): {
  nodes: ts.Node[];
  diagnostics: ReturnType<ReturnType<typeof createMacroContext>["getDiagnostics"]>;
  printed: string[];
} {
  const { program, sourceFile, cleanup } = createProgramFromSource(source);
  try {
    const target = pick(sourceFile);
    if (!target) {
      throw new Error("Test target not found in source");
    }

    let collected: ts.Node[] = [];
    let diags: ReturnType<ReturnType<typeof createMacroContext>["getDiagnostics"]> = [];
    const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
    const printed: string[] = [];

    const transformerFactory: ts.TransformerFactory<ts.SourceFile> = (transformContext) => {
      const ctx = createMacroContext(program, sourceFile, transformContext);
      const dummyDecorator = ts.factory.createDecorator(ts.factory.createIdentifier("extension"));
      const result = extensionAttribute.expand(ctx, dummyDecorator, target, []);
      collected = Array.isArray(result) ? result : [result];
      for (const n of collected) {
        printed.push(printer.printNode(ts.EmitHint.Unspecified, n, sourceFile));
      }
      diags = ctx.getDiagnostics();
      return (sf) => sf;
    };

    ts.transform(sourceFile, [transformerFactory]);

    return { nodes: collected, diagnostics: diags, printed };
  } finally {
    cleanup();
  }
}

/** Walk the file finding the first matching descendant. */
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

// ===========================================================================
// Macro metadata
// ===========================================================================

describe("macro metadata", () => {
  it("extensionAttribute is registered as an attribute macro named 'extension'", () => {
    expect(extensionAttribute.kind).toBe("attribute");
    expect(extensionAttribute.name).toBe("extension");
    expect(extensionAttribute.module).toBe("typesugar");
    expect(extensionAttribute.cacheable).toBe(false);
    expect(extensionAttribute.validTargets).toEqual(["function", "property"]);
  });
});

// ===========================================================================
// extensionAttribute on function declarations
// ===========================================================================

describe("extensionAttribute on function declarations", () => {
  it("emits TS9206 when the function declaration has no name", () => {
    // An anonymous function declaration can only appear via `export default`.
    const source = `export default function (n: number) { return n; }`;
    const { nodes, diagnostics } = runExtensionAttribute(source, (sf) =>
      sf.statements.find(ts.isFunctionDeclaration)
    );
    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].severity).toBe("error");
    expect(nodes.length).toBe(1);
    expect(ts.isFunctionDeclaration(nodes[0])).toBe(true);
  });

  it("emits TS9206 when the function has zero parameters", () => {
    const source = `export function noParams() { return 1; }`;
    const { nodes, diagnostics } = runExtensionAttribute(source, (sf) =>
      sf.statements.find(ts.isFunctionDeclaration)
    );
    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].severity).toBe("error");
    expect(nodes.length).toBe(1);
  });
});

// ===========================================================================
// extensionAttribute on variable declarations
// ===========================================================================

describe("extensionAttribute on variable declarations", () => {
  it("reports an error when the variable is not a function", () => {
    const source = `const notAFn = 42;`;
    const { diagnostics } = runExtensionAttribute(source, (sf) => {
      const v = sf.statements.find(ts.isVariableStatement)!;
      return v.declarationList.declarations[0];
    });
    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].severity).toBe("error");
    expect(diagnostics[0].message).toMatch(/must be a function/);
  });

  it("reports an error when the function variable has zero parameters", () => {
    const source = `const zeroArgs = (): number => 1;`;
    const { diagnostics } = runExtensionAttribute(source, (sf) => {
      const v = sf.statements.find(ts.isVariableStatement)!;
      return v.declarationList.declarations[0];
    });
    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].severity).toBe("error");
    expect(diagnostics[0].message).toMatch(/at least one parameter/);
  });
});

// ===========================================================================
// extensionAttribute on namespace declarations
// ===========================================================================

describe("extensionAttribute returns its target unchanged", () => {
  it("emits nothing besides an exported function (no runtime registration)", () => {
    const { nodes, printed, diagnostics } = runExtensionAttribute(
      `export function double(n: number): number { return n * 2; }`,
      (sf) => sf.statements.find(ts.isFunctionDeclaration)
    );
    expect(diagnostics).toEqual([]);
    expect(nodes).toHaveLength(1);
    expect(printed.join("\n")).not.toContain("__typesugar_registerExtension");
  });

  it("emits nothing besides an exported namespace", () => {
    const { nodes, diagnostics } = runExtensionAttribute(
      `export namespace NumOps { export function inc(n: number) { return n + 1; } }`,
      (sf) => sf.statements.find(ts.isModuleDeclaration)
    );
    expect(diagnostics).toEqual([]);
    expect(nodes).toHaveLength(1);
    expect(ts.isModuleDeclaration(nodes[0])).toBe(true);
  });
});

// ===========================================================================
// extensionAttribute on invalid targets
// ===========================================================================

describe("extensionAttribute on invalid targets", () => {
  it("reports an error for an unsupported target (class declaration)", () => {
    const source = `export class Foo { x = 1; }`;
    const { nodes, diagnostics } = runExtensionAttribute(source, (sf) =>
      sf.statements.find(ts.isClassDeclaration)
    );
    expect(diagnostics.length).toBe(1);
    expect(diagnostics[0].severity).toBe("error");
    expect(diagnostics[0].message).toMatch(
      /can only be applied to functions, arrow function variables, const objects of functions, or namespaces/
    );
    expect(nodes.length).toBe(1);
    expect(ts.isClassDeclaration(nodes[0])).toBe(true);
  });
});

// ===========================================================================
// Same-file @extension declarations (PEP-060 D2)
// ===========================================================================

function withChecker<T>(
  source: string,
  fn: (env: ExtensionImportEnv, sf: ts.SourceFile, warnings: string[]) => T
): T {
  const { program, sourceFile, cleanup } = createProgramFromSource(source);
  try {
    const warnings: string[] = [];
    return fn(
      {
        checker: program.getTypeChecker(),
        program,
        sourceFile,
        warn: (_n, m) => warnings.push(m),
      },
      sourceFile,
      warnings
    );
  } finally {
    cleanup();
  }
}

/** The receiver and call of the `recv.method(...)` call in the last statement. */
function lastCall(sf: ts.SourceFile): { call: ts.CallExpression; receiver: ts.Expression } {
  const call = findFirst(
    sf.statements[sf.statements.length - 1],
    (n): n is ts.CallExpression =>
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
  )!;
  return { call, receiver: (call.expression as ts.PropertyAccessExpression).expression };
}

function localMatches(source: string, method: string) {
  return withChecker(source, (env, sf, warnings) => {
    const { call, receiver } = lastCall(sf);
    const matches = findLocalExtensionMatches(
      env,
      call,
      method,
      env.checker.getTypeAtLocation(receiver),
      call.arguments.length + 1
    );
    return { matches: matches.map((m) => m.ext), warnings };
  });
}

describe("localExtensionDeclarations", () => {
  it("finds marked functions, consts and namespaces", () => {
    const src = [
      `/** @extension */ export function a(n: number) { return n; }`,
      `/** @extension */ const b = (n: number) => n;`,
      `/** @extension */ export namespace NS { export function c(n: number) { return n; } function hidden(n: number) { return n; } }`,
      `/** not a tag: @extension */ function d(n: number) { return n; }`,
    ].join("\n");
    withChecker(src, (_env, sf) => {
      const decls = localExtensionDeclarations(sf);
      expect(decls.map((d) => d.name.text)).toEqual(["a", "b", "NS"]);
      expect([...decls[2].members!]).toEqual(["c"]);
    });
  });
});

describe("localExtensionDeclarations: a marked const that is not a function", () => {
  it("lists an object literal's members, and leaves other values to the checker", () => {
    const src = [
      `/** @extension */ const a = { x: (n: number) => n, y(n: number) { return n; }, "z": 1 } as const;`,
      `/** @extension */ const b = { ...a };`,
      `/** @extension */ const c = Object.freeze({ x: (n: number) => n });`,
      `/** @extension */ let d = { x: (n: number) => n };`,
      `/** @extension */ let e = Object.assign((n: number) => n);`,
    ].join("\n");
    withChecker(src, (env, sf) => {
      const decls = localExtensionDeclarations(sf);
      expect(decls.map((d) => [d.name.text, d.isObject, d.members && [...d.members]])).toEqual([
        ["a", true, ["x", "y", "z"]],
        ["b", true, undefined],
        ["c", undefined, undefined],
        // Not `d`: a `let` object may be another one by the time of the call.
        ["e", false, undefined],
      ]);
      expect(mayHaveLocalExtension(sf, "x", env)).toBe(true);
      // Only a value whose members aren't written out has its type asked.
      expect(mayHaveLocalExtension(sf, "nope", env)).toBe(false);
      expect(mayHaveLocalExtension(sf, "toString", env)).toBe(false);
    });
  });
});

describe("findLocalExtensionMatches", () => {
  it("matches a marked function whose first parameter accepts the receiver", () => {
    const { matches } = localMatches(
      `/** @extension */ function clamp(n: number, lo: number, hi: number) { return n; }\n` +
        `const x = 5; (x as any as number).clamp(0, 1);`,
      "clamp"
    );
    expect(matches).toEqual([{ methodName: "clamp", forType: "", qualifier: undefined }]);
  });

  it("decides the receiver by type, not by name: a Point extension does not serve a number", () => {
    const { matches } = localMatches(
      `interface Point { x: number }\n` +
        `/** @extension */ function norm(p: Point) { return p.x; }\n` +
        `declare const m: number; m.norm();`,
      "norm"
    );
    expect(matches).toEqual([]);
  });

  it("a parameter of the same name shadows the declaration", () => {
    const { matches } = localMatches(
      `/** @extension */ function clamp(n: number, lo: number) { return n; }\n` +
        `function f(clamp: unknown, x: number) { return x.clamp(0); }`,
      "clamp"
    );
    expect(matches).toEqual([]);
  });

  it("an @extension namespace supplies its exported members, qualified", () => {
    const { matches } = localMatches(
      `/** @extension */ namespace NumOps { export function twice(n: number) { return n * 2; } }\n` +
        `declare const x: number; x.twice();`,
      "twice"
    );
    expect(matches).toEqual([{ methodName: "twice", forType: "", qualifier: "NumOps" }]);
  });

  it("a receiver's own callable method wins", () => {
    const { matches } = localMatches(
      `/** @extension */ function toFixed(n: number) { return "x"; }\n` +
        `declare const x: number; x.toFixed();`,
      "toFixed"
    );
    expect(matches).toEqual([]);
  });
});
