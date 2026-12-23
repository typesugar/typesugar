/**
 * A caught type-checker failure that degrades leaves a visible trace
 * (CLAUDE.md "Calling the type checker on macro-generated nodes"; review 8):
 * hkt's type-function test, typeInfo's method signatures, the deferral check
 * behind `companionAssignedBefore`, the free-name scan behind `@impl`
 * inlining (`methodInlineSymbols`), the default-type-argument match behind
 * instance resolution, an instance's alias resolution before inlining, and
 * `@reflect`'s metadata. Each runs on a real program whose checker is
 * wrapped to throw where the test says.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { createMacroContext, type MacroContext } from "@typesugar/core";
import { resolveTypeConstructorViaTypeChecker } from "./hkt.js";
import { typeInfoMacro, reflectAttribute } from "./reflect.js";
import { companionAssignedBefore, isDefaultInstantiation } from "./instance-resolver.js";
import { methodInlineSymbols, tryExtractInstanceFromSource } from "./instance-extraction.js";

interface Fixture {
  program: ts.Program;
  sourceFile: ts.SourceFile;
  cleanup: () => void;
}

function programOf(source: string): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checker-failure-"));
  const file = path.join(dir, "test.ts");
  fs.writeFileSync(file, source);
  const program = ts.createProgram([file], {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    types: [],
  });
  return {
    program,
    sourceFile: program.getSourceFile(file)!,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/** `checker` with `method` throwing whenever `when` holds for its arguments. */
function throwing(
  checker: ts.TypeChecker,
  method: keyof ts.TypeChecker,
  when: (...args: unknown[]) => boolean = () => true
): ts.TypeChecker {
  return new Proxy(checker, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop !== method || typeof value !== "function") {
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (...args: unknown[]) => {
        if (when(...args)) throw new Error(`boom-${String(method)}`);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/** A macro context over `fixture` whose checker is `checker`; returns it and its warnings. */
function withContext<T>(
  fixture: Fixture,
  checker: ts.TypeChecker,
  run: (ctx: MacroContext) => T
): { result: T; warnings: string[] } {
  const program = new Proxy(fixture.program, {
    get(target, prop, receiver) {
      if (prop === "getTypeChecker") return () => checker;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  let result!: T;
  let warnings: string[] = [];
  ts.transform(fixture.sourceFile, [
    (transformContext) => {
      const ctx = createMacroContext(program, fixture.sourceFile, transformContext);
      result = run(ctx);
      warnings = ctx
        .getDiagnostics()
        .filter((d) => d.severity === "warning")
        .map((d) => d.message);
      return (sf) => sf;
    },
  ]);
  return { result, warnings };
}

function find<T extends ts.Node>(root: ts.Node, pred: (n: ts.Node) => n is T): T {
  let found: T | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (pred(n)) found = n;
    else ts.forEachChild(n, visit);
  };
  visit(root);
  if (!found) throw new Error("node not found");
  return found;
}

/** The nodes an attribute macro returned, as text. */
function printed(result: ts.Node | ts.Node[]): string {
  const file = ts.createSourceFile("out.ts", "", ts.ScriptTarget.Latest);
  const printer = ts.createPrinter();
  // The last node is the generated one.
  return printer.printNode(ts.EmitHint.Unspecified, [result].flat().at(-1)!, file);
}

describe("a caught checker failure that degrades is reported", () => {
  it("hkt: a type the checker can't read is treated as a data type, with a warning", () => {
    const fx = programOf(`export interface Box<A> { readonly value: A }\n`);
    try {
      const checker = throwing(fx.program.getTypeChecker(), "getDeclaredTypeOfSymbol");
      const { result, warnings } = withContext(fx, checker, (ctx) =>
        resolveTypeConstructorViaTypeChecker(ctx, "Box")
      );
      expect(result?.isTypeFunction).toBe(false);
      expect(warnings.join("\n")).toMatch(
        /treated 'Box' as a data type.*boom-getDeclaredTypeOfSymbol/
      );
    } finally {
      fx.cleanup();
    }
  });

  it("typeInfo: a method whose signature the checker fails on is named in a warning", () => {
    const fx = programOf(
      `declare function typeInfo<T>(): unknown;
class Calc { label = "c"; add(a: number, b: number): number { return a + b; } }
const t = typeInfo<Calc>();\n`
    );
    try {
      // Fields are typed at their declarations; methods at the call.
      const checker = throwing(
        fx.program.getTypeChecker(),
        "getTypeOfSymbolAtLocation",
        (_symbol, location) => ts.isCallExpression(location as ts.Node)
      );
      const call = find(
        fx.sourceFile,
        (n): n is ts.CallExpression => ts.isCallExpression(n) && !!n.typeArguments
      );
      const { warnings } = withContext(fx, checker, (ctx) =>
        typeInfoMacro.expand(ctx, call, call.arguments)
      );
      expect(warnings.join("\n")).toMatch(/typeInfo<Calc>\(\) left out method 'add'/);
    } finally {
      fx.cleanup();
    }
  });

  it("companionAssignedBefore: a member reference the checker can't resolve is reported", () => {
    const fx = programOf(
      `class C { m() { return P.Eq; } }
new C().m();
/** @derive(Eq) */
interface P { x: number }
declare namespace P { const Eq: unknown; }
`
    );
    try {
      const checker = throwing(
        fx.program.getTypeChecker(),
        "getSymbolAtLocation",
        (node) =>
          ts.isIdentifier(node as ts.Node) &&
          (node as ts.Identifier).text === "m" &&
          ts.isPropertyAccessExpression((node as ts.Node).parent)
      );
      const useSite = find(
        fx.sourceFile,
        (n): n is ts.Identifier => ts.isIdentifier(n) && n.text === "P"
      );
      const decl = find(fx.sourceFile, ts.isInterfaceDeclaration);
      const failures: string[] = [];
      const assigned = companionAssignedBefore(useSite, decl, checker, (_n, e, what) =>
        failures.push(`${what}: ${e}`)
      );
      expect(assigned).toBe(false); // the conservative answer: it may run first
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatch(/member reference.*boom-getSymbolAtLocation/);
    } finally {
      fx.cleanup();
    }
  });

  it("methodInlineSymbols: a body the checker can't read isn't inlined, and says so", () => {
    const fx = programOf(
      `const helper = (n: number) => n + 1;
export const inst = { f: (x: number) => helper(x) };\n`
    );
    try {
      const checker = throwing(
        fx.program.getTypeChecker(),
        "getSymbolAtLocation",
        (node) => ts.isIdentifier(node as ts.Node) && (node as ts.Identifier).text === "helper"
      );
      const fn = find(
        fx.sourceFile,
        (n): n is ts.ArrowFunction => ts.isArrowFunction(n) && ts.isPropertyAssignment(n.parent)
      );
      const failures: string[] = [];
      const host = { typeChecker: checker, program: fx.program };
      const symbols = methodInlineSymbols(host, fn, fx.sourceFile, (_n, e) =>
        failures.push(String(e))
      );
      expect(symbols).toBeUndefined();
      expect(failures).toEqual(["Error: boom-getSymbolAtLocation"]);
    } finally {
      fx.cleanup();
    }
  });

  it("isDefaultInstantiation: a declaration the checker can't resolve is no match, with a warning", () => {
    const fx = programOf(
      `export interface Box<A = string> { readonly value: A }
declare const a: Box;
declare const b: Box<string>;
`
    );
    try {
      const real = fx.program.getTypeChecker();
      const typeOf = (name: string) =>
        real.getTypeAtLocation(
          find(fx.sourceFile, (n): n is ts.Identifier => ts.isIdentifier(n) && n.text === name)
        );
      const box = find(fx.sourceFile, ts.isInterfaceDeclaration);
      const declared = real.getDeclaredTypeOfSymbol(real.getSymbolAtLocation(box.name)!);
      const inst = typeOf("b");
      const failures: string[] = [];
      const report = (_n: ts.Node, e: unknown, what: string) => failures.push(`${what}: ${e}`);
      expect(isDefaultInstantiation(real, inst, declared, report)).toBe(true);
      expect(failures).toEqual([]);
      const checker = throwing(real, "getTypeFromTypeNode");
      expect(isDefaultInstantiation(checker, inst, declared, report)).toBe(false);
      expect(failures).toEqual([
        "matching 'Box' against its default type arguments: Error: boom-getTypeFromTypeNode",
      ]);
    } finally {
      fx.cleanup();
    }
  });

  it("tryExtractInstanceFromSource: an import alias the checker can't follow isn't inlined, and says so", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checker-failure-"));
    try {
      fs.writeFileSync(
        path.join(dir, "inst.ts"),
        `/** @impl Show<number> */\nexport const showNum = { show: (n: number) => String(n) };\n`
      );
      const file = path.join(dir, "main.ts");
      fs.writeFileSync(file, `import { showNum } from "./inst";\nexport const s = showNum;\n`);
      const program = ts.createProgram([file], {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        noEmit: true,
        types: [],
      });
      const fx = { program, sourceFile: program.getSourceFile(file)!, cleanup: () => {} };
      const ref = find(
        fx.sourceFile.statements[1],
        (n): n is ts.Identifier => ts.isIdentifier(n) && n.text === "showNum"
      );
      const ok = withContext(fx, program.getTypeChecker(), (ctx) =>
        tryExtractInstanceFromSource(ctx, ref)
      );
      expect(ok.result?.methods.has("show")).toBe(true);
      const { result, warnings } = withContext(
        fx,
        throwing(program.getTypeChecker(), "getAliasedSymbol"),
        (ctx) => tryExtractInstanceFromSource(ctx, ref)
      );
      expect(result).toBeUndefined();
      expect(warnings.join("\n")).toMatch(
        /did not inline an instance method.*boom-getAliasedSymbol.*calls go through the instance/
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("@reflect: fields the checker can't read are named in one warning", () => {
    const fx = programOf(`interface User { id: number; name: string }\n`);
    try {
      const decl = find(fx.sourceFile, ts.isInterfaceDeclaration);
      const checker = throwing(fx.program.getTypeChecker(), "getTypeOfSymbolAtLocation");
      const { warnings } = withContext(fx, checker, (ctx) =>
        reflectAttribute.expand(ctx, undefined as unknown as ts.Decorator, decl, [])
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(
        /@reflect on 'User' left out the type of 'id' \(shown as "unknown"\), the type of 'name'.*boom-getTypeOfSymbolAtLocation/
      );
      const whole = withContext(
        fx,
        throwing(fx.program.getTypeChecker(), "getTypeAtLocation"),
        (ctx) => reflectAttribute.expand(ctx, undefined as unknown as ts.Decorator, decl, [])
      );
      expect(whole.warnings.join("\n")).toMatch(
        /@reflect on 'User' left out every field and method/
      );
      expect(printed(whole.result)).toContain('kind: "interface"');
    } finally {
      fx.cleanup();
    }
  });

  it("@reflect: a type whose members or variants the checker can't read is reported", () => {
    for (const [source, method, left] of [
      [`type F = { (a: number): string; x: 1 };`, "getPropertiesOfType", "every field and method"],
      [`type U = { a: 1 } | { a: 2 };`, "typeToString", "every variant"],
    ] as const) {
      const fx = programOf(`${source}\n`);
      try {
        const decl = find(fx.sourceFile, ts.isTypeAliasDeclaration);
        const { warnings } = withContext(fx, throwing(fx.program.getTypeChecker(), method), (ctx) =>
          reflectAttribute.expand(ctx, undefined as unknown as ts.Decorator, decl, [])
        );
        expect(warnings, source).toHaveLength(1);
        expect(warnings[0]).toContain(left);
      } finally {
        fx.cleanup();
      }
    }
  });
});
