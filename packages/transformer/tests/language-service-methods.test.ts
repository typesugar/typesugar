/**
 * TypeScript sees the expanded code, so a LanguageService method that passes
 * on TypeScript's answer returns positions and edits for a text the user
 * doesn't have. These tests go through every method and check its answers on
 * an expanded file against plain TypeScript's on the source.
 */
import { describe, it, expect, vi } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import init from "../src/language-service.js";
import { defineExpressionMacro, globalRegistry } from "@typesugar/core";
import "@typesugar/macros";

/** A project's own macro, imported from one of its files. */
globalRegistry.register(
  defineExpressionMacro({
    name: "triple",
    expand: (ctx, _call, [n]) => ctx.factory.createNumericLiteral(3 * Number(n.getText())),
  })
);

// In this package, so that `@typesugar/macros` resolves; the project is outside
// it, because the plugin leaves this package alone.
const DIR = path.resolve(__dirname, "../__virtual_editor_methods__");
const PROJECT = path.resolve(__dirname, "../../../__virtual_editor_methods__");
const MAIN = path.join(DIR, "main.ts");
const PIPE = path.join(DIR, "pipe.ts");
const PRELUDE = path.join(DIR, "prelude.ts");
const NEW_PIPE = path.join(DIR, "tube.ts");
const NEW_PRELUDE = path.join(DIR, "macros.ts");

const FORMAT: ts.FormatCodeSettings = ts.getDefaultFormatCodeSettings("\n");

/** Expansion removes the macros' imports and lengthens the interface, so every later position moves. */
const SOURCE = `import { unused } from "./pipe";
import { pipe } from "./pipe";
import { triple } from "./prelude";
import { fieldNames } from "@typesugar/macros";

/** A user. */
export interface User { id: number; name: string }

export const names = fieldNames<User>();
export const nine = triple(3);

// TODO: shorten
/** Greets a {@link User}, for {@link outer}. */
export function   greet(u: User): string {
      return pipe(u.name);
}

export function outer() { return greet({ id: 1, name: "x" }); }
outer();
`;

function sources(main = SOURCE): Map<string, string> {
  return new Map([
    [MAIN, main],
    [PIPE, "export const pipe = (s: string) => s;\nexport const unused = 1;\n"],
    [PRELUDE, "export declare function triple(n: number): number;\n"],
  ]);
}

function createHost(files: Map<string, string>): ts.LanguageServiceHost {
  return {
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
    }),
    getScriptFileNames: () => [...files.keys()],
    getScriptVersion: () => "1",
    getScriptSnapshot: (f) => {
      const text = files.get(f) ?? ts.sys.readFile(f);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => DIR,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (f) => files.has(f) || ts.sys.fileExists(f),
    readFile: (f) => files.get(f) ?? ts.sys.readFile(f),
  };
}

function createPlugin(
  files: Map<string, string>,
  projectName = path.join(PROJECT, "tsconfig.json"),
  service?: ts.LanguageService
) {
  const host = createHost(files);
  const languageService = service ?? ts.createLanguageService(host);
  const info = {
    languageService,
    languageServiceHost: host,
    project: {
      getProjectName: () => projectName,
      getCompilerOptions: () => host.getCompilationSettings(),
      getFileNames: () => [...files.keys()],
      getCurrentDirectory: () => DIR,
      projectService: { logger: { info: vi.fn(), msg: vi.fn() } },
      markAsDirty: vi.fn(),
    },
    serverHost: {},
    config: {},
  } as unknown as ts.server.PluginCreateInfo;
  return { proxy: init({ typescript: ts }).create(info), languageService, host };
}

function apply(text: string, changes: readonly ts.TextChange[]): string {
  return [...changes]
    .sort((a, b) => b.span.start - a.span.start)
    .reduce(
      (out, { span, newText }) =>
        out.slice(0, span.start) + newText + out.slice(span.start + span.length),
      text
    );
}

const textOf = (span: ts.TextSpan) => SOURCE.slice(span.start, span.start + span.length);

type AnyMethod = (...args: unknown[]) => unknown;
const methodsOf = (service: ts.LanguageService) => service as unknown as Record<string, AnyMethod>;

/** TypeScript's own answer is right for these: it has no position in it. */
const NO_POSITION = [
  "applyCodeActionCommand",
  "cleanupSemanticCache",
  "clearSourceMapperCache",
  "dispose",
  "getAutoImportProvider",
  "getCompilerOptionsDiagnostics",
  "getCurrentProgram",
  "getEmitOutput",
  "getNonBoundSourceFile",
  "getProgram",
  "getSourceMapper",
  "getSupportedCodeFixes",
];

/** Every span in an answer, as text. TypeScript has no counterpart for typesugar's own diagnostics. */
function spansIn(answer: unknown): string[] {
  const spans = new Set<string>();
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    const { start, length, text, source } = value as Record<string, unknown>;
    if (source === "typesugar") return;
    if (typeof text === "string" && "statements" in value) return; // a SourceFile
    if (typeof start === "number" && typeof length === "number") {
      spans.add(`${start}+${length} ${JSON.stringify(textOf({ start, length }))}`);
    }
    Object.values(value).forEach(visit);
  };
  visit(answer);
  return [...spans].sort();
}

describe("every LanguageService method", () => {
  const { proxy } = createPlugin(sources());
  const plain = ts.createLanguageService(createHost(sources()));
  const methods = Object.keys(plain);
  const at = (text: string) => SOURCE.indexOf(text);
  const range = (text: string) => ({ pos: at(text), end: at(text) + text.length });
  const whole = { start: 0, length: SOURCE.length };
  const greet = at("greet(u");
  const outer = at("outer() {");
  const statement = range('export function outer() { return greet({ id: 1, name: "x" }); }');

  /** A call of each method that takes or returns a position, on the expanded file. */
  const CALLS: Record<string, unknown[]> = {
    commentSelection: [MAIN, statement],
    findReferences: [MAIN, greet],
    findRenameLocations: [MAIN, greet, false, false, {}],
    getApplicableRefactors: [MAIN, statement, {}, "invoked"],
    getBraceMatchingAtPosition: [MAIN, at("{ return greet")],
    getBreakpointStatementAtPosition: [MAIN, at("return pipe")],
    getCodeFixesAtPosition: [MAIN, at("unused"), at("unused") + 6, [6133], FORMAT, {}],
    getCombinedCodeFix: [{ type: "file", fileName: MAIN }, "unusedIdentifier_delete", FORMAT, {}],
    getCompletionEntryDetails: [MAIN, at("greet({") + 5, "greet", FORMAT, undefined, {}, undefined],
    getCompletionEntrySymbol: [MAIN, at("greet({") + 5, "greet", undefined, {}],
    getCompletionsAtPosition: [MAIN, at("greet({") + 5, {}, FORMAT],
    getDefinitionAndBoundSpan: [MAIN, at("greet({")],
    getDefinitionAtPosition: [MAIN, at("greet({")],
    getDocCommentTemplateAtPosition: [MAIN, at("export function outer"), undefined, FORMAT],
    getDocumentHighlights: [MAIN, greet, [MAIN]],
    getEditsForFileRename: [PIPE, NEW_PIPE, FORMAT, {}],
    getEditsForRefactor: [MAIN, FORMAT, range("u.name"), "Extract Symbol", "constant_scope_0", {}],
    getEncodedSemanticClassifications: [MAIN, whole, "2020"],
    getEncodedSyntacticClassifications: [MAIN, whole],
    getFileReferences: [PIPE],
    getFormattingEditsAfterKeystroke: [MAIN, at("u.name);") + 8, ";", FORMAT],
    getFormattingEditsForDocument: [MAIN, FORMAT],
    getFormattingEditsForRange: [
      MAIN,
      at("export function   "),
      at("export function outer"),
      FORMAT,
    ],
    getImplementationAtPosition: [MAIN, at("greet({")],
    getIndentationAtPosition: [MAIN, at("return pipe"), FORMAT],
    getJsxClosingTagAtPosition: [MAIN, greet],
    getLinkedEditingRangeAtPosition: [MAIN, greet],
    getMoveToRefactoringFileSuggestions: [MAIN, statement, {}],
    getNameOrDottedNameSpan: [MAIN, at("u.name"), at("u.name")],
    getNavigateToItems: ["outer", undefined, MAIN],
    getNavigationBarItems: [MAIN],
    getNavigationTree: [MAIN],
    getOutliningSpans: [MAIN],
    getPasteEdits: [{ targetFile: MAIN, pastedText: ["x"], pasteLocations: [statement] }, FORMAT],
    getQuickInfoAtPosition: [MAIN, at("greet({")],
    getReferencesAtPosition: [MAIN, greet],
    getRegionSemanticDiagnostics: [MAIN, [statement]],
    getRenameInfo: [MAIN, greet, {}],
    getSemanticClassifications: [MAIN, whole, "2020"],
    getSemanticDiagnostics: [MAIN],
    getSignatureHelpItems: [MAIN, at("greet({") + 6, undefined],
    getSmartSelectionRange: [MAIN, at("greet({")],
    getSpanOfEnclosingComment: [MAIN, at("shorten"), false],
    getSuggestionDiagnostics: [MAIN],
    getSyntacticClassifications: [MAIN, whole],
    getSyntacticDiagnostics: [MAIN],
    getTodoComments: [MAIN, [{ text: "TODO", priority: 0 }]],
    getTypeDefinitionAtPosition: [MAIN, at("u.name")],
    isValidBraceCompletionAtPosition: [MAIN, greet, 40],
    mapCode: [MAIN, ["export function outer() {}"], undefined, FORMAT, {}],
    organizeImports: [{ type: "file", fileName: MAIN }, FORMAT, {}],
    prepareCallHierarchy: [MAIN, greet],
    preparePasteEditsForFile: [MAIN, [statement]],
    provideCallHierarchyIncomingCalls: [MAIN, greet],
    provideCallHierarchyOutgoingCalls: [MAIN, outer],
    provideInlayHints: [MAIN, whole, { includeInlayParameterNameHints: "all" }],
    toLineColumnOffset: [MAIN, outer],
    toggleLineComment: [MAIN, statement],
    toggleMultilineComment: [MAIN, statement],
    uncommentSelection: [MAIN, statement],
    // Takes the references another method returned; it has a test of its own.
    updateIsDefinitionOfReferencedSymbols: [[], new Set()],
  };

  /** Off for an expanded file; editors then do without. */
  const OFF = ["getPasteEdits", "getRegionSemanticDiagnostics", "getSemanticClassifications"];

  it.each(Object.keys(CALLS).filter((name) => methods.includes(name)))(
    "%s returns only spans that plain TypeScript returns for the source",
    (name) => {
      const spans = spansIn(methodsOf(proxy)[name](...CALLS[name]));
      if (OFF.includes(name)) return expect(spans).toEqual([]);
      const expected = spansIn(methodsOf(plain)[name](...CALLS[name]));
      expect(spans.filter((span) => !expected.includes(span))).toEqual([]);
      expect(spans.length > 0).toBe(expected.length > 0);
    }
  );

  it("one this file doesn't know, as in a newer TypeScript, answers nothing for the file", () => {
    const known = [...NO_POSITION, ...Object.keys(CALLS)];
    const answer = {};
    const newer = Object.assign(Object.create(null), plain, { getSomethingNew: () => answer });
    const plugin = createPlugin(sources(), undefined, newer);
    for (const name of Object.keys(newer).filter((key) => !known.includes(key))) {
      const method = methodsOf(plugin.proxy)[name];
      expect(method(MAIN, 0), name).toBeUndefined();
      expect(method({ targetFile: MAIN }, 0), name).toBeUndefined();
    }
    expect(methodsOf(plugin.proxy).getSomethingNew(PIPE, 0)).toBe(answer);
  });

  describe("gets every argument, on a file no macro expands", () => {
    const calls = new Map<string, unknown[]>();
    const record =
      (name: string) =>
      (...args: unknown[]) => {
        calls.set(name, args);
        return {};
      };
    const recorder = Object.fromEntries(methods.map((name) => [name, record(name)]));
    const files = sources(`export {};\n`);
    const plugin = createPlugin(files, undefined, recorder as unknown as ts.LanguageService);

    /** The declared parameters; `Function.length` stops at the first default. */
    const parameterCount = (method: AnyMethod): number => {
      const file = ts.createSourceFile("method.ts", `(${method})`, ts.ScriptTarget.Latest);
      const { expression } = file.statements[0] as ts.ExpressionStatement;
      const fn = (expression as ts.ParenthesizedExpression).expression as ts.FunctionExpression;
      return fn.parameters.length;
    };

    const firstArgument: Record<string, unknown> = {
      organizeImports: { fileName: PIPE },
      getPasteEdits: { targetFile: PIPE },
    };
    // Never asked: an expanded file has no regions, and the other gets copies.
    const REPLACED = ["getRegionSemanticDiagnostics", "updateIsDefinitionOfReferencedSymbols"];

    it.each(methods.filter((name) => !REPLACED.includes(name)))("%s", (name) => {
      const count = parameterCount(methodsOf(plain)[name]);
      const args = [firstArgument[name] ?? PIPE, 1, 2, 3, 4, 5, 6, 7].slice(0, count);
      try {
        methodsOf(plugin.proxy)[name](...args);
      } catch {
        // `{}` isn't an answer the method can map; the call was made by then.
      }
      expect(calls.get(name)).toEqual(args);
    });
  });
});

describe("answers on an expanded file", () => {
  const { proxy, languageService: expanded } = createPlugin(sources());
  const plain = ts.createLanguageService(createHost(sources()));
  const at = (text: string) => SOURCE.indexOf(text);

  it("the fixture is expanded, and its positions move", () => {
    const text = expanded.getProgram()!.getSourceFile(MAIN)!.text;
    expect(text).toContain(`["id", "name"]`);
    expect(text).not.toContain("./prelude");
    expect(text.indexOf("greet(u")).not.toBe(at("greet(u"));
  });

  it.each<[keyof ts.LanguageService, unknown[]]>([
    ["getNavigationTree", [MAIN]],
    ["getNavigationBarItems", [MAIN]],
    ["getOutliningSpans", [MAIN]],
    ["getTodoComments", [MAIN, [{ text: "TODO", priority: 0 }]]],
    ["getFormattingEditsForDocument", [MAIN, FORMAT]],
    [
      "getFormattingEditsForRange",
      [MAIN, at("export function   "), at("export function outer"), FORMAT],
    ],
    ["getFormattingEditsAfterKeystroke", [MAIN, at("u.name);") + 8, ";", FORMAT]],
    ["getBraceMatchingAtPosition", [MAIN, at("{ return greet")]],
    ["getIndentationAtPosition", [MAIN, at("return pipe"), FORMAT]],
    ["getSmartSelectionRange", [MAIN, at("greet({")]],
    ["getSpanOfEnclosingComment", [MAIN, at("shorten"), false]],
    ["getDocCommentTemplateAtPosition", [MAIN, at("export function outer"), undefined, FORMAT]],
    ["getNameOrDottedNameSpan", [MAIN, at("u.name"), at("u.name")]],
    ["getBreakpointStatementAtPosition", [MAIN, at("return pipe")]],
    ["toggleLineComment", [MAIN, { pos: at("outer();"), end: at("outer();") + 4 }]],
    ["getEncodedSyntacticClassifications", [MAIN, { start: 0, length: SOURCE.length }]],
  ])("%s is plain TypeScript's on the source", (name, args) => {
    const expected = methodsOf(plain)[name](...args);
    expect(expected).toBeDefined();
    expect(methodsOf(proxy)[name](...args)).toEqual(expected);
  });

  describe("Organize Imports", () => {
    const organize = (mode?: ts.OrganizeImportsMode) =>
      proxy.organizeImports({ type: "file", fileName: MAIN, mode }, FORMAT, {});

    it("sorts and combines the source's imports, and removes none", () => {
      const [{ textChanges }] = organize();
      const [imports, rest] = apply(SOURCE, textChanges).split(/\n(?=\n)/, 2);
      expect(imports).toBe(`import { fieldNames } from "@typesugar/macros";
import { pipe, unused } from "./pipe";
import { triple } from "./prelude";`);
      expect(rest).toBe("\n/** A user. */\nexport interface User { id: number; name: string }");
    });

    it("Remove Unused Imports does nothing: a macro may need what looks unused", () => {
      expect(organize(ts.OrganizeImportsMode.RemoveUnused)).toEqual([]);
    });

    it("removes none when a macro failed, so the file isn't expanded", () => {
      const main = `import { fieldNames } from "@typesugar/macros";
import { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Handler { run: () => void }
`;
      const plugin = createPlugin(sources(main));
      expect(plugin.proxy.getSemanticDiagnostics(MAIN).map((d) => d.code)).toContain(9101);
      const args = { type: "file", fileName: MAIN } as const;
      const edits = plugin.proxy.organizeImports(args, FORMAT, {});
      expect(
        apply(
          main,
          edits.flatMap((edit) => edit.textChanges)
        )
      ).toContain("{ Eq }");
    });

    it("is TypeScript's own in a file no macro expands", () => {
      const files = sources(`import { unused, pipe } from "./pipe";\npipe("");\n`);
      const args = { type: "file", fileName: MAIN } as const;
      const edits = createPlugin(files).proxy.organizeImports(args, FORMAT, {});
      expect(apply(files.get(MAIN)!, edits[0].textChanges)).toBe(
        `import { pipe } from "./pipe";\npipe("");\n`
      );
    });
  });

  it.each([
    ["a module the expanded code imports", PIPE, NEW_PIPE, "./pipe", "./tube"],
    ["a module that only macros come from", PRELUDE, NEW_PRELUDE, "./prelude", "./macros"],
  ])("renaming %s updates every import of it", (_, from, to, before, after) => {
    const edits = proxy.getEditsForFileRename(from, to, FORMAT, {});
    expect(edits.map((edit) => edit.fileName)).toEqual([MAIN]);
    expect(apply(SOURCE, edits[0].textChanges)).toBe(SOURCE.replaceAll(before, after));
  });

  it("call hierarchy finds the source's calls", () => {
    const item = proxy.prepareCallHierarchy(MAIN, at("greet(u")) as ts.CallHierarchyItem;
    expect(textOf(item.selectionSpan)).toBe("greet");
    expect(textOf(item.span)).toMatch(/export function {3}greet[^]*\n\}$/);

    const incoming = proxy.provideCallHierarchyIncomingCalls(MAIN, at("greet(u"));
    expect(incoming.map((c) => [textOf(c.from.selectionSpan), c.fromSpans.map(textOf)])).toEqual([
      ["outer", ["greet"]],
    ]);

    const outgoing = proxy.provideCallHierarchyOutgoingCalls(MAIN, at("outer() {"));
    expect(outgoing.map((c) => [textOf(c.to.selectionSpan), c.fromSpans.map(textOf)])).toEqual([
      ["greet", ["greet"]],
    ]);

    const [fromFile] = proxy.provideCallHierarchyIncomingCalls(MAIN, at("outer() {"));
    expect(fromFile.fromSpans.map((s) => s.start)).toEqual([at("outer();")]);
    expect(fromFile.from.span).toEqual({ start: 0, length: SOURCE.length });
  });

  it("workspace symbols point at the source's declarations", () => {
    const [outer] = proxy.getNavigateToItems("outer", undefined, MAIN);
    expect(textOf(outer.textSpan)).toMatch(/^export function outer.*\}$/);
  });

  it("the definitions among the references of several projects are marked", () => {
    const update = (service: ts.LanguageService) => {
      const symbols = service.findReferences(MAIN, at("greet(u"))!;
      const references = symbols.flatMap((symbol) => symbol.references);
      const keyOf = ({ fileName, textSpan }: ts.DocumentSpan) => `${fileName}:${textSpan.start}`;
      const known = new Set(references.filter((r) => r.isDefinition).map(keyOf));
      for (const reference of references) reference.isDefinition = undefined;
      methodsOf(service).updateIsDefinitionOfReferencedSymbols(symbols, {
        has: (span: ts.DocumentSpan) => known.has(keyOf(span)),
        add: (span: ts.DocumentSpan) => known.add(keyOf(span)),
      });
      return references.map((r) => [r.textSpan.start, r.isDefinition]);
    };
    expect(update(proxy)).toEqual([
      [at("greet(u"), true],
      [at("greet({"), false],
    ]);
    expect(update(plain)).toEqual(update(proxy));
  });

  it("an error's related information points at the source", () => {
    const main = `${SOURCE}greet();\n`;
    const [error] = createPlugin(sources(main)).proxy.getSemanticDiagnostics(MAIN);
    const [{ file, start, length }] = error.relatedInformation!;
    expect(file!.text).toBe(main);
    expect(main.slice(start, start! + length!)).toBe("u: User");
  });

  it("a refactor's lines are the source's", () => {
    const pos = at("export function outer");
    const range = { pos, end: SOURCE.indexOf("\nouter();") };
    const ranges = (service: ts.LanguageService) =>
      service
        .getApplicableRefactors(MAIN, range, { allowTextChangesInNewFiles: true }, "invoked")
        .flatMap((refactor) => refactor.actions.flatMap((action) => action.range ?? []));
    expect(ranges(plain).length).toBeGreaterThan(0);
    expect(ranges(proxy)).toEqual(ranges(plain));
  });

  it("semantic highlighting colours the source's names", () => {
    const { spans } = proxy.getEncodedSemanticClassifications(
      MAIN,
      { start: 0, length: SOURCE.length },
      ts.SemanticClassificationFormat.TwentyTwenty
    );
    const names: string[] = [];
    for (let i = 0; i < spans.length; i += 3) {
      names.push(textOf({ start: spans[i], length: spans[i + 1] }));
    }
    expect(names).toEqual(expect.arrayContaining(["User", "greet", "outer", "pipe"]));
    expect(names.filter((name) => !/^\w+$/.test(name))).toEqual([]);
  });

  it("references to a file point at its imports", () => {
    expect(proxy.getFileReferences(PIPE).map((r) => textOf(r.textSpan))).toEqual([
      "./pipe",
      "./pipe",
    ]);
  });

  it("a completion replaces the word it completes and adds its import in the right place", () => {
    const main = SOURCE.replace("import { pipe }", "import { unused as u2 }")
      .replace(`import { unused } from "./pipe";\n`, "")
      .replace("return pipe(", "return pip(");
    const plugin = createPlugin(sources(main));
    const preferences: ts.UserPreferences = {
      includeCompletionsForModuleExports: true,
      includeCompletionsWithInsertText: true,
      allowIncompleteCompletions: true,
    };
    const position = main.indexOf("pip(") + 3;
    const list = plugin.proxy.getCompletionsAtPosition(MAIN, position, preferences)!;
    const { start, length } = list.optionalReplacementSpan!;
    expect(main.slice(start, start + length)).toBe("pip");

    const entry = list.entries.find((e) => e.name === "pipe" && e.source)!;
    const details = plugin.proxy.getCompletionEntryDetails(
      MAIN,
      position,
      entry.name,
      FORMAT,
      entry.source,
      preferences,
      entry.data
    )!;
    const [change] = details.codeActions![0].changes;
    expect(apply(main, change.textChanges)).toBe(
      main.replace("import { unused as u2 }", "import { pipe, unused as u2 }")
    );
  });

  it("completing a macro the source imports doesn't import it again", () => {
    const main = `${SOURCE}export const more = tripl;\n`;
    const plugin = createPlugin(sources(main));
    const preferences = { includeCompletionsForModuleExports: true };
    const position = main.indexOf("tripl;") + 5;
    const list = plugin.proxy.getCompletionsAtPosition(MAIN, position, preferences)!;
    const entries = list.entries.filter((entry) => entry.name === "triple");
    expect(entries.map(({ source, hasAction }) => ({ source, hasAction }))).toEqual([{}]);
    const details = plugin.proxy.getCompletionEntryDetails(
      MAIN,
      position,
      "triple",
      FORMAT,
      undefined,
      preferences,
      entries[0].data
    );
    expect(details?.codeActions).toEqual([]);
  });

  it("does not check or paste by regions of the expanded code", () => {
    const { getRegionSemanticDiagnostics } = methodsOf(proxy);
    expect(getRegionSemanticDiagnostics?.(MAIN, [{ pos: 0, end: 10 }])).toBeUndefined();
    expect(proxy.preparePasteEditsForFile(MAIN, [{ pos: 0, end: 10 }])).toBe(false);
    expect(
      proxy.getPasteEdits(
        { targetFile: MAIN, pastedText: ["x"], pasteLocations: [{ pos: 0, end: 0 }] } as never,
        FORMAT
      ).edits
    ).toEqual([]);
  });
});

/** Declarations that macros wrap, repeat and refer to, some with no mapping at their ends. */
describe("declarations around generated code", () => {
  const source = `import { derive, fieldNames } from "@typesugar/macros";
import { Clone, Debug, Eq } from "@typesugar/std";
/** @typeclass */
export interface Show<A> { show(a: A): string }
/** @impl Show<number> */
export const showNumber: Show<number> = { show: (a) => String(a) };

/** @derive(Eq, Clone, Debug) */
export interface Rect { width: number; height: number }
@derive(Eq, Clone)
export class Money {
  constructor(public cents: number) {}
  half() {
    return this.cents / 2;
  }
}
export namespace Shapes {
  export interface Shape { sides: number }
  export function multi(s: Shape) {
    const n = Number(
      s.sides
    );
    if (n > 2) {
      return { n };
    }
  }
}
const cols = fieldNames<Rect>(), after = 1;
export const total = [cols, after, showNumber, Shapes.multi, Money];
export const names = fieldNames<Rect>();
/** @typeclass */
export interface Semi<A> {
  /** @op + */
  combine(a: A, b: A): A;
}
export class V {
  static names = fieldNames<Rect>();
  constructor(public x: number, public y: number) {}
  twice() { return ax + ax; }
}
/** @impl Semi<V> */
export const semiV: Semi<V> = { combine: (a, b) => new V(a.x + b.x, a.y + b.y) };
const ax = new V(1, 2), bx = new V(3, 4);
export const sum = ax + bx;
export const extra = 1;
`;
  const files = sources(source);
  const { proxy, languageService } = createPlugin(files);
  const plain = ts.createLanguageService(createHost(sources(source)));
  const at = (text: string) => {
    expect(source.split(text), text).toHaveLength(2);
    return source.indexOf(text);
  };
  const text = (span?: ts.TextSpan) => span && source.slice(span.start, span.start + span.length);

  it("the fixture is expanded", () => {
    const code = languageService.getProgram()!.getSourceFile(MAIN)!.text;
    expect(code).toContain(`["width", "height"]`);
    expect(code).toMatch(/namespace Money \{/);
    expect(code).toMatch(/namespace Rect \{/);
    expect(code).toMatch(/sum = new V\(ax\.x \+ bx\.x/);
  });

  it.each(["showNumber: ", "Money {", "multi(s", "n = Number", "cents: ", "after = ", "x: number"])(
    "renaming and the references of the name at %s are plain TypeScript's",
    (name) => {
      const answers = (service: ts.LanguageService) => {
        const position = at(name);
        const context = ({ textSpan, contextSpan, isDefinition }: ts.ReferencedSymbolEntry) => [
          textSpan.start,
          text(contextSpan),
          isDefinition,
        ];
        const symbols = service.findReferences(MAIN, position)!;
        return {
          rename: service
            .findRenameLocations(MAIN, position, false, false, {})!
            .map((location) => location.textSpan.start),
          references: symbols.flatMap((symbol) => symbol.references.map(context)),
          highlights: service
            .getDocumentHighlights(MAIN, position, [MAIN])!
            .flatMap((file) => file.highlightSpans.map((span) => span.textSpan.start)),
        };
      };
      expect(answers(proxy)).toEqual(answers(plain));
    }
  );

  it("a rename and the references asked at a declaration's keyword are the name's", () => {
    const starts = (service: ts.LanguageService) =>
      [
        service.findRenameLocations(MAIN, at("function multi"), false, false, {}),
        service.getReferencesAtPosition(MAIN, at("function multi")),
      ].map((places) => places!.map((place) => place.textSpan.start));
    expect(starts(proxy)).toEqual(starts(plain));
  });

  it.each([
    "derive(Eq, Clone)\nexport class",
    "Clone)\nexport class",
    "Rect>(), after",
    "fieldNames<Rect>(), after",
    "ax + bx",
  ])("a macro replaced %s, whose definition isn't that of the name beside it", (name) => {
    expect(proxy.getDefinitionAtPosition(MAIN, at(name))).toBeUndefined();
    expect(proxy.getRenameInfo(MAIN, at(name), {})).toEqual(
      plain.getRenameInfo(MAIN, at(name), {})
    );
    const starts = (service: ts.LanguageService) =>
      service
        .findRenameLocations(MAIN, at(name), false, false, {})
        ?.map((location) => location.textSpan.start)
        .sort((a, b) => a - b);
    expect(starts(proxy)).toEqual(starts(plain));
  });

  it.each([
    ["an operator's operands", "ax = new", 4],
    ["a macro's type arguments", "Rect { width", 4],
  ])("a rename reaches %s, which a macro replaced", (_, declaration, count) => {
    const starts = (service: ts.LanguageService) =>
      service
        .findRenameLocations(MAIN, at(declaration), false, false, {})!
        .map((location) => location.textSpan.start)
        .sort((a, b) => a - b);
    expect(starts(proxy)).toEqual(starts(plain));
    expect(starts(proxy)).toHaveLength(count);
  });

  it.each([
    "Money",
    "Rect",
    "Shape",
    "multi",
    "showNumber",
    "cents",
    "half",
    "Eq",
    "Clone",
    "names",
    "sum",
    "twice",
  ])("a search for the symbol %s finds what the source declares", (name) => {
    const items = (service: ts.LanguageService) =>
      service
        .getNavigateToItems(name, undefined, MAIN)
        .map((item) => [item.name, text(item.textSpan)]);
    expect(items(proxy)).toEqual(items(plain));
  });

  it.each(["Money {", "multi(s", "half() {", "twice() {"])(
    "the call hierarchy shows all of %s",
    (name) => {
      const span = (service: ts.LanguageService) =>
        text((service.prepareCallHierarchy(MAIN, at(name)) as ts.CallHierarchyItem).span);
      expect(span(proxy)).toBe(span(plain));
    }
  );

  it("completes an import statement being typed", () => {
    const main = `${source}import pip\n`;
    const preferences: ts.UserPreferences = {
      includeCompletionsForModuleExports: true,
      includeCompletionsForImportStatements: true,
      includeCompletionsWithInsertText: true,
    };
    const complete = (service: ts.LanguageService) => {
      const position = main.indexOf("import pip") + 10;
      const { entries } = service.getCompletionsAtPosition(MAIN, position, preferences)!;
      const imports = entries.filter((entry) => entry.insertText?.includes('"./pipe"'));
      return imports.map(({ insertText, replacementSpan }) => ({ insertText, replacementSpan }));
    };
    const expected = complete(ts.createLanguageService(createHost(sources(main))));
    expect(expected).toHaveLength(1);
    expect(complete(createPlugin(sources(main)).proxy)).toEqual(expected);
  });
});

describe("a short file whose generated code shares letters with the source", () => {
  const vector = (rest: string) => `/** @typeclass */
export interface Semi<A> {
  /** @op + */
  combine(a: A, b: A): A;
}
export class V { constructor(public x: number, public y: number) {} }
/** @impl Semi<V> */
export const semiV: Semi<V> = { combine: (a, b) => new V(a.x + b.x, a.y + b.y) };
const p = new V(1, 2), q = new V(3, 4);
${rest}`;
  const services = (source: string) => ({
    proxy: createPlugin(sources(source)).proxy,
    plain: ts.createLanguageService(createHost(sources(source))),
  });

  /** The files after renaming the name at `position` of `file` to NEW. */
  const renamed = (
    service: ts.LanguageService,
    files: Map<string, string>,
    file: string,
    position: number,
    affixes = true,
    inComments = false
  ) => {
    const locations = service.findRenameLocations(file, position, false, inComments, {
      providePrefixAndSuffixTextForRename: affixes,
    });
    return [...files].map(([name, text]) => {
      const changes = (locations ?? [])
        .filter((location) => location.fileName === name)
        .map(({ textSpan, prefixText = "", suffixText = "" }) => ({
          span: textSpan,
          newText: `${prefixText}NEW${suffixText}`,
        }));
      return apply(text, changes);
    });
  };

  /** The start of every name in a file, except those of the typeclass the fixtures share. */
  const namesIn = (file: string, text: string) => {
    const starts: number[] = [];
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) starts.push(node.getStart(source));
      ts.forEachChild(node, visit);
    };
    visit(source);
    return starts;
  };

  const user = path.join(DIR, "use.ts");
  it.each<[string, string, string?]>([
    ["export follows", "export const sum = p + q;\nexport const n = 1;\n"],
    ["const follows", "const sum = p + q;\nconst extra = 1, yes = 2;\n"],
    ["a function", "export function f(l: V, r: V) { return l + r; }\nexport const k = f(p, q);\n"],
    [
      "a local named as a member",
      "export function add(a: V, b: V) {\n  const sum = a + b;\n  const x = 5;\n  const y = 6;\n  return x + y;\n}\n",
    ],
    ["names on one line", "export const all = (x: number, y: number) => [(p + q), x, y];\n"],
    [
      "a shorthand after an operator",
      "export function f(left: V, right: V) {\n  const total =\n    left + right;\n  return { left, right, total };\n}\nexport const t = f(p, q).left;\n",
    ],
    ["a value beside a shorthand", "export const o = { r: p + q, q };\n"],
    ["exports after an operator", "export const r =\n  p + q;\nexport { p, q };\n"],
    [
      "a property that a shorthand declares",
      "export const o = { p, q };\nexport const r = o.p;\nexport const s = p + q;\nexport const { p: { x: deep } } = o;\n",
    ],
    ["names outside ASCII", "export function f(é: V, 名: V) { return é + 名; }\n"],
    [
      "aliases in two files",
      "export { q as qq, p as outer, p };\nexport const s = p + q;\n",
      `import { fieldNames } from "@typesugar/macros";
import { qq, outer, p as inner, V as Vec } from "./main";
interface Point { x: number }
export const names = fieldNames<Point>();
export const v: Vec = inner, both = [qq, outer];
`,
    ],
    [
      "an alias of a derived type",
      `/** @derive(Eq, Clone) */
export interface Rect { width: number }
export const s = p + q;
`,
      `import { Rect as Q } from "./main";\nexport const r: Q = { width: 1 };\n`,
    ],
  ])("renaming any name is plain TypeScript's: %s", (_, rest, use) => {
    const files = sources(vector(rest));
    if (use) files.set(user, use);
    const { proxy, languageService } = createPlugin(files);
    const plain = ts.createLanguageService(createHost(files));
    expect(languageService.getProgram()!.getSourceFile(MAIN)!.text).not.toBe(files.get(MAIN));
    for (const file of use ? [MAIN, user] : [MAIN]) {
      const text = files.get(file)!;
      for (const at of namesIn(file, text)) {
        for (const affixes of [true, false]) {
          const where = `${path.basename(file)}:${at} ${text.slice(at, at + 12)} ${affixes}`;
          const rename = (service: ts.LanguageService) =>
            renamed(service, files, file, at, affixes);
          expect(rename(proxy), where).toEqual(rename(plain));
        }
      }
    }
  });

  it("a comment that has the name doesn't hide the operands", () => {
    const files = sources(vector("// pp is a vector\nconst pp = p;\nexport const s = pp + q;\n"));
    const at = files.get(MAIN)!.indexOf("pp = p");
    const rename = (service: ts.LanguageService) =>
      renamed(service, files, MAIN, at, true, true)[0];
    expect(rename(createPlugin(files).proxy)).toContain(
      "// NEW is a vector\nconst NEW = p;\nexport const s = NEW + q;"
    );
  });

  it.each([
    [true, "const { NEW: x } = s;\nexport const twice = x + (p + q).NEW + s.NEW;"],
    [false, "const { NEW } = s;\nexport const twice = NEW + (p + q).NEW + s.NEW;"],
  ])(
    "a rename reaches a member whose object a macro computes (affixes: %s)",
    (affixes, expected) => {
      const files = sources(
        vector(
          "const s = p + q;\nconst { x } = s;\nexport const twice = x + (p + q).x + s.x;\nexport const other = (x: number) => x;\n"
        )
      );
      const { proxy } = createPlugin(files);
      const source = files.get(MAIN)!;
      for (const name of ["x: number, public", "x + s.x", "x;\nexport const other"]) {
        const [text] = renamed(proxy, files, MAIN, source.indexOf(name), affixes);
        expect(text, name).toContain("constructor(public NEW: number, public y: number)");
        expect(text, name).toContain(expected);
        expect(text, name).toContain("other = (x: number) => x;");
      }
    }
  );

  /** `vector` with a `-` that also gives a vector, and a method that numbers have too. */
  const withMinus = (rest: string) =>
    vector(rest)
      .replace("combine(a: A, b: A): A;", "$&\n  /** @op - */\n  minus(a: A, b: A): A;")
      .replace("public y: number) {}", "$& toFixed() { return this.x; }")
      .replace(") };\nconst p", "), minus: (a, b) => new V(a.x - b.x, a.y - b.y) };\nconst p");

  it.each([
    [
      "a member that numbers have too",
      withMinus("export const all = [(p - q).toFixed(), p.toFixed()];\n"),
      ["toFixed() {", "toFixed(), p", "toFixed()];"],
      ["NEW() { return", "[(p - q).NEW(), p.NEW()]"],
    ],
    [
      "a literal typed by a macro's result",
      vector("const s = p + q;\nexport const o: typeof s = { x: 1, y: 2 };\n"),
      ["x: number", "x: 1"],
      ["public NEW: number", "{ NEW: 1, y: 2 }"],
    ],
    [
      "a state updated with a literal",
      vector(`declare function useState<T>(t: T): [T, (t: T) => void];
const [sum, setSum] = useState(p + q);
setSum({ ...sum, x: 0 });
export const now = sum.x;
`),
      ["x: number", "x: 0", "x;\n"],
      ["public NEW: number", "NEW: 0", "now = sum.NEW"],
    ],
  ])("a rename from anywhere reaches every use: %s", (_, main, names, expected) => {
    const files = sources(main);
    const { proxy } = createPlugin(files);
    for (const name of names) {
      const [text] = renamed(proxy, files, MAIN, main.indexOf(name));
      for (const part of expected) expect(text, name).toContain(part);
    }
  });

  it.each<[string, string, string[], boolean?]>([
    [
      "a name that a let: block binds",
      `import "@typesugar/std/syntax/do";
declare function users(): { id: number; tags: string[] }[];
export const user = 1;
let: {
  user << users();
  tag << user.tags;
}
yield: ({ user, tag })
`,
      ["user << ", "user.tags", "user, tag", "tag << ", "tag })"],
    ],
    [
      "a variable whose property the source can't find, without affixes",
      vector(
        "export function len(a: V, b: V) {\n  const d = a + b;\n  const { x, y } = d;\n  return x * x + y;\n}\n"
      ),
      ["x, y }"],
      false,
    ],
    [
      "the key of a match pattern",
      `import "@typesugar/std/syntax/match";
type Shape = { kind: "circle"; radius: number } | { kind: "dot" };
export function area(s: Shape): number {
  match: switch (s) {
    case { kind: "circle", radius: r }:
      return r * r;
    case { kind: "dot" }:
      return 0;
  }
}
`,
      ["radius: r", "r }:", "r * r"],
    ],
  ])("refuses a rename that would leave uses behind: %s", (_, main, names, affixes = true) => {
    const files = sources(main);
    const { proxy, languageService } = createPlugin(files);
    expect(languageService.getProgram()!.getSourceFile(MAIN)!.text).not.toBe(main);
    for (const name of names) {
      expect(renamed(proxy, files, MAIN, main.indexOf(name), affixes)[0], name).toBe(main);
      if (affixes) {
        expect(proxy.getRenameInfo(MAIN, main.indexOf(name), {}).canRename, name).toBe(false);
      }
    }
  });

  it("a name outside a let: block that binds the same one keeps its own uses", () => {
    const main = `import "@typesugar/std/syntax/do";
declare function users(): { id: number }[];
export const user = 1;
let: {
  user << users();
}
yield: { user.id }
export const next = user + 1;
`;
    const files = sources(main);
    const { proxy } = createPlugin(files);
    for (const name of ["user = 1", "user + 1"]) {
      expect(renamed(proxy, files, MAIN, main.indexOf(name))[0], name).toBe(
        main.replace("user = 1", "NEW = 1").replace("user + 1", "NEW + 1")
      );
    }
  });

  it("answers at the names that a match pattern binds", () => {
    const main = `import "@typesugar/std/syntax/match";
type Geometry =
  | { type: "Point"; coordinates: number[] }
  | { type: "LineString"; coordinates: number[][] };
export function size(geom: Geometry): number {
  match: switch (geom) {
    case { type: "Point", coordinates: [x, y] }:
      return x + y;
    case { type: "LineString", coordinates }:
      return coordinates.length;
  }
}
`;
    const { proxy } = createPlugin(sources(main));
    for (const [name, type] of [
      ["x + y", "const x: number"],
      ["coordinates.length", "const coordinates: number[][]"],
    ]) {
      const position = main.indexOf(name);
      const { displayParts, textSpan } = proxy.getQuickInfoAtPosition(MAIN, position)!;
      expect(ts.displayPartsToString(displayParts)).toBe(type);
      expect(textSpan.start).toBe(position);
      const starts = (spans?: readonly ts.DocumentSpan[]) =>
        spans?.map((span) => span.textSpan.start);
      expect(starts(proxy.getDefinitionAtPosition(MAIN, position))).toEqual([position]);
      expect(starts(proxy.getReferencesAtPosition(MAIN, position))).toEqual([position]);
      expect(proxy.findRenameLocations(MAIN, position, false, false, {})).toBeUndefined();
    }
  });

  it.each([
    [
      "names",
      `import { fieldNames } from "@typesugar/macros";
interface Point { x: number; y: number }
export class W { static names = fieldNames<Point>();
  z = 1; }
`,
    ],
    ["both", vector("export const both = p + q;\nexport const n = 1;\n")],
    ["add", vector("export class W { add() { return p + q; }\n  z() { return 1; } }\n")],
    ["cell", vector('export class W { ["cell"] = 1; }\nexport const s = p + q;\n')],
  ])("a search finds %s, whose value a macro wrote", (name, source) => {
    const { proxy, plain } = services(source);
    const spans = (service: ts.LanguageService) =>
      service.getNavigateToItems(name, undefined, MAIN).map((item) => item.textSpan);
    expect(spans(plain)).toHaveLength(1);
    expect(spans(proxy)).toEqual(spans(plain));
  });
});

describe("which projects the plugin leaves alone", () => {
  const expands = (projectName: string): boolean => {
    const { host } = createPlugin(sources(), projectName);
    const snapshot = host.getScriptSnapshot(MAIN)!;
    return snapshot.getText(0, snapshot.getLength()) !== SOURCE;
  };
  const REPO = path.resolve(__dirname, "../../..");

  it("typesugar's own tooling packages", () => {
    expect(expands(path.join(REPO, "packages/core/tsconfig.json"))).toBe(false);
    expect(expands(path.join(REPO, "packages/transformer/tsconfig.json"))).toBe(false);
  });

  it.each(["core", "macros", "transformer"])("but not a user's packages/%s", (name) => {
    expect(expands(path.join(PROJECT, "packages", name, "tsconfig.json"))).toBe(true);
  });

  it("nor typesugar's packages that use macros", () => {
    expect(expands(path.join(REPO, "packages/std/tsconfig.json"))).toBe(true);
  });
});
