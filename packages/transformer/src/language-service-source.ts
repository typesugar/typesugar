/**
 * The LanguageService methods `language-service.ts` has no override for.
 *
 * TypeScript holds the expanded code, so the positions and edits these return
 * are wrong for the file in the editor; applying such an edit damages it.
 * Each method is therefore answered from the source (`SOURCE_METHODS`,
 * Organize Imports, file renames), mapped, or passed on because it neither
 * takes nor returns a position (`PASSED_THROUGH`). A method that is none of
 * these, such as one a newer TypeScript adds, answers nothing for an expanded
 * file.
 */
import * as path from "path";
import type * as ts from "typescript";
import { mapTextSpanToOriginal, type PositionMapper } from "@typesugar/lsp-common";

/** Methods that read only the syntax of one file: the source has the answer. */
const SOURCE_METHODS = [
  "getSyntacticClassifications",
  "getEncodedSyntacticClassifications",
  "getNameOrDottedNameSpan",
  "getBreakpointStatementAtPosition",
  "getSmartSelectionRange",
  "getNavigationBarItems",
  "getNavigationTree",
  "getOutliningSpans",
  "getTodoComments",
  "getBraceMatchingAtPosition",
  "getIndentationAtPosition",
  "getFormattingEditsForRange",
  "getFormattingEditsForDocument",
  "getFormattingEditsAfterKeystroke",
  "getDocCommentTemplateAtPosition",
  "isValidBraceCompletionAtPosition",
  "getJsxClosingTagAtPosition",
  "getLinkedEditingRangeAtPosition",
  "getSpanOfEnclosingComment",
  "toggleLineComment",
  "toggleMultilineComment",
  "commentSelection",
  "uncommentSelection",
  "mapCode",
];

/** Methods with no position in the arguments or the result. */
const PASSED_THROUGH = [
  "cleanupSemanticCache",
  "clearSourceMapperCache",
  "getCompilerOptionsDiagnostics",
  "getSupportedCodeFixes",
  "applyCodeActionCommand",
  "getProgram",
  "getCurrentProgram",
  "getAutoImportProvider",
  "getNonBoundSourceFile",
  "getSourceMapper",
  "updateIsDefinitionOfReferencedSymbols",
  // Compiles the expanded code, as a build does.
  "getEmitOutput",
];

export interface SourceMethodsContext {
  tsModule: typeof ts;
  /** TypeScript's own service, which reads the expanded code. */
  expanded: ts.LanguageService;
  /** The project's host, its `getScriptSnapshot` and `getScriptVersion` reading the source. */
  sourceHost: ts.LanguageServiceHost;
  /** The file's transform, or null for a file TypeScript sees as written. */
  expandedResult(fileName: string): { original: string; mapper: PositionMapper } | null;
  /** Does TypeScript see any file of the project in expanded form? */
  hasExpandedFile(): boolean;
  /** Map a span that must be the user's own text; null when a macro generated it. */
  toSourceSpan(fileName: string, span: ts.TextSpan): ts.TextSpan | null;
  /** Map a source span to the expanded code. */
  toExpandedSpan(fileName: string, span: ts.TextSpan): ts.TextSpan | null;
}

type Method = (...args: never[]) => unknown;

export function installSourceMethods(proxy: ts.LanguageService, ctx: SourceMethodsContext): void {
  const { tsModule, expanded, sourceHost, expandedResult, toSourceSpan } = ctx;
  const target = proxy as unknown as Record<string, Method>;
  const own = expanded as unknown as Record<string, Method>;

  // Parses one file at a time and never builds a program.
  let syntax: Record<string, Method> | undefined;
  const syntaxOfSource = () =>
    (syntax ??= tsModule.createLanguageService(
      sourceHost,
      undefined,
      tsModule.LanguageServiceMode.Syntactic
    ) as unknown as Record<string, Method>);

  for (const name of Object.keys(expanded)) {
    if (typeof own[name] !== "function") continue;
    if (SOURCE_METHODS.includes(name)) {
      target[name] = (...args) =>
        expandedResult(args[0]) ? syntaxOfSource()[name](...args) : own[name](...args);
    } else if (PASSED_THROUGH.includes(name)) {
      target[name] = (...args) => own[name](...args);
    } else {
      target[name] = (...args) =>
        typeof args[0] === "string" && expandedResult(args[0]) ? undefined : own[name](...args);
    }
  }

  const toExpandedPosition = (fileName: string, position: number): number | null => {
    const result = expandedResult(fileName);
    return result ? result.mapper.toTransformed(position) : position;
  };

  // tsserver then checks the whole file instead of the visible region.
  if (target.getRegionSemanticDiagnostics) target.getRegionSemanticDiagnostics = () => undefined;

  /**
   * Computed on the source alone. An import may be there only for what a macro
   * expands to (an instance, an `@extension` import, a name in a JSDoc
   * `@derive`), which reads as unused, so none is removed: they are sorted and
   * combined.
   */
  proxy.organizeImports = (args, formatOptions, preferences) => {
    if (!expandedResult(args.fileName)) {
      return expanded.organizeImports(args, formatOptions, preferences);
    }
    if (args.mode === tsModule.OrganizeImportsMode.RemoveUnused) return [];
    const service = tsModule.createLanguageService({
      ...sourceHost,
      getScriptFileNames: () => [args.fileName],
      getCompilationSettings: () => ({
        ...sourceHost.getCompilationSettings(),
        noLib: true,
        noResolve: true,
        types: [],
      }),
    });
    try {
      const mode = tsModule.OrganizeImportsMode.SortAndCombine;
      return service.organizeImports({ ...args, mode }, formatOptions, preferences);
    } finally {
      service.dispose();
    }
  };

  /**
   * Computed on a program of the sources, built for this request: the expanded
   * code has lost the imports that only a macro used, and those need the new
   * path too.
   */
  proxy.getEditsForFileRename = (...args) => {
    if (!ctx.hasExpandedFile()) return expanded.getEditsForFileRename(...args);
    const service = tsModule.createLanguageService(sourceHost);
    try {
      return service.getEditsForFileRename(...args);
    } finally {
      service.dispose();
    }
  };

  // Off for expanded files: the editor then pastes the text as it is.
  if (typeof expanded.getPasteEdits === "function") {
    proxy.preparePasteEditsForFile = (fileName, ranges) =>
      !expandedResult(fileName) && expanded.preparePasteEditsForFile(fileName, ranges);
    proxy.getPasteEdits = (args, formatOptions) =>
      [args.targetFile, args.copiedFrom?.file].some((file) => file && expandedResult(file))
        ? { edits: [] }
        : expanded.getPasteEdits(args, formatOptions);
  }

  if (typeof expanded.getMoveToRefactoringFileSuggestions === "function") {
    proxy.getMoveToRefactoringFileSuggestions = (fileName, positionOrRange, ...rest) => {
      const [start, end] =
        typeof positionOrRange === "number"
          ? [positionOrRange, positionOrRange]
          : [positionOrRange.pos, positionOrRange.end];
      const span = ctx.toExpandedSpan(fileName, { start, length: end - start });
      if (!span) return { newFileName: "", files: [] };
      return expanded.getMoveToRefactoringFileSuggestions(
        fileName,
        typeof positionOrRange === "number"
          ? span.start
          : { pos: span.start, end: span.start + span.length },
        ...rest
      );
    };
  }

  proxy.getSemanticClassifications = ((fileName: string, ...rest: [never, never]) =>
    expandedResult(fileName)
      ? []
      : expanded.getSemanticClassifications(
          fileName,
          ...rest
        )) as ts.LanguageService["getSemanticClassifications"];

  /** `spans` holds a start, a length and a class for each name, in order of position. */
  proxy.getEncodedSemanticClassifications = (fileName, span, ...rest) => {
    const expandedSpan = ctx.toExpandedSpan(fileName, span);
    if (!expandedSpan) {
      return { spans: [], endOfLineState: tsModule.EndOfLineState.None };
    }
    const result = expanded.getEncodedSemanticClassifications(fileName, expandedSpan, ...rest);
    if (!expandedResult(fileName)) return result;
    const names = new Map<number, [number, number, number]>();
    for (let i = 0; i < result.spans.length; i += 3) {
      const [start, length, kind] = result.spans.slice(i, i + 3);
      const mapped = toSourceSpan(fileName, { start, length });
      if (mapped) names.set(mapped.start, [mapped.start, mapped.length, kind]);
    }
    const spans = [...names.values()].sort((a, b) => a[0] - b[0]).flat();
    return { ...result, spans };
  };

  proxy.getNavigateToItems = (...args) =>
    expanded.getNavigateToItems(...args).flatMap((item) => {
      const textSpan = declarationSpan(item.fileName, item.textSpan);
      return textSpan ? [{ ...item, textSpan }] : [];
    });

  proxy.getFileReferences = (fileName) =>
    expanded.getFileReferences(fileName).flatMap((reference) => {
      const textSpan = toSourceSpan(reference.fileName, reference.textSpan);
      const contextSpan =
        reference.contextSpan && toSourceSpan(reference.fileName, reference.contextSpan);
      return textSpan ? [{ ...reference, textSpan, contextSpan: contextSpan ?? undefined }] : [];
    });

  /** The span of a declaration, which may have generated code inside it. */
  function declarationSpan(fileName: string, span: ts.TextSpan): ts.TextSpan | null {
    const result = expandedResult(fileName);
    return result ? mapTextSpanToOriginal(span, result.mapper) : span;
  }

  /** Null for a declaration that a macro generated. */
  function sourceItem(item: ts.CallHierarchyItem): ts.CallHierarchyItem | null {
    const result = expandedResult(item.file);
    if (!result) return item;
    // The file itself, for a call at the top level.
    if (item.selectionSpan.length === 0) {
      return { ...item, span: { start: 0, length: result.original.length } };
    }
    const selectionSpan = toSourceSpan(item.file, item.selectionSpan);
    if (!selectionSpan) return null;
    // Editors reject an item whose span doesn't contain its name.
    const span = declarationSpan(item.file, item.span) ?? selectionSpan;
    const start = Math.min(span.start, selectionSpan.start);
    const end = Math.max(span.start + span.length, selectionSpan.start + selectionSpan.length);
    return { ...item, selectionSpan, span: { start, length: end - start } };
  }

  const sourceSpans = (fileName: string, spans: readonly ts.TextSpan[]) =>
    spans.map((span) => toSourceSpan(fileName, span)).filter((span) => span !== null);

  proxy.prepareCallHierarchy = (fileName, position) => {
    const at = toExpandedPosition(fileName, position);
    const found = at === null ? undefined : expanded.prepareCallHierarchy(fileName, at);
    if (!found) return undefined;
    if (!Array.isArray(found)) return sourceItem(found) ?? undefined;
    return found.map(sourceItem).filter((item) => item !== null);
  };

  proxy.provideCallHierarchyIncomingCalls = (fileName, position) => {
    const at = toExpandedPosition(fileName, position);
    if (at === null) return [];
    return expanded.provideCallHierarchyIncomingCalls(fileName, at).flatMap((call) => {
      const from = sourceItem(call.from);
      const fromSpans = sourceSpans(call.from.file, call.fromSpans);
      return from && fromSpans.length > 0 ? [{ from, fromSpans }] : [];
    });
  };

  proxy.provideCallHierarchyOutgoingCalls = (fileName, position) => {
    const at = toExpandedPosition(fileName, position);
    if (at === null) return [];
    return expanded.provideCallHierarchyOutgoingCalls(fileName, at).flatMap((call) => {
      const to = sourceItem(call.to);
      const fromSpans = sourceSpans(fileName, call.fromSpans);
      return to && fromSpans.length > 0 ? [{ to, fromSpans }] : [];
    });
  };

  proxy.getCompletionEntrySymbol = (fileName, position, name, source) => {
    const at = toExpandedPosition(fileName, position);
    return at === null ? undefined : expanded.getCompletionEntrySymbol(fileName, at, name, source);
  };
}

/** A host for the sources of the project `host` serves. */
export function sourceHostOf(
  host: ts.LanguageServiceHost,
  source: Pick<ts.LanguageServiceHost, "getScriptSnapshot" | "getScriptVersion">
): ts.LanguageServiceHost {
  return {
    ...source,
    getCompilationSettings: () => host.getCompilationSettings(),
    getScriptFileNames: () => host.getScriptFileNames(),
    getScriptKind: host.getScriptKind && ((fileName) => host.getScriptKind!(fileName)),
    getCurrentDirectory: () => host.getCurrentDirectory(),
    getDefaultLibFileName: (options) => host.getDefaultLibFileName(options),
    getNewLine: host.getNewLine && (() => host.getNewLine!()),
    useCaseSensitiveFileNames:
      host.useCaseSensitiveFileNames && (() => host.useCaseSensitiveFileNames!()),
    fileExists: (fileName) => host.fileExists(fileName),
    readFile: (fileName, encoding) => host.readFile(fileName, encoding),
    readDirectory: host.readDirectory && ((...args) => host.readDirectory!(...args)),
    directoryExists: host.directoryExists && ((name) => host.directoryExists!(name)),
    getDirectories: host.getDirectories && ((name) => host.getDirectories!(name)),
    realpath: host.realpath && ((name) => host.realpath!(name)),
  };
}

/** Packages typesugar's own expansion runs on: expanding them in their own editor project hangs it. */
const TOOLING_PACKAGES = [
  "@typesugar/core",
  "@typesugar/macros",
  "@typesugar/transformer",
  "@typesugar/ts-plugin",
  "@typesugar/eslint-plugin",
];

/** Is the tsconfig (or directory) `projectName` in one of typesugar's tooling packages? */
export function isToolingProject(projectName: string, sys: ts.System): boolean {
  for (let dir = projectName; dir !== path.dirname(dir); ) {
    dir = path.dirname(dir);
    const text = sys.readFile(path.join(dir, "package.json"));
    if (text === undefined) continue;
    try {
      return TOOLING_PACKAGES.includes((JSON.parse(text) as { name?: string }).name ?? "");
    } catch {
      return false;
    }
  }
  return false;
}
