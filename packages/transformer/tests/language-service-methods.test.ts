/**
 * TypeScript sees the expanded code, so a LanguageService method that passes
 * on TypeScript's answer returns positions and edits for a text the user
 * doesn't have. These tests go through every method, then check the answers on
 * an expanded file against plain TypeScript's on the source.
 */
import { describe, it, expect, vi } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import init from "../src/language-service.js";
import "@typesugar/macros";

const DIR = path.resolve(__dirname, "../../../__virtual_editor_methods__");
const MAIN = path.join(DIR, "main.ts");
const PIPE = path.join(DIR, "pipe.ts");
const MODEL = path.join(DIR, "model.ts");
const NEW_PIPE = path.join(DIR, "tube.ts");
const NEW_MODEL = path.join(DIR, "shape.ts");

const FORMAT: ts.FormatCodeSettings = ts.getDefaultFormatCodeSettings("\n");

/** Expansion removes two imports and lengthens the interface, so every later position moves. */
const SOURCE = `import { pipe } from "./pipe";
import { fieldNames } from "@typesugar/macros";
import { unused } from "./pipe";
import type { Model } from "./model";

/** A user. */
export interface User { id: number; name: string }

export const names = [fieldNames<User>(), fieldNames<Model>()];

// TODO: shorten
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
    [MODEL, "export interface Model { a: 1 }\n"],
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
  projectName = path.join(DIR, "tsconfig.json"),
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

describe("every LanguageService method, on an expanded file", () => {
  /** TypeScript's own answer is right for these: it has no position in it. */
  const PASSED_ON = [
    "applyCodeActionCommand",
    "cleanupSemanticCache",
    "clearSourceMapperCache",
    "getAutoImportProvider",
    "getCompilerOptionsDiagnostics",
    "getCurrentProgram",
    "getEmitOutput",
    "getNonBoundSourceFile",
    "getProgram",
    "getSourceMapper",
    "getSupportedCodeFixes",
    "updateIsDefinitionOfReferencedSymbols",
  ];
  /** These take a position, checked below, and their answer has none. */
  const POSITION_IN = [
    "getApplicableRefactors",
    "getCompletionEntrySymbol",
    "getMoveToRefactoringFileSuggestions",
  ];
  const position = SOURCE.indexOf("greet(u");

  // One fake service whose every method records its call and returns the same object.
  const answer = {};
  const calls = new Map<string, unknown[]>();
  const real = ts.createLanguageService(createHost(sources()));
  const fake = Object.fromEntries(
    Object.keys(real).map((name) => [
      name,
      (...args: unknown[]) => {
        calls.set(name, args);
        return answer;
      },
    ])
  ) as unknown as ts.LanguageService;
  const { proxy } = createPlugin(sources(), undefined, fake);

  const call = (name: string): unknown => {
    try {
      return methodsOf(proxy)[name](MAIN, position, "", FORMAT, undefined, {});
    } catch {
      return "threw"; // It read a real answer's fields, so it doesn't pass the answer on.
    }
  };

  it.each(Object.keys(real).filter((name) => !POSITION_IN.includes(name)))("%s", (name) => {
    expect(call(name) === answer).toBe(PASSED_ON.includes(name));
  });

  it.each(POSITION_IN)("%s asks about the position in the expanded code", (name) => {
    methodsOf(proxy)[name](MAIN, position, "", FORMAT, undefined, {});
    const asked = calls.get(name)![1];
    expect(asked).toEqual(expect.any(Number));
    expect(asked).not.toBe(position);
  });

  it("a method this version of TypeScript doesn't have yet answers nothing", () => {
    const newer = { ...fake, getSomethingNew: () => answer } as unknown as ts.LanguageService;
    const plugin = createPlugin(sources(), undefined, newer);
    expect(methodsOf(plugin.proxy).getSomethingNew(MAIN, 0)).toBeUndefined();
    expect(methodsOf(plugin.proxy).getSomethingNew(PIPE, 0)).toBe(answer);
  });
});

describe("answers on an expanded file", () => {
  const { proxy, languageService: expanded } = createPlugin(sources());
  const plain = ts.createLanguageService(createHost(sources()));
  const at = (text: string) => SOURCE.indexOf(text);

  it("the fixture is expanded, and its positions move", () => {
    const text = expanded.getProgram()!.getSourceFile(MAIN)!.text;
    expect(text).toContain(`["id", "name"]`);
    expect(text).not.toContain("./model");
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
import type { Model } from "./model";
import { pipe, unused } from "./pipe";`);
      expect(rest).toBe("\n/** A user. */\nexport interface User { id: number; name: string }");
    });

    it("Remove Unused Imports does nothing: a macro may need what looks unused", () => {
      expect(organize(ts.OrganizeImportsMode.RemoveUnused)).toEqual([]);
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
    ["a module only a macro's argument needs", MODEL, NEW_MODEL, "./model", "./shape"],
  ])("renaming %s updates every import of it", (_, from, to, before, after) => {
    const edits = proxy.getEditsForFileRename(from, to, FORMAT, {});
    expect(edits.map((edit) => edit.fileName)).toEqual([MAIN]);
    expect(apply(SOURCE, edits[0].textChanges)).toBe(SOURCE.replaceAll(before, after));
  });

  it("call hierarchy finds the source's calls", () => {
    const item = proxy.prepareCallHierarchy(MAIN, at("greet(u")) as ts.CallHierarchyItem;
    expect(textOf(item.selectionSpan)).toBe("greet");
    expect(textOf(item.span)).toMatch(/^export function {3}greet[^]*\n\}$/);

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
    expect(outer.textSpan.start).toBe(at("export function outer"));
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
    expect(expands(path.join(DIR, "packages", name, "tsconfig.json"))).toBe(true);
  });

  it("nor typesugar's packages that use macros", () => {
    expect(expands(path.join(REPO, "packages/std/tsconfig.json"))).toBe(true);
  });
});
