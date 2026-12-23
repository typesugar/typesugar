/**
 * End-to-end tests for the `grammar` tagged-template macro: run the real
 * transformer over a source file, then execute the emitted code.
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import { cloneNodeDeep } from "@typesugar/core";
import { grammarMacro } from "../macros.js";
import * as parserRuntime from "../index.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { transformCode } from "../../../transformer/dist/pipeline.js";

const FILE = path.resolve(__dirname, "../../__grammar_macro_input.ts");

function expand(src: string): { code: string; diagnostics: string[] } {
  const r = transformCode(src, { fileName: FILE });
  return {
    code: r.code,
    diagnostics: (r.diagnostics ?? []).map((d: any) =>
      typeof d.message === "string"
        ? d.message
        : ts.flattenDiagnosticMessageText(d.messageText, "\n")
    ),
  };
}

function run(code: string): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  const req = (id: string) => {
    if (id === "@typesugar/parser") return parserRuntime;
    throw new Error("unexpected require: " + id);
  };
  new Function("require", "module", "exports", js)(req, mod, mod.exports);
  return mod.exports;
}

/** Strict type errors and the .d.ts of `code` (`@typesugar/parser` resolved to this package's src). */
function compile(code: string): { errors: string[]; dts: string } {
  const pkgDir = path.resolve(__dirname, "../..");
  const fileName = path.join(pkgDir, "__grammar_macro_output.ts");
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    declaration: true,
    emitDeclarationOnly: true,
    skipLibCheck: true,
    types: [],
    baseUrl: pkgDir,
    paths: { "@typesugar/parser": ["src/index.ts"] },
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (f, v, ...rest) =>
    path.resolve(f) === fileName ? ts.createSourceFile(f, code, v, true) : read(f, v, ...rest);
  const exists = host.fileExists.bind(host);
  host.fileExists = (f) => path.resolve(f) === fileName || exists(f);
  let dts = "";
  host.writeFile = (f, text) => {
    if (f.endsWith("__grammar_macro_output.d.ts")) dts = text;
  };
  const program = ts.createProgram([fileName], options, host);
  const sourceFile = program.getSourceFile(fileName)!;
  const errors = ts
    .getPreEmitDiagnostics(program, sourceFile)
    .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
  program.emit(sourceFile, undefined, undefined, true);
  return { errors, dts };
}

function thrownBy(f: () => unknown): any {
  try {
    f();
  } catch (e) {
    return e;
  }
  throw new Error("did not throw");
}

/** The template of grammar`<raw>` as the parser gives it. */
function parsedTemplate(raw: string): ts.NoSubstitutionTemplateLiteral {
  const sf = ts.createSourceFile("t.ts", `grammar\`${raw}\``, ts.ScriptTarget.Latest, true);
  const call = (sf.statements[0] as ts.ExpressionStatement).expression;
  return (call as ts.TaggedTemplateExpression).template as ts.NoSubstitutionTemplateLiteral;
}

/** The parser the macro makes for `template`, from a context that refuses to parse code strings. */
function expandNode(template: ts.NoSubstitutionTemplateLiteral): any {
  const refuse = () => {
    throw new Error("the macro must build AST, not parse strings");
  };
  const ctx: any = {
    factory: ts.factory,
    parseExpression: refuse,
    parseStatements: refuse,
    reportError: (_node: ts.Node, message: string) => {
      throw new Error(message);
    },
    // No checker here, so the parser's type falls back to
    // `import("@typesugar/parser").Grammar<unknown>`, with a warning.
    reportWarning: () => {},
    ensureImport: (name: string) => ts.factory.createIdentifier(name),
  };
  const tag = ts.factory.createIdentifier("grammar");
  const out = grammarMacro.expand(
    ctx,
    ts.factory.createTaggedTemplateExpression(tag, undefined, template)
  );
  const text = ts
    .createPrinter()
    .printNode(
      ts.EmitHint.Expression,
      out as ts.Expression,
      ts.createSourceFile("o.ts", "", ts.ScriptTarget.Latest)
    );
  return run(`export const g = ${text};`).g;
}

const IDENT = `grammar\`
  ident  = letter (letter | digit)*
  letter = 'a'..'z' | 'A'..'Z' | '_'
  digit  = '0'..'9'
\``;

describe("grammar macro", () => {
  let expansion: ReturnType<typeof expand>;
  let compiled: ReturnType<typeof compile>;
  let exports: Record<string, any>;

  // One file for every case that only reads its output: a transform and a type check cost most of a second.
  beforeAll(() => {
    expansion = expand(`import { grammar } from "@typesugar/parser";
export const ident = ${IDENT};
export const all = ident.parseAll("abc");
export const everyForm = grammar\`
  start  = "(" item+ ")" | !"x" digit* | &"y" . | "y"?
  item   = letter (letter | digit)*
  letter = 'a'..'z'
  digit  = '0'..'9'
\`;
export const result = everyForm.parse("(ab1)");
`);
    compiled = compile(expansion.code);
    exports = run(expansion.code);
  });

  it("expands to an inline parser that works at runtime", () => {
    expect(expansion.diagnostics).toEqual([]);
    expect(expansion.code).not.toContain("grammar`");
    expect(exports.ident.startRule).toBe("ident");
    expect(exports.ident.parse("hello_42")).toMatchObject({ ok: true, pos: 8 });
    expect(exports.ident.rules.get("digit")).toEqual({ type: "charRange", from: "0", to: "9" });
    expect(exports.result.ok).toBe(true);
  });

  it("type-checks under strict, with parse's position optional", () => {
    expect(compiled.errors).toEqual([]);
  });

  it("declares the runtime tag's type: Grammar<unknown>, and parse's ParseResult", () => {
    expect(compiled.dts).not.toMatch(/\bany\b/);
    expect(compiled.dts).toMatch(/ident: import\("@typesugar\/parser"\)\.Grammar<unknown>;/);
    expect(compiled.dts).toMatch(/result: import\("@typesugar\/parser"\)\.ParseResult<unknown>;/);
    expect(compiled.dts).toMatch(/all: unknown;/);
  });

  it("throws ParseError from a file that doesn't import it", () => {
    const start = thrownBy(() => exports.ident.parseAll("42nope"));
    expect(start).toBeInstanceOf(parserRuntime.ParseError);
    expect(start).toMatchObject({ pos: 0, expected: "'a'..'z'", line: 1, col: 1 });
    const tail = thrownBy(() => exports.ident.parseAll("ab\n!"));
    expect(tail).toBeInstanceOf(parserRuntime.ParseError);
    expect(tail).toMatchObject({ pos: 2, expected: "end of input", line: 1, col: 3 });
  });

  it("builds the expansion without string->AST parsing", () => {
    expect(expandNode(parsedTemplate('a = "x" b\nb = "y"*')).parseAll("xyy")).toEqual([
      "x",
      ["y", "y"],
    ]);
  });

  it("reads escapes from a template another macro cloned or built", () => {
    const cloned = cloneNodeDeep(parsedTemplate("q = '\\'' \"\\\\\""));
    expect(expandNode(cloned).parseAll("'\\")).toEqual(["'", "\\"]);
    // Built from its cooked text, where the literal is one backslash.
    const built = ts.factory.createNoSubstitutionTemplateLiteral("q = '\\'");
    expect(expandNode(built).parseAll("\\")).toBe("\\");
  });
});

describe("grammar macro in a file with its own ParseError import, Map and a bad grammar", () => {
  let source: string;
  let expansion: ReturnType<typeof expand>;
  let exports: Record<string, any>;

  beforeAll(() => {
    source = `import { grammar, ParseError } from "@typesugar/parser";
class Map {}
export const userMap = new Map();
export const g = ${IDENT};
export const isParseError = (e: unknown) => e instanceof ParseError;
const y = '"y"';
export const quoted = grammar\`s = '\\'' "\\"" "\\\\" '\\\`' "\\u00e9" "\r\n"\`;
export const interpolated = () => grammar\`a = "x" \${y}\`;
`;
    expansion = expand(source);
    exports = run(expansion.code);
  });

  it("reads escapes and line ends as the runtime tag does", () => {
    expect(exports.quoted.parseAll("'\"\\`é\n")).toEqual(["'", '"', "\\", "`", "é", "\n"]);
    // The same source, not expanded, uses the runtime tag.
    expect([...exports.quoted.rules]).toEqual([...run(source).quoted.rules]);
  });

  it("reports interpolation once, as not supported", () => {
    expect(expansion.diagnostics).toHaveLength(1);
    expect(expansion.diagnostics[0]).toMatch(/interpolation.*not supported/i);
  });

  it("throws the ParseError the file imports", () => {
    const error = thrownBy(() => exports.g.parseAll("42"));
    expect(error).toBeInstanceOf(parserRuntime.ParseError);
    expect(exports.isParseError(error)).toBe(true);
  });

  it("keeps its rules in a real Map, not the file's own", () => {
    expect(exports.g.rules).toBeInstanceOf(globalThis.Map);
    expect(exports.g.rules.size).toBe(3);
  });
});
