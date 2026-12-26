/**
 * TypeScript sees the expanded code, so a LanguageService method that passes
 * on TypeScript's answer returns positions and edits for a text the user
 * doesn't have. These tests go through every method and check its answers on
 * an expanded file against plain TypeScript's on the source.
 */
import { afterEach, beforeAll, describe, it, expect } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import { isComptimeEvaluationEnabled, setComptimeEvaluationEnabled } from "@typesugar/macros";
import init from "../src/language-service.js";
import { defineExpressionMacro, globalRegistry } from "@typesugar/core";
import "@typesugar/macros";

/**
 * Macros of the package that the test's files are in, imported from one of them. TypeScript sees
 * what they expand to: the call would stay if that were plain data.
 */
globalRegistry.register(
  defineExpressionMacro({
    name: "triple",
    module: "@typesugar/transformer",
    expand: ({ factory }, _call, [n]) => factory.createMultiply(factory.createNumericLiteral(3), n),
  })
);
globalRegistry.register(
  defineExpressionMacro({
    name: "keys",
    module: "@typesugar/transformer",
    expand: ({ factory, typeChecker }, call) => {
      const type = typeChecker.getTypeFromTypeNode(call.typeArguments![0]);
      const names = type.getProperties().map((p) => factory.createStringLiteral(p.name));
      const text = factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);
      return factory.createAsExpression(
        factory.createArrayLiteralExpression(names),
        factory.createArrayTypeNode(text)
      );
    },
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
import { keys } from "./prelude";

/** A user. */
export interface User { id: number; name: string }

export const names = keys<User>();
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
    [
      PRELUDE,
      "export declare function triple(n: number): number;\nexport declare function keys<T>(): string[];\n",
    ],
  ]);
}

/** Where a package that is linked into `node_modules` is. */
const LINKED = path.join(DIR, "linked");
const realPath = (file: string) => file.replace(path.join(DIR, "node_modules", "@ws"), LINKED);
/** Declarations outside the files a project names. */
const HAND_WRITTEN = path.join(DIR, "hand-written.d.ts");
/** The files a project names; it reaches the others by its imports. */
const rootsOf = (files: Map<string, string>) =>
  [...files.keys()].filter((file) => !file.startsWith(LINKED) && file !== HAND_WRITTEN);

function createHost(files: Map<string, string>): ts.LanguageServiceHost {
  return {
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.ES2022,
      lib: ["lib.es2022.d.ts"],
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
    }),
    getScriptFileNames: () => rootsOf(files),
    getScriptVersion: (f) => files.get(f) ?? "1",
    getScriptSnapshot: (f) => {
      const text = files.get(f) ?? ts.sys.readFile(f);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => DIR,
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (f) => files.has(realPath(f)) || ts.sys.fileExists(f),
    readFile: (f) => files.get(realPath(f)) ?? ts.sys.readFile(f),
    realpath: realPath,
  };
}

/** Shared, so that TypeScript's library is parsed once and not by every service. */
const REGISTRY = ts.createDocumentRegistry();
const opened = new Set<ts.LanguageService>();

function createService(host: ts.LanguageServiceHost): ts.LanguageService {
  const service = ts.createLanguageService(host, REGISTRY);
  opened.add(service);
  return service;
}

/** The plugin's own services use the registry too. */
const TYPESCRIPT = {
  ...ts,
  createLanguageService: (host, registry = REGISTRY, mode) =>
    ts.createLanguageService(host, registry, mode),
} as typeof ts;

// Those created outside a test serve a whole `describe`.
beforeAll(() => opened.clear());
afterEach(() => {
  for (const service of opened) service.dispose();
  opened.clear();
});

function createPlugin(
  files: Map<string, string>,
  projectName = path.join(PROJECT, "tsconfig.json"),
  service?: ts.LanguageService
) {
  const host = createHost(files);
  const languageService = service ?? createService(host);
  const info = {
    languageService,
    languageServiceHost: host,
    project: {
      getProjectName: () => projectName,
      getCompilerOptions: () => host.getCompilationSettings(),
      getFileNames: () => rootsOf(files),
      getCurrentDirectory: () => DIR,
      // No `vi.fn()`: Vitest keeps each mock and its `this`, and so the whole project.
      projectService: { logger: { info() {}, msg() {} } },
      markAsDirty() {},
    },
    serverHost: {},
    config: {},
  } as unknown as ts.server.PluginCreateInfo;
  return { proxy: init({ typescript: TYPESCRIPT }).create(info), languageService, host };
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
  const plain = createService(createHost(sources()));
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
      if (name === "getCodeFixesAtPosition") args[3] = [6133];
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
  const plain = createService(createHost(sources()));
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
      expect(imports).toBe(`import { pipe, unused } from "./pipe";
import { keys, triple } from "./prelude";`);
      expect(rest).toBe("\n/** A user. */\nexport interface User { id: number; name: string }");
    });

    it("Remove Unused Imports does nothing: a macro may need what looks unused", () => {
      expect(organize(ts.OrganizeImportsMode.RemoveUnused)).toEqual([]);
    });

    it("removes none when a macro failed, so the file isn't expanded", () => {
      const main = `import { keys } from "./prelude";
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
const DECLARATIONS = `import { derive } from "@typesugar/macros";
import { keys } from "./prelude";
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
const cols = keys<Rect>(), after = 1;
export const total = [cols, after, showNumber, Shapes.multi, Money];
export const names = keys<Rect>();
/** @typeclass */
export interface Semi<A> {
  /** @op + */
  combine(a: A, b: A): A;
}
export class V {
  static names = keys<Rect>();
  constructor(public x: number, public y: number) {}
  twice() { return ax + ax; }
}
/** @impl Semi<V> */
export const semiV: Semi<V> = { combine: (a, b) => new V(a.x + b.x, a.y + b.y) };
const ax = new V(1, 2), bx = new V(3, 4);
export const sum = ax + bx;
export const extra = 1;
`;

/** A class with an operator, whose every use a macro replaces. */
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

describe("declarations around generated code", () => {
  const files = sources(DECLARATIONS);
  const { proxy, languageService } = createPlugin(files);
  const plain = createService(createHost(files));
  const at = (text: string) => {
    expect(DECLARATIONS.split(text), text).toHaveLength(2);
    return DECLARATIONS.indexOf(text);
  };
  const text = (span?: ts.TextSpan) =>
    span && DECLARATIONS.slice(span.start, span.start + span.length);

  it("the fixture is expanded", () => {
    const code = languageService.getProgram()!.getSourceFile(MAIN)!.text;
    expect(code).toContain(`["width", "height"]`);
    expect(code).toMatch(/namespace Money \{/);
    expect(code).toMatch(/namespace Rect \{/);
    // The call an operator became: its body is only in the JavaScript.
    expect(code).toContain("sum = semiV.combine(ax, bx)");
  });

  it.each<[string, boolean]>([
    ["multi(s", true],
    ["n = Number", true],
    ["after = ", true],
    ["x: number", true],
    // Generated code mentions these.
    ["Money {", true],
    ["showNumber: ", false],
    ["cents: ", false],
  ])(
    "the references of the name at %s are plain TypeScript's, and it can be renamed: %s",
    (name, isRenamed) => {
      const answers = (service: ts.LanguageService) => {
        const position = at(name);
        const context = ({ textSpan, contextSpan, isDefinition }: ts.ReferencedSymbolEntry) => [
          textSpan.start,
          text(contextSpan),
          isDefinition,
        ];
        const symbols = service.findReferences(MAIN, position)!;
        return {
          references: symbols.flatMap((symbol) => symbol.references.map(context)),
          highlights: service
            .getDocumentHighlights(MAIN, position, [MAIN])!
            .flatMap((file) => file.highlightSpans.map((span) => span.textSpan.start)),
        };
      };
      expect(answers(proxy)).toEqual(answers(plain));
      const rename = (service: ts.LanguageService) =>
        service
          .findRenameLocations(MAIN, at(name), false, false, {})
          ?.map((location) => location.textSpan.start);
      expect(rename(proxy)).toEqual(isRenamed ? rename(plain) : undefined);
      expect(proxy.getRenameInfo(MAIN, at(name), {}).canRename).toBe(isRenamed);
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
    "keys<Rect>(), after",
    "ax + bx",
  ])("a macro replaced %s, whose definition isn't that of the name beside it", (name) => {
    expect(proxy.getDefinitionAtPosition(MAIN, at(name))).toBeUndefined();
    expect(proxy.getRenameInfo(MAIN, at(name), {}).canRename).toBe(false);
    expect(proxy.findRenameLocations(MAIN, at(name), false, false, {})).toBeUndefined();
  });

  it.each([
    ["an operator's operands", "ax = new"],
    ["a macro's type arguments", "Rect { width"],
  ])("refuses to rename %s, which a macro replaced", (_, declaration) => {
    expect(proxy.findRenameLocations(MAIN, at(declaration), false, false, {})).toBeUndefined();
    const info = proxy.getRenameInfo(MAIN, at(declaration), {});
    expect(info.canRename || info.localizedErrorMessage).toMatch(/^A macro rewrites code/);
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
    const main = `${DECLARATIONS}import pip\n`;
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
    const expected = complete(createService(createHost(sources(main))));
    expect(expected).toHaveLength(1);
    expect(complete(createPlugin(sources(main)).proxy)).toEqual(expected);
  });
});

const GEOMETRY = `import "@typesugar/std/syntax/match";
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

const DERIVED = `import { derive } from "@typesugar/macros";
import { Clone, Eq } from "@typesugar/std";
@derive(Eq, Clone)
export class Money {
  constructor(public cents: number, private note = "") {}
  half() { return new Money(this.cents / 2, this.note); }
}
const spare = new Money(3);
export const { cents } = spare, again = { cents }, sum = spare.cents + cents;
`;

/** What follows `vector` in a file, and another file that imports it. */
const VECTORS: [string, string, string?][] = [
  [
    "a name in strings and comments too",
    `/** The sum of p and q, a size.
 * @example sum.x */
export const sum = p + q;
// Print the sum.
export const label = ["sum", (p + q).x + "sum", sum];
`,
  ],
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
    `import { keys } from "./prelude";
import { qq, outer, p as inner, V as Vec } from "./main";
interface Point { x: number }
export const names = keys<Point>();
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
];

/** Names in files where a rename from them could change too little or too much. */
const REFUSED: [string, string, string[]][] = [
  [
    "a property that an operator's untyped result has",
    `/** @typeclass */
export interface Semi<A> {
  /** @op + */
  combine(a: A, b: A): A;
}
export interface Vec { x: number; y: number }
/** @impl Semi<Vec> */
export const semiVec: Semi<Vec> = { combine: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }) };
export const p: Vec = { x: 1, y: 2 }, q: Vec = { x: 3, y: 4 };
declare function useState<S>(s: S): [S, (next: S) => void];
const [pos, setPos] = useState(p + q);
setPos({ x: 0, y: pos.y });
export const now = pos.x;
`,
    ["x: number", "x + b.x", "x: 1"],
  ],
  [
    "a derived class or its field, and a typeclass that @derive names",
    DERIVED,
    ["Clone, Eq }", "Eq } from", "cents: ", "cents / 2", "cents + cents"],
  ],
  [
    "a typeclass that an @impl tag names",
    vector("export const s = p + q;\n"),
    ["Semi<A> {", "Semi<V> = {"],
  ],
  [
    "an operand, although a comment has the name",
    vector("// pp is a vector\nconst pp = p;\nexport const s = pp + q;\n"),
    ["pp = p", "pp + q"],
  ],
  [
    "an operand in a file with a syntax error",
    vector("export const s = p + q;\nexport const u = s.\n"),
    ["p = new", "p + q"],
  ],
  [
    "an operand in a block with a label",
    vector(`export function walk(vs: V[], start: V): V {
  let total = start;
  scan: { if (!vs.length) break scan; total = total + vs[0]; }
  return total;
}
`),
    ["total = start", "total = total", "total + vs", "total;"],
  ],
  [
    "a member whose object a macro computes",
    vector(
      "const s = p + q;\nconst { x } = s;\nexport const twice = x + (p + q).x + s.x;\nexport const other = (x: number) => x;\n"
    ),
    ["x: number, public", "x + s.x", "x;\nexport const other"],
  ],
  [
    "a key beside an operator",
    vector(`export function patch<T>(t: T, o: Partial<T>): T { return { ...t, ...o }; }
export const z = patch(p + q, { x: 3 });
export function f(a: V, b: V) { const sum = a + b, { x: sx } = sum; return sx; }
`),
    ["x: number, public", "x: 3", "x: sx"],
  ],
  [
    "a literal typed by a macro's result",
    vector("const s = p + q;\nexport const o: typeof s = { x: 1, y: 2 };\n"),
    ["x: number, public", "x: 1"],
  ],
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
    "a name outside a let: block that binds the same one",
    `import "@typesugar/std/syntax/do";
declare function users(): { id: number }[];
export const user = 1;
let: {
  user << users();
}
yield: { user.id }
export const next = user + 1;
`,
    ["user = 1", "user + 1"],
  ],
  [
    "a name that a let: expression binds",
    `import "@typesugar/std/syntax/do";
const id = 1;
export function f(ids: number[]) {
  const a = let: { id << ids; }
  yield: { id + 1 }
  return [a, id];
}
`,
    ["id = 1", "id << ", "id + 1", "id];"],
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
    ["radius: number", "radius: r", "r }:", "r * r"],
  ],
  [
    "a name that a match pattern binds, or one like it outside",
    `import "@typesugar/std/syntax/match";
type Shape = { kind: "circle"; radius: number } | { kind: "rect"; w: number; h: number };
const h = 2;
export function area(s: Shape): number {
  match: switch (s) {
    case { kind: "circle", radius }: return radius * h;
    case { kind: "rect", w, h }: return w * h;
  }
}
`,
    ["h = 2", "radius }", "radius * h", "h;\n    case", "w, h", "h }", "w * h", "h;\n  }"],
  ],
];

const SEARCHED: [string, string][] = [
  [
    "names",
    `import { keys } from "./prelude";
interface Point { x: number; y: number }
export class W { static names = keys<Point>();
  z = 1; }
`,
  ],
  ["both", vector("export const both = p + q;\nexport const n = 1;\n")],
  ["add", vector("export class W { add() { return p + q; }\n  z() { return 1; } }\n")],
  ["cell", vector('export class W { ["cell"] = 1; }\nexport const s = p + q;\n')],
];

describe("a short file whose generated code shares letters with the source", () => {
  const services = (source: string) => ({
    proxy: createPlugin(sources(source)).proxy,
    plain: createService(createHost(sources(source))),
  });

  it.each(REFUSED)(
    "refuses a rename that could change too little or too much: %s",
    (_, main, names) => {
      const files = sources(main);
      const { proxy } = createPlugin(files);
      for (const name of names) {
        const position = main.indexOf(name);
        expect(position, name).toBeGreaterThan(-1);
        for (const affixes of [true, false]) {
          const preferences = { providePrefixAndSuffixTextForRename: affixes };
          expect(
            proxy.findRenameLocations(MAIN, position, false, true, preferences),
            `${name} ${affixes}`
          ).toBeUndefined();
          expect(proxy.getRenameInfo(MAIN, position, preferences).canRename, name).toBe(false);
        }
      }
    }
  );

  it.each<[string, string, string[], string]>([
    [
      "a name in strings and comments too",
      vector(VECTORS[0][1]),
      ["sum = p", "sum];"],
      '// Print the sum.\nexport const label = ["sum", (p + q).x + "sum", NEW];',
    ],
  ])("renames %s", (_, main, names, expected) => {
    const files = sources(main);
    const { proxy } = createPlugin(files);
    for (const name of names) {
      const locations = proxy.findRenameLocations(MAIN, main.indexOf(name), false, false, {});
      const changes = locations!.map(({ textSpan }) => ({ span: textSpan, newText: "NEW" }));
      expect(apply(main, changes), name).toContain(expected);
    }
  });

  it("answers at the names that a match pattern binds", () => {
    const { proxy } = createPlugin(sources(GEOMETRY));
    for (const [name, type] of [
      ["x + y", "const x: number"],
      ["coordinates.length", "const coordinates: number[][]"],
    ]) {
      const position = GEOMETRY.indexOf(name);
      const { displayParts, textSpan } = proxy.getQuickInfoAtPosition(MAIN, position)!;
      expect(ts.displayPartsToString(displayParts)).toBe(type);
      expect(textSpan.start).toBe(position);
      const starts = (spans?: readonly ts.DocumentSpan[]) =>
        spans?.map((span) => span.textSpan.start);
      // `match:` writes the declaration, so it has no place in the source.
      expect(starts(proxy.getDefinitionAtPosition(MAIN, position))).toEqual([]);
      expect(starts(proxy.getReferencesAtPosition(MAIN, position))).toEqual([position]);
      expect(proxy.findRenameLocations(MAIN, position, false, false, {})).toBeUndefined();
    }
  });

  it.each(SEARCHED)("a search finds %s, whose value a macro wrote", (name, source) => {
    const { proxy, plain } = services(source);
    const spans = (service: ts.LanguageService) =>
      service.getNavigateToItems(name, undefined, MAIN).map((item) => item.textSpan);
    expect(spans(plain)).toHaveLength(1);
    expect(spans(proxy)).toEqual(spans(plain));
  });
});

const NUMBERS = vector("export const all = [(p - q).toFixed(), p.toFixed()];\n")
  .replace("combine(a: A, b: A): A;", "$&\n  /** @op - */\n  minus(a: A, b: A): A;")
  .replace("public y: number) {}", "$& toFixed() { return this.x; }")
  .replace(") };\nconst p", "), minus: (a, b) => new V(a.x - b.x, a.y - b.y) };\nconst p");

/** A derived type; every use of its name is marked, here and in the files below. */
const TAGGED = `import { pipe } from "typesugar";
import type { Eq } from "@typesugar/std";
/** A Vec has two sides.
 * @derive(Eq) */
export interface §Vec { x: number; y: number }
export const flip = (v: §Vec): §Vec => ({ x: v.y, y: v.x });
export const twice = pipe({ x: 1, y: 2 }, (v: §Vec) => flip(v), (v: §Vec) => v);
`;
/** As `TAGGED`, for a class with an operator. */
const OPERATED = vector("export { p, q };\nexport const sum: V = p + q;\n").replace(/\bV\b/g, "§V");
const ALIASED = `import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export type §Vec = { x: number; y: number };
export const zero: §Vec = { x: 0, y: 0 };
`;

/** A type whose generated code has its name in a string. */
const DESCRIBED = `import type { Debug } from "@typesugar/std";
/** @derive(Debug) */
export interface §Vec { x: number; y: number }
export const zero: §Vec = { x: 0, y: 0 };
`;

/** Variants of an `@adt`, whose generated code has an `isCircle`. */
const UNION = `export interface §Circle { radius: number }
export interface Square { side: number }
/** @adt */
export type Shape = §Circle | Square;
`;

/** The turn between two requests, in which a service's programs can be freed. */
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe("a rename of a type's own name finds every use, or is refused", () => {
  type Fixture = [name: string, isRenamed: boolean, main: string, others?: Record<string, string>];
  it.each<Fixture>([
    ["in one file", true, TAGGED],
    ["a type alias", true, ALIASED],
    [
      "imported by a file with a macro",
      true,
      TAGGED,
      {
        use: `import { pipe } from "typesugar";
import { flip, type §Vec } from "./main";
export const a = pipe({ x: 1, y: 2 }, (v: §Vec) => flip(v), (v: §Vec): §Vec => v);
`,
      },
    ],
    [
      "imported under another name",
      true,
      TAGGED,
      {
        use: `import type { §Vec as Pair } from "./main";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Line { from: Pair; to: Pair }
`,
      },
    ],
    [
      "exported again",
      true,
      TAGGED,
      {
        barrel: `export { flip, type §Vec } from "./main";\n`,
        use: `import type { §Vec } from "./barrel";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Line { from: §Vec }
`,
      },
    ],
    [
      "exported again in a namespace",
      true,
      TAGGED,
      {
        barrel: `export * as all from "./main";\n`,
        use: `import { all } from "./barrel";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Line { from: all.§Vec }
`,
      },
    ],
    [
      "in an import type",
      true,
      TAGGED,
      {
        use: `import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Line { from: import("./main").§Vec }
`,
      },
    ],
    [
      "exported again under another name",
      true,
      TAGGED,
      {
        barrel: `export type { §Vec as Pair } from "./main";\n`,
        use: `import type { Pair } from "./barrel";\nexport const v: Pair = { x: 1, y: 2 };\n`,
      },
    ],
    ["an operator's operand", false, OPERATED],
    [
      "with an operator in another file",
      false,
      OPERATED,
      {
        use: `import { p, §V, type Semi, semiV } from "./main";
export const r: §V = new §V(1, 2) + p;
export const { x } = r + p;
`,
      },
    ],
    [
      "a class with an operator only in another file",
      false,
      OPERATED.replace(" = p + q", " = p"),
      {
        use: `import { p, §V, type Semi, semiV } from "./main";
export const r: §V = new §V(1, 2) + p;
`,
      },
    ],
    [
      "beside another type of that name",
      true,
      TAGGED,
      {
        use: `import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Vec { z: number }
export const v: Vec = { z: 1 };
`,
      },
    ],
    [
      "a macro's type argument in another file",
      false,
      TAGGED,
      {
        use: `import { keys } from "./prelude";
import type { §Vec } from "./main";
export const names = keys<§Vec>();
`,
      },
    ],
    [
      "a type argument in another file, of a macro whose value is plain data",
      true,
      TAGGED,
      {
        use: `import { fieldNames } from "@typesugar/macros";
import type { §Vec } from "./main";
export const names = fieldNames<§Vec>();
`,
      },
    ],
    [
      "a type argument of a macro that writes its name, which the source reads",
      false,
      TAGGED,
      {
        use: `import { typeInfo } from "@typesugar/macros";
import type { §Vec } from "./main";
export const isVec = typeInfo<§Vec>().name === "Vec";
`,
      },
    ],
    [
      "generated code that a macro in another file uses",
      false,
      TAGGED,
      {
        use: `import { keys } from "./prelude";
import * as main from "./main";
export const names = keys<typeof main.§Vec.Eq>();
`,
      },
    ],
    [
      "generated code in another file",
      false,
      TAGGED,
      { use: `import { §Vec } from "./main";\nexport const same = §Vec.Eq.equals;\n` },
    ],
    [
      "in a tag in a file without macros",
      false,
      TAGGED,
      {
        use: `import type { §Vec } from "./main";
import type { Eq } from "@typesugar/std";
/** @impl Eq<§Vec> */
export const eqVec: Eq<§Vec> = { equals: () => true, notEquals: () => false };
`,
      },
    ],
    ["in a generated string", true, DESCRIBED],
    [
      "in a generated string, and in one that another file has",
      false,
      DESCRIBED,
      { use: `export const isVec = (text: string) => text.startsWith("Vec");\n` },
    ],
    [
      "in a generated string, and in another file's comment",
      true,
      DESCRIBED,
      { use: `// Not a Vec.\nexport const n = 1;\n` },
    ],
    [
      "in a generated string, and after an escape in a regular expression",
      false,
      DESCRIBED,
      { use: `export const isVec = (text: string) => /\\bVec\\b/.test(text);\n` },
    ],
    [
      "in a generated string, and in comments that end a block, a type and a list",
      true,
      DESCRIBED,
      {
        use: `export type T = { a: 1 /* Vec */ };\nexport function f() {\n  // Not a Vec.\n}\nexport const list = [\n  1, // Vec\n];\n`,
      },
    ],
    [
      "in a generated string, and in the path of an import",
      true,
      DESCRIBED,
      { Vec: `export const n = 1;\n`, use: `import { n } from "./Vec";\nexport const m = n;\n` },
    ],
    [
      "in a generated string, and in a regular expression",
      false,
      DESCRIBED,
      { use: `export const isVec = (text: string) => /^Vec \\{/.test(text);\n` },
    ],
    [
      "in a generated string, and in a property",
      false,
      DESCRIBED,
      { use: `export const kinds: Record<string, number> = { Vec: 1 };\n` },
    ],
    [
      "in a generated string, and in an enum's member",
      false,
      DESCRIBED,
      { use: `export enum Kind { Vec }\n` },
    ],
    [
      "in a generated string, and before a substitution",
      false,
      DESCRIBED,
      {
        use: `export const isVec = (text: string, end: string) => text.startsWith(\`Vec\${end}\`);\n`,
      },
    ],
    [
      // Without affixes, TypeScript's own rename also changes `Pair`.
      "exported again by its name and by another",
      false,
      TAGGED,
      {
        barrel: `export { flip, type §Vec, type §Vec as Pair } from "./main";\nexport * as all from "./main";\n`,
        use: `import { all, type Pair, type §Vec } from "./barrel";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */
export interface Line { from: Pair; to: §Vec; mid: all.§Vec; end: import("./main").§Vec }
`,
      },
    ],
    [
      "beside a type with the first new name that is tried",
      true,
      `${TAGGED}/** @derive(Eq) */
export interface Vec_ { z: number }
`,
    ],
    [
      "in a string that a macro in another file writes",
      false,
      TAGGED,
      {
        use: `import { typeInfo } from "@typesugar/macros";
import type { flip } from "./main";
export const info = typeInfo<ReturnType<typeof flip>>();
`,
        other: `import { info } from "./use";\nexport const isVec = info.name === "Vec";\n`,
      },
    ],
    [
      "as part of a generated name",
      false,
      `${UNION}export const size = (shape: Shape) => (isCircle(shape) ? shape.radius : shape.side);\n`,
    ],
  ])("%s: %s", async (_, isRenamed, main, others = {}) => {
    const marked = Object.entries({ main, ...others }).map(
      ([name, text]) => [path.join(DIR, `${name}.ts`), text] as const
    );
    const files = sources();
    for (const [file, text] of marked) files.set(file, text.replaceAll("§", ""));
    const uses = marked.flatMap(([file, text]) =>
      text
        .split("§")
        .slice(0, -1)
        .reduce<number[]>((starts, part) => [...starts, (starts.at(-1) ?? 0) + part.length], [])
        .map((start) => `${file}:${start}`)
    );
    const { proxy, languageService } = createPlugin(files);
    expect(languageService.getProgram()!.getSourceFile(MAIN)!.text).not.toBe(files.get(MAIN));
    for (const use of uses) {
      await nextTurn();
      const at = use.lastIndexOf(":");
      const [file, position] = [use.slice(0, at), Number(use.slice(at + 1))];
      const locations = proxy.findRenameLocations(file, position, false, false, {});
      const found = locations?.map((place) => `${place.fileName}:${place.textSpan.start}`);
      expect(found?.sort(), use).toEqual(isRenamed ? [...uses].sort() : undefined);
      expect(proxy.getRenameInfo(file, position, {}).canRename, use).toBe(isRenamed);
    }
  });
});

describe("a rename of a type that generated code names", () => {
  const unmarked = (text: string) => text.replaceAll("§", "");

  it.each<[string, string, number | undefined]>([
    ["renames it", "", 4],
    [
      "is refused where that package uses a generated name",
      "export const isRound = (shape: Shape) => isCircle(shape);\n",
      undefined,
    ],
  ])("in a package linked into node_modules %s", (_, rest, count) => {
    const main = `import type { Circle } from "@ws/shapes";\nexport const c: Circle = { radius: 1 };\n`;
    const files = sources(main);
    const shapes = path.join(LINKED, "shapes", "index.ts");
    files.set(shapes, unmarked(UNION) + rest);
    files.set(
      path.join(LINKED, "shapes", "package.json"),
      '{"name":"@ws/shapes","types":"index.ts"}'
    );
    const { proxy, languageService } = createPlugin(files);
    const program = languageService.getProgram()!;
    const file = program.getSourceFile(shapes)!;
    expect(program.isSourceFileFromExternalLibrary(file)).toBe(true);
    expect(file.text).toContain("function isCircle");
    const position = main.indexOf("Circle }");
    expect(proxy.findRenameLocations(MAIN, position, false, false, {})?.length).toBe(count);
  });

  it("isn't refused for another type of that name in a linked package's declarations", () => {
    const main = `import { n } from "@ws/built";\n${unmarked(ALIASED)}export const m = n;\n`;
    const files = sources(main);
    files.set(
      path.join(LINKED, "built", "package.json"),
      '{"name":"@ws/built","types":"index.d.ts"}'
    );
    files.set(
      path.join(LINKED, "built", "index.d.ts"),
      "/** @sample Vec */\nexport declare const n: number;\n"
    );
    const { proxy, languageService } = createPlugin(files);
    const names = languageService
      .getProgram()!
      .getSourceFiles()
      .map((file) => file.fileName);
    expect(names).toContain(path.join(LINKED, "built", "index.d.ts"));
    const position = main.indexOf("Vec =");
    expect(proxy.findRenameLocations(MAIN, position, false, false, {})).toHaveLength(2);
  });

  it("is refused where declarations that only an import reaches use a generated name", () => {
    const main = `import type { Check } from "./hand-written";\n${unmarked(UNION)}export type C = Check;\n`;
    const files = sources(main);
    files.set(HAND_WRITTEN, `export type Check = typeof import("./main").isCircle;\n`);
    const { proxy, languageService } = createPlugin(files);
    expect(languageService.getProgram()!.getSourceFile(HAND_WRITTEN)).toBeDefined();
    const position = main.indexOf("Circle {");
    expect(proxy.findRenameLocations(MAIN, position, false, false, {})).toBeUndefined();
  });

  it("runs no comptime code when another project may", () => {
    const main = `import { comptime } from "typesugar";
${unmarked(ALIASED)}export const answer = comptime(() => 6 * 7);
`;
    const { proxy, languageService } = createPlugin(sources(main));
    expect(languageService.getProgram()!.getSourceFile(MAIN)!.text).toContain("comptime(");
    setComptimeEvaluationEnabled(true);
    const position = main.indexOf("Vec =");
    expect(proxy.findRenameLocations(MAIN, position, false, false, {})).toHaveLength(2);
    expect(isComptimeEvaluationEnabled()).toBe(false);
    setComptimeEvaluationEnabled(true);
  });
});

describe("a rename in an expanded file changes what plain TypeScript's does, or nothing", () => {
  /** How many of the names (each with and without affixes) can't be renamed: fewer is better. */
  const REFUSALS: Record<string, string> = {
    "the shared fixture": "18 of 46",
    "declarations around generated code": "69 of 171",
    "a derived class in two files": "14 of 64",
    "a method that numbers have too": "36 of 110",
    "patterns that bind names": "22 of 28",
    "a name in strings and comments too": "38 of 74",
    "export follows": "28 of 68",
    "const follows": "28 of 70",
    "a function": "32 of 82",
    "a local named as a member": "48 of 84",
    "names on one line": "28 of 74",
    "a shorthand after an operator": "38 of 92",
    "a value beside a shorthand": "30 of 70",
    "exports after an operator": "32 of 70",
    "a property that a shorthand declares": "36 of 86",
    "names outside ASCII": "32 of 74",
    "aliases in two files": "46 of 112",
    "an alias of a derived type": "28 of 80",
    "a property that an operator's untyped result has": "54 of 106",
    "a derived class or its field, and a typeclass that @derive names": "12 of 38",
    "a typeclass that an @impl tag names": "28 of 66",
    "an operand, although a comment has the name": "28 of 70",
    "an operand in a file with a syntax error": "28 of 70",
    "an operand in a block with a label": "40 of 90",
    "a member whose object a macro computes": "40 of 86",
    "a key beside an operator": "64 of 110",
    "a literal typed by a macro's result": "44 of 74",
    "a name that a let: block binds": "16 of 22",
    "a name outside a let: block that binds the same one": "14 of 20",
    "a name that a let: expression binds": "14 of 20",
    "the key of a match pattern": "18 of 24",
    "a name that a match pattern binds, or one like it outside": "32 of 38",
    names: "8 of 18",
    both: "28 of 68",
    add: "28 of 70",
    cell: "28 of 68",
  };
  const FIXTURES: [name: string, main: string, use?: string][] = [
    ["the shared fixture", SOURCE],
    ["declarations around generated code", DECLARATIONS],
    [
      "a derived class in two files",
      DERIVED,
      `import { Money, sum } from "./main";
import { Money as Cash } from "./main";
export const first: Money = new Money(2), all = [first.cents, new Cash(1).half(), sum];
`,
    ],
    ["a method that numbers have too", NUMBERS],
    ["patterns that bind names", GEOMETRY],
    ...VECTORS.map(([name, rest, use]) => [name, vector(rest), use] as [string, string, string?]),
    ...REFUSED.map(([name, main]) => [name, main] as [string, string]),
    ...SEARCHED,
  ];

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

  it.each(FIXTURES)(
    "%s",
    async (name, main, use) => {
      const files = sources(main);
      if (use) files.set(path.join(DIR, "use.ts"), use);
      const { proxy, languageService } = createPlugin(files);
      const plain = createService(createHost(files));
      expect(languageService.getProgram()!.getSourceFile(MAIN)!.text).not.toBe(main);

      const editsAt = (service: ts.LanguageService, file: string, at: number, affixes: boolean) =>
        service
          .findRenameLocations(file, at, false, false, {
            providePrefixAndSuffixTextForRename: affixes,
          })
          ?.map(({ fileName, textSpan, prefixText = "", suffixText = "" }) => ({
            fileName,
            span: textSpan,
            newText: `${prefixText}NEW${suffixText}`,
          }))
          .sort((a, b) => a.fileName.localeCompare(b.fileName) || a.span.start - b.span.start);

      const refused = new Set<string>();
      const renames = new Map<
        string,
        { where: string; edits: NonNullable<ReturnType<typeof editsAt>> }
      >();
      let asked = 0;
      for (const file of use ? [MAIN, path.join(DIR, "use.ts")] : [MAIN]) {
        const text = files.get(file)!;
        for (const at of namesIn(file, text)) {
          await nextTurn();
          for (const affixes of [true, false]) {
            const where = `${path.basename(file)}:${at} ${text.slice(at, at + 12)} ${affixes}`;
            const preferences = { providePrefixAndSuffixTextForRename: affixes };
            const edits = editsAt(proxy, file, at, affixes);
            const expected = editsAt(plain, file, at, affixes);
            const { canRename } = proxy.getRenameInfo(file, at, preferences);
            if (!plain.getRenameInfo(file, at, preferences).canRename) {
              expect(canRename, where).toBe(false);
              continue;
            }
            expect(canRename, where).toBe(Boolean(edits?.length));
            asked++;
            if (!edits?.length) {
              refused.add(`${at} ${file} ${affixes}`);
              continue;
            }
            expect(edits, where).toEqual(expected);
            // Without affixes, TypeScript's own rename can break a `{ x }`.
            if (affixes) renames.set(JSON.stringify(edits), { where, edits });
          }
        }
      }

      const errors = () =>
        [...files.keys()]
          .flatMap((file) => [
            ...proxy.getSyntacticDiagnostics(file),
            ...proxy.getSemanticDiagnostics(file),
          ])
          .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
          .map((diagnostic) => diagnostic.code);
      const before = errors();
      const originals = new Map(files);
      const broken: string[] = [];
      for (const { where, edits } of renames.values()) {
        await nextTurn();
        for (const [file, text] of originals) {
          files.set(
            file,
            apply(
              text,
              edits.filter((edit) => edit.fileName === file)
            )
          );
        }
        const after = errors();
        if (after.join() !== before.join()) broken.push(`${where}: ${after}, not ${before}`);
      }
      expect(broken).toEqual([]);
      expect(`${refused.size} of ${asked}`).toBe(REFUSALS[name]);
    },
    60_000
  );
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
