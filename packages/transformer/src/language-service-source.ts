/**
 * The LanguageService methods `language-service.ts` has no override for.
 *
 * TypeScript holds the expanded code, so the positions and edits these return
 * are wrong for the file in the editor; applying such an edit damages it.
 * Each method is therefore answered from the source (`SOURCE_METHODS`,
 * `onOneSourceFile`, file renames), mapped, or passed on because it neither
 * takes nor returns a position (`PASSED_THROUGH`). A method that is none of
 * these, such as one a newer TypeScript adds, answers nothing for an expanded
 * file.
 */
import * as path from "path";
import type * as ts from "typescript";
import type { PositionMapper } from "@typesugar/lsp-common";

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
  // Compiles the expanded code, as a build does.
  "getEmitOutput",
];

/** A file's transform: its source, and the code TypeScript sees. */
interface ExpandedFile {
  original: string;
  code: string;
  mapper: PositionMapper;
}

export interface SourceMethodsContext {
  tsModule: typeof ts;
  /** TypeScript's own service, which reads the expanded code. */
  expanded: ts.LanguageService;
  /** The project's host, its `getScriptSnapshot` and `getScriptVersion` reading the source. */
  sourceHost: ts.LanguageServiceHost;
  /** The file's transform, or null for a file TypeScript sees as written. */
  expandedResult(fileName: string): ExpandedFile | null;
  /** Did a macro in the file report something, or its transform throw? */
  macrosFailed(fileName: string): boolean;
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
  const { declarationSpan, toExpandedName, nameSpan } = sourceAnswers(ctx);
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
        namedFiles(args[0]).some((file) => expandedResult(file)) ? undefined : own[name](...args);
    }
  }

  const toExpandedPosition = (fileName: string, position: number): number | null => {
    const result = expandedResult(fileName);
    return result ? result.mapper.toTransformed(position) : position;
  };

  // tsserver then checks the whole file instead of the visible region.
  if (target.getRegionSemanticDiagnostics) target.getRegionSemanticDiagnostics = () => undefined;

  /** Ask a service that sees `fileName` as written and no other file. */
  function onOneSourceFile<T>(fileName: string, ask: (service: ts.LanguageService) => T): T {
    const service = tsModule.createLanguageService({
      ...sourceHost,
      getScriptFileNames: () => [fileName],
      getCompilationSettings: () => ({
        ...sourceHost.getCompilationSettings(),
        noLib: true,
        noResolve: true,
        types: [],
      }),
    });
    try {
      return ask(service);
    } finally {
      service.dispose();
    }
  }

  // Reads one file's syntax, but TypeScript refuses it without a program.
  proxy.getTodoComments = (fileName, descriptors) =>
    expandedResult(fileName)
      ? onOneSourceFile(fileName, (service) => service.getTodoComments(fileName, descriptors))
      : expanded.getTodoComments(fileName, descriptors);

  /**
   * Computed on the source alone. An import may be there only for what a macro
   * expands to (an instance, an `@extension` import, a name in a JSDoc
   * `@derive`), which reads as unused, so none is removed: they are sorted and
   * combined. The same goes for a file whose macros failed, which TypeScript
   * sees as written.
   */
  proxy.organizeImports = (args, formatOptions, preferences) => {
    if (!expandedResult(args.fileName) && !ctx.macrosFailed(args.fileName)) {
      return expanded.organizeImports(args, formatOptions, preferences);
    }
    if (args.mode === tsModule.OrganizeImportsMode.RemoveUnused) return [];
    const mode = tsModule.OrganizeImportsMode.SortAndCombine;
    return onOneSourceFile(args.fileName, (service) =>
      service.organizeImports({ ...args, mode }, formatOptions, preferences)
    );
  };

  /**
   * Computed on a program of the sources, built for this request: the expanded
   * code has lost the imports of macros, and one that comes from the user's own
   * module (a re-export) needs the new path too.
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
      const mapped = nameSpan(fileName, { start, length });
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
        reference.contextSpan && declarationSpan(reference.fileName, reference.contextSpan);
      return textSpan ? [{ ...reference, textSpan, contextSpan: contextSpan ?? undefined }] : [];
    });

  /** Null for a declaration that a macro generated. */
  function sourceItem(item: ts.CallHierarchyItem): ts.CallHierarchyItem | null {
    const result = expandedResult(item.file);
    if (!result) return item;
    // The file itself, for a call at the top level.
    if (item.selectionSpan.length === 0) {
      return { ...item, span: { start: 0, length: result.original.length } };
    }
    const selectionSpan = nameSpan(item.file, item.selectionSpan);
    if (!selectionSpan) return null;
    // Editors reject an item whose span doesn't contain its name.
    const span = declarationSpan(item.file, item.span) ?? selectionSpan;
    const start = Math.min(span.start, selectionSpan.start);
    const end = Math.max(span.start + span.length, selectionSpan.start + selectionSpan.length);
    return { ...item, selectionSpan, span: { start, length: end - start } };
  }

  const sourceSpans = (fileName: string, spans: readonly ts.TextSpan[]) =>
    spans.map((span) => nameSpan(fileName, span)).filter((span) => span !== null);

  proxy.prepareCallHierarchy = (fileName, position) => {
    const at = toExpandedName(fileName, position);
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

  proxy.getCompletionEntrySymbol = (fileName, position, name, source, ...rest: []) => {
    const at = toExpandedPosition(fileName, position);
    return at === null
      ? undefined
      : expanded.getCompletionEntrySymbol(fileName, at, name, source, ...rest);
  };

  /**
   * tsserver collects the references of several projects, then asks each which
   * of them are definitions. TypeScript looks each one up in the expanded code
   * and writes the answer into it, so it gets copies placed there.
   */
  const { updateIsDefinitionOfReferencedSymbols: update } = own as unknown as DefinitionMarker;
  if (typeof update === "function") {
    (proxy as unknown as DefinitionMarker).updateIsDefinitionOfReferencedSymbols = (
      symbols,
      known
    ) => {
      const sourceOf = new Map<ts.DocumentSpan, ts.ReferencedSymbolEntry>();
      const copies = symbols.map((symbol) => ({
        ...symbol,
        references: symbol.references.flatMap((reference) => {
          const textSpan = ctx.toExpandedSpan(reference.fileName, reference.textSpan);
          if (!textSpan) return [];
          const copy = { ...reference, textSpan };
          sourceOf.set(copy, reference);
          return [copy];
        }),
      }));
      const updated = update(copies, {
        has: (span) => known.has(sourceOf.get(span) ?? span),
        add: (span) => known.add(sourceOf.get(span) ?? span),
      });
      if (updated) {
        for (const [copy, reference] of sourceOf) {
          reference.isDefinition = (copy as ts.ReferencedSymbolEntry).isDefinition;
        }
      }
      return updated;
    };
  }
}

/** Internal in TypeScript; tsserver calls it. */
interface DefinitionMarker {
  updateIsDefinitionOfReferencedSymbols(
    symbols: readonly ts.ReferencedSymbol[],
    known: { has(span: ts.DocumentSpan): boolean; add(span: ts.DocumentSpan): unknown }
  ): boolean;
}

/** The files a method's first argument names: itself, or the ones an object of arguments holds. */
function namedFiles(argument: unknown): string[] {
  if (typeof argument === "string") return [argument];
  if (typeof argument !== "object" || argument === null) return [];
  const { fileName, targetFile, file } = argument as Record<string, unknown>;
  return [fileName, targetFile, file].filter((name) => typeof name === "string");
}

const parsedSources = new WeakMap<ExpandedFile, ts.SourceFile>();

/** The source of an expanded file, parsed once per transform. */
function sourceFileOf(tsModule: typeof ts, fileName: string, result: ExpandedFile): ts.SourceFile {
  let sourceFile = parsedSources.get(result);
  if (!sourceFile) {
    const { Latest } = tsModule.ScriptTarget;
    sourceFile = tsModule.createSourceFile(fileName, result.original, Latest);
    parsedSources.set(result, sourceFile);
  }
  return sourceFile;
}

/** Per transform, for each name asked about: its places in the source and in the expanded code. */
const namePlaces = new WeakMap<ExpandedFile, Map<string, Map<number, number>>>();

/** Where `text` has `word` as a whole word. */
function wordsIn(text: string, word: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + word.length)) {
    if (!isInsideWord(text, at, word.length)) found.push(at);
  }
  return found;
}

const WORD = /^[\p{ID_Continue}$]+$/u;
const WORD_BEFORE = /[\p{ID_Continue}$]*$/u;
const WORD_AFTER = /^[\p{ID_Continue}$]*/u;

export const isWord = (text: string): boolean => WORD.test(text);

/** Does a word go on before or after these characters? */
export function isInsideWord(text: string, start: number, length: number): boolean {
  const end = start + length;
  // Two units each way, for a character outside the first plane.
  return (
    WORD_BEFORE.exec(text.slice(Math.max(start - 2, 0), start))![0] !== "" ||
    WORD_AFTER.exec(text.slice(end, end + 2))![0] !== ""
  );
}

interface Documented {
  documentation?: ts.SymbolDisplayPart[];
  tags?: ts.JSDocTagInfo[];
}

/** For the methods `language-service.ts` overrides: parts of TypeScript's answers, on the source. */
export function sourceAnswers(ctx: SourceMethodsContext) {
  const { tsModule, expanded, expandedResult, toSourceSpan } = ctx;

  /**
   * The source of a declaration or statement that TypeScript found in the
   * expanded code, or null for one that a macro generated. Tokens at either end
   * often have no mapping (the printer writes `export`, `const` and closing
   * braces), and generated code maps onto the macro call. So the source's node
   * is the one of the same kind with that name, or, without a name, the smallest
   * of the same kind around the text that maps.
   */
  function declarationSpan(fileName: string, span: ts.TextSpan): ts.TextSpan | null {
    const result = expandedResult(fileName);
    if (!result) return span;
    const { original, code, mapper } = result;
    const expandedFile = expanded.getProgram()?.getSourceFile(fileName);
    const spanEnd = span.start + span.length;
    // A span can start with the comments before its node.
    const inExpanded =
      expandedFile &&
      nodesAround(expandedFile, span.start, spanEnd)
        .filter(
          (node) =>
            node.end === spanEnd &&
            (node.getStart(expandedFile) === span.start ||
              startWithComments(node, code) === span.start)
        )
        .at(-1);
    if (!inExpanded) return toSourceSpan(fileName, span);

    const sourceFile = sourceFileOf(tsModule, fileName, result);
    let found: ts.Node | undefined;
    const name = nameOf(inExpanded);
    if (name) {
      const at = name.getStart(expandedFile);
      const mapped = toSourceSpan(fileName, { start: at, length: name.end - at });
      if (!mapped) return null;
      const nameEnd = mapped.start + mapped.length;
      found = nodesAround(sourceFile, mapped.start, nameEnd)
        .filter(
          (node) =>
            node.kind === inExpanded.kind && nameOf(node)?.getStart(sourceFile) === mapped.start
        )
        .at(-1);
    } else {
      const inSource = (p: number): number | null => {
        const o = /\s/.test(code[p]) ? null : mapper.toOriginal(p);
        return o !== null && original[o] === code[p] ? o : null;
      };
      let start: number | null = null;
      for (let p = span.start; start === null && p < spanEnd; p++) start = inSource(p);
      let last: number | null = null;
      for (let p = spanEnd - 1; last === null && p >= span.start; p--) last = inSource(p);
      if (start === null || last === null || last < start) return null;
      found = nodesAround(sourceFile, start, last + 1)
        .filter((node) => node.kind === inExpanded.kind)
        .at(-1);
    }
    if (!found) return null;
    const first =
      inExpanded.getStart(expandedFile) === span.start
        ? found.getStart(sourceFile)
        : startWithComments(found, original);
    return { start: first, length: found.end - first };
  }

  /** The nodes of `file` that contain `start` to `end`, the outermost first. */
  function nodesAround(file: ts.SourceFile, start: number, end: number): ts.Node[] {
    const nodes: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
      if (node.pos > start || node.end < end) return;
      nodes.push(node);
      tsModule.forEachChild(node, visit);
    };
    // A file has too many statements to try each for every name in it.
    let [low, high] = [0, file.statements.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (file.statements[middle].pos <= start) low = middle + 1;
      else high = middle;
    }
    if (low > 0) visit(file.statements[low - 1]);
    return nodes;
  }

  const startWithComments = (node: ts.Node, text: string): number =>
    node.pos + Math.max(text.slice(node.pos, node.end).search(/\S/), 0);

  /** The name a declaration, or the first of a list of variables, declares. */
  function nameOf(node: ts.Node): ts.Node | undefined {
    if (tsModule.isVariableStatement(node)) return nameOf(node.declarationList);
    if (tsModule.isVariableDeclarationList(node)) return nameOf(node.declarations[0]);
    const { name } = node as ts.NamedDeclaration;
    return name && tsModule.isComputedPropertyName(name) ? name.expression : name;
  }

  /**
   * Where each use of `name` in the source is in the expanded code. A macro's
   * code can map onto a name too, so of several places the one that declares
   * the same kind of thing is taken, then the one the mapper gives. A companion
   * is not a use of the name in the tag it comes from, and the `x` of a
   * generated `a.x` is not a use of a variable `x`.
   */
  function placesOf(fileName: string, result: ExpandedFile, name: string): Map<number, number> {
    let byName = namePlaces.get(result);
    if (!byName) namePlaces.set(result, (byName = new Map()));
    const known = byName.get(name);
    if (known) return known;
    const places = new Map<number, number>();
    const expandedFile = expanded.getProgram()?.getSourceFile(fileName);
    if (!expandedFile) return places;
    byName.set(name, places);
    const sourceFile = sourceFileOf(tsModule, fileName, result);
    const { length } = name;
    for (const at of wordsIn(result.code, name)) {
      const start = toSourceSpan(fileName, { start: at, length })?.start;
      if (start === undefined) continue;
      if (isMember(expandedFile, at, length) && !isMember(sourceFile, start, length)) continue;
      const kind = declarationKindOf(expandedFile, at, length);
      const declares = kind !== undefined && kind === declarationKindOf(sourceFile, start, length);
      if (kind !== undefined && !declares && !inExpression(sourceFile, start, length)) continue;
      if (declares || !places.has(start) || result.mapper.toTransformed(start) === at) {
        places.set(start, at);
      }
    }
    return places;
  }

  /** Is this an identifier outside decorators and comments? */
  function inExpression(file: ts.SourceFile, start: number, length: number): boolean {
    const nodes = nodesAround(file, start, start + length);
    const node = nodes.at(-1);
    return (
      node !== undefined &&
      tsModule.isIdentifier(node) &&
      node.end === start + length &&
      !nodes.some((outer) => tsModule.isDecorator(outer))
    );
  }

  /**
   * Where the expanded code has the name at `position`, or null when a macro
   * replaced it: the nearest mapped position would be another symbol's.
   */
  function toExpandedName(fileName: string, position: number): number | null {
    const result = expandedResult(fileName);
    if (!result) return position;
    const { original, mapper } = result;
    const before = WORD_BEFORE.exec(original.slice(0, position))![0].length;
    const after = WORD_AFTER.exec(original.slice(position))![0].length;
    if (before + after === 0) return mapper.toTransformed(position);
    const start = position - before;
    const name = original.slice(start, position + after);
    const at = placesOf(fileName, result, name).get(start);
    if (at !== undefined) return at + before;
    // The printer writes most keywords, so they have no place of their own.
    return isKeyword(name) && !isIdentifierAt(fileName, result, start, name.length)
      ? mapper.toTransformed(position)
      : null;
  }

  const isKeyword = (word: string): boolean => {
    const { Latest } = tsModule.ScriptTarget;
    const { Standard } = tsModule.LanguageVariant;
    const token = tsModule.createScanner(Latest, true, Standard, word).scan();
    return token >= tsModule.SyntaxKind.FirstKeyword && token <= tsModule.SyntaxKind.LastKeyword;
  };

  const isIdentifierAt = (
    fileName: string,
    result: ExpandedFile,
    start: number,
    length: number
  ): boolean => {
    const node = nodesAround(sourceFileOf(tsModule, fileName, result), start, start + length).at(
      -1
    );
    return node !== undefined && tsModule.isIdentifier(node) && node.end === start + length;
  };

  /** The source of a use of a name; null when generated code only maps onto one. */
  function nameSpan(fileName: string, span: ts.TextSpan): ts.TextSpan | null {
    const result = expandedResult(fileName);
    const mapped = toSourceSpan(fileName, span);
    if (!result || !mapped) return mapped;
    const name = result.code.slice(span.start, span.start + span.length);
    if (!isWord(name)) return mapped;
    return placesOf(fileName, result, name).get(mapped.start) === span.start ? mapped : null;
  }

  // Weakly held: a project's second program is large, and renames are rare.
  let heldSourceService: WeakRef<ts.LanguageService> | undefined;
  function sourceService(): ts.LanguageService {
    let service = heldSourceService?.deref();
    if (!service) {
      service = tsModule.createLanguageService(ctx.sourceHost);
      heldSourceService = new WeakRef(service);
    }
    return service;
  }

  /** Does an expanded file mention any of these words? If not, TypeScript's own answer is right. */
  const isInExpandedFile = (words: Set<string>): boolean =>
    ctx.sourceHost.getScriptFileNames().some((fileName) => {
      const original = expandedResult(fileName)?.original;
      return original !== undefined && [...words].some((word) => original.includes(word));
    });

  /** The source at a span, or the word at a position. */
  const sourceText = (fileName: string, at: ts.TextSpan | number): string => {
    const snapshot = ctx.sourceHost.getScriptSnapshot(fileName);
    if (!snapshot) return "";
    if (typeof at !== "number") return snapshot.getText(at.start, at.start + at.length);
    const text = snapshot.getText(0, snapshot.getLength());
    return WORD_BEFORE.exec(text.slice(0, at))![0] + WORD_AFTER.exec(text.slice(at))![0];
  };

  /**
   * The places a rename changes. A program of the sources knows every use the
   * user wrote, also those a macro replaced, and which name a shorthand or an
   * alias stands for. It can't resolve a name whose type a macro gives, such as
   * `x` in `(p + q).x`, so those come from the expanded code.
   */
  function renameLocations(
    fileName: string,
    position: number,
    locate: (
      service: ts.LanguageService,
      fileName: string,
      position: number
    ) => readonly ts.RenameLocation[] | undefined
  ): readonly ts.RenameLocation[] | undefined {
    const at = toExpandedName(fileName, position);
    const atCursor = at === null ? undefined : locate(expanded, fileName, at);
    const words = new Set([sourceText(fileName, position)]);
    for (const { fileName: file, textSpan } of atCursor ?? []) {
      if (!expandedResult(file)) words.add(sourceText(file, textSpan));
    }
    const touchesExpanded = atCursor?.some((location) => expandedResult(location.fileName));
    if (!touchesExpanded && !isInExpandedFile(words)) return atCursor;

    const service = sourceService();
    const found = new Map<string, ts.RenameLocation>();
    const keyOf = (file: string, start: number) => `${start} ${file}`;
    const add = (locations: readonly ts.RenameLocation[] | undefined) => {
      for (const location of locations ?? []) {
        const key = keyOf(location.fileName, location.textSpan.start);
        if (!found.has(key)) found.set(key, location);
      }
    };
    /** Where the source declares the name at a place in the expanded code. */
    const definitions = (file: string, start: number): ts.DocumentSpan[] => {
      if (!expanded.getProgram()?.getSourceFile(file)) return [];
      return (expanded.getDefinitionAtPosition(file, start) ?? []).flatMap((definition) => {
        const textSpan = nameSpan(definition.fileName, definition.textSpan);
        return textSpan ? [{ fileName: definition.fileName, textSpan }] : [];
      });
    };

    // The two programs can hold different files: macros remove and add imports.
    const addFromSource = (file: string, start: number) => {
      if (service.getProgram()?.getSourceFile(file)) add(locate(service, file, start));
    };

    addFromSource(fileName, position);
    if (found.size === 0 && at !== null && atCursor) {
      for (const definition of definitions(fileName, at)) {
        addFromSource(definition.fileName, definition.textSpan.start);
      }
    }

    let inExpanded = atCursor;
    if (found.size > 0) {
      const isSameName = (file: string, start: number) =>
        definitions(file, start).some((definition) =>
          found.has(keyOf(definition.fileName, definition.textSpan.start))
        );
      if (at === null || !isSameName(fileName, at)) {
        inExpanded = undefined;
        for (const location of found.values()) {
          // One with a prefix or suffix is two names in one place.
          if (location.prefixText || location.suffixText) continue;
          const start = toExpandedName(location.fileName, location.textSpan.start);
          if (start === null || !isSameName(location.fileName, start)) continue;
          inExpanded = locate(expanded, location.fileName, start);
          break;
        }
      }
    }
    for (const location of inExpanded ?? []) {
      const textSpan = nameSpan(location.fileName, location.textSpan);
      if (!textSpan || found.has(keyOf(location.fileName, textSpan.start))) continue;
      const unresolved = unresolvedName(service, location.fileName, textSpan);
      if (!unresolved) continue;
      const contextSpan =
        location.contextSpan && declarationSpan(location.fileName, location.contextSpan);
      add([{ ...location, textSpan, contextSpan: contextSpan ?? undefined }]);
      // Without a prefix, the variable that `{ x }` declares is renamed too.
      if (unresolved === "binding" && !location.prefixText && !location.suffixText) {
        addFromSource(location.fileName, textSpan.start);
      }
    }
    return found.size > 0 ? [...found.values()] : undefined;
  }

  /** Is this a name that a program of the sources finds no declaration for? */
  function unresolvedName(
    service: ts.LanguageService,
    fileName: string,
    { start, length }: ts.TextSpan
  ): "name" | "binding" | undefined {
    const program = service.getProgram();
    const file = program?.getSourceFile(fileName);
    const [parent, node] = file ? nodesAround(file, start, start + length).slice(-2) : [];
    if (!program || !node) return undefined;
    const isString = tsModule.isStringLiteralLike(node);
    if (isString ? !tsModule.isElementAccessExpression(parent) : !tsModule.isIdentifier(node)) {
      return undefined;
    }
    const checker = program.getTypeChecker();
    if (!checker.getSymbolAtLocation(node)?.declarations?.length) return "name";
    // In `const { x } = p + q`, `x` is also the name of a property. When that
    // isn't known, TypeScript makes one up from the pattern, undeclared.
    return tsModule.isBindingElement(parent) &&
      parent.name === node &&
      !parent.propertyName &&
      !parent.dotDotDotToken &&
      tsModule.isObjectBindingPattern(parent.parent) &&
      !checker.getTypeAtLocation(parent.parent).getProperty((node as ts.Identifier).text)
        ?.declarations?.length
      ? "binding"
      : undefined;
  }

  /** As `renameLocations`: the source answers, or the expanded code for a name only it resolves. */
  function renameInfo(
    fileName: string,
    position: number,
    options: ts.RenameInfoOptions | undefined
  ): ts.RenameInfo {
    if (!expandedResult(fileName)) return expanded.getRenameInfo(fileName, position, options);
    const inSource = sourceService().getRenameInfo(fileName, position, options);
    const at = inSource.canRename ? null : toExpandedName(fileName, position);
    if (at === null) return inSource;
    const inExpanded = expanded.getRenameInfo(fileName, at, options);
    if (!inExpanded.canRename) return inExpanded;
    const triggerSpan = nameSpan(fileName, inExpanded.triggerSpan);
    return triggerSpan ? { ...inExpanded, triggerSpan } : inSource;
  }

  /** Is this the `x` of an `a.x`? */
  function isMember(file: ts.SourceFile, start: number, length: number): boolean {
    const [parent, node] = nodesAround(file, start, start + length).slice(-2);
    return (
      node !== undefined && tsModule.isPropertyAccessExpression(parent) && parent.name === node
    );
  }

  /** The kind of the declaration that the name at `start` declares. */
  function declarationKindOf(
    file: ts.SourceFile,
    start: number,
    length: number
  ): ts.SyntaxKind | undefined {
    const [parent, node] = nodesAround(file, start, start + length).slice(-2);
    if (!node || tsModule.isPropertyAccessExpression(parent)) return undefined;
    return (parent as ts.NamedDeclaration).name === node ? parent.kind : undefined;
  }

  /** One entry for each place: a name in two merged declarations is listed for each. */
  function withoutRepeats<T extends Partial<ts.ReferencedSymbolEntry>>(entries: T[]): T[] {
    const places = new Map<string, T>();
    for (const entry of entries) {
      const place = `${entry.fileName}:${entry.textSpan!.start}+${entry.textSpan!.length}`;
      const known = places.get(place);
      if (!known || (!known.contextSpan && entry.contextSpan)) places.set(place, entry);
    }
    return [...places.values()];
  }

  /** The targets of `{@link}`. One in generated code becomes plain text. */
  function links(parts: ts.SymbolDisplayPart[]): ts.SymbolDisplayPart[] {
    return parts.map((part) => {
      const { target, ...rest } = part as ts.JSDocLinkDisplayPart;
      if (!target) return part;
      const textSpan = declarationSpan(target.fileName, target.textSpan);
      return textSpan
        ? { ...rest, target: { ...target, textSpan } }
        : {
            ...rest,
            kind: tsModule.SymbolDisplayPartKind[tsModule.SymbolDisplayPartKind.linkText],
          };
    });
  }

  function documentation<T extends Documented>(answer: T): T {
    return {
      ...answer,
      ...(answer.documentation && { documentation: links(answer.documentation) }),
      ...(answer.tags && {
        tags: answer.tags.map((tag) => (tag.text ? { ...tag, text: links(tag.text) } : tag)),
      }),
    };
  }

  /** tsserver reads line numbers from each entry's `file`, so it gets one with the source. */
  function relatedInformation(diagnostic: ts.Diagnostic): ts.Diagnostic {
    if (!diagnostic.relatedInformation) return diagnostic;
    return {
      ...diagnostic,
      relatedInformation: diagnostic.relatedInformation.flatMap((related) => {
        const { file, start, length = 0 } = related;
        const result = file && expandedResult(file.fileName);
        if (!result || start === undefined) return [related];
        const span = declarationSpan(file.fileName, { start, length });
        return span
          ? [{ ...related, ...span, file: sourceFileOf(tsModule, file.fileName, result) }]
          : [];
      }),
    };
  }

  /** The names a file's source imports: expansion removes the import of a macro. */
  function importedNames(fileName: string): Set<string> {
    const names = new Set<string>();
    const result = expandedResult(fileName);
    if (!result) return names;
    for (const statement of sourceFileOf(tsModule, fileName, result).statements) {
      const clause = tsModule.isImportDeclaration(statement) && statement.importClause;
      if (!clause) continue;
      if (clause.name) names.add(clause.name.text);
      const bindings = clause.namedBindings;
      if (!bindings) continue;
      if (tsModule.isNamespaceImport(bindings)) names.add(bindings.name.text);
      else for (const element of bindings.elements) names.add(element.name.text);
    }
    return names;
  }

  /** Is a completion that would add an import for a name the source imports already? */
  const isImported = (
    fileName: string,
    name: string,
    data: ts.CompletionEntryData | undefined
  ): boolean => data !== undefined && importedNames(fileName).has(name);

  /** One such completion per name, without its import: accepting it only inserts the name. */
  function completionEntries(
    fileName: string,
    entries: readonly ts.CompletionEntry[]
  ): ts.CompletionEntry[] {
    if (!entries.some((entry) => entry.data)) return [...entries];
    const imported = importedNames(fileName);
    const offered = new Set<string>();
    return entries.flatMap((entry) => {
      if (!entry.data || !imported.has(entry.name)) return [entry];
      if (offered.has(entry.name)) return [];
      offered.add(entry.name);
      const { source: _source, sourceDisplay: _display, hasAction: _action, ...rest } = entry;
      // Sorted as TypeScript sorts a name in scope.
      return [{ ...rest, sortText: "11" }];
    });
  }

  /** An action can name the lines it applies to, as line and character. */
  function refactors(
    fileName: string,
    infos: readonly ts.ApplicableRefactorInfo[]
  ): ts.ApplicableRefactorInfo[] {
    const result = expandedResult(fileName);
    const code = result && expanded.getProgram()?.getSourceFile(fileName);
    if (!code) return [...infos];
    const source = sourceFileOf(tsModule, fileName, result);
    const toSourceLines = (range: NonNullable<ts.RefactorActionInfo["range"]>) => {
      const [start, end] = [range.start, range.end].map(({ line, offset }) =>
        code.getPositionOfLineAndCharacter(line, offset)
      );
      const span = declarationSpan(fileName, { start, length: end - start });
      if (!span) return undefined;
      const [from, to] = [span.start, span.start + span.length].map((position) => {
        const { line, character } = source.getLineAndCharacterOfPosition(position);
        return { line, offset: character };
      });
      return { start: from, end: to };
    };
    return infos.map((info) => ({
      ...info,
      actions: info.actions.map((action) =>
        action.range ? { ...action, range: toSourceLines(action.range) } : action
      ),
    }));
  }

  return {
    declarationSpan,
    toExpandedName,
    nameSpan,
    renameLocations,
    renameInfo,
    withoutRepeats,
    documentation,
    relatedInformation,
    isImported,
    completionEntries,
    refactors,
  };
}

/** A host for the sources of the project `host` serves. */
export function sourceHostOf(
  host: ts.LanguageServiceHost,
  source: Pick<ts.LanguageServiceHost, "getScriptSnapshot" | "getScriptVersion">
): ts.LanguageServiceHost {
  const { useSourceOfProjectReferenceRedirect: redirects } = host as {
    useSourceOfProjectReferenceRedirect?(): boolean;
  };
  return {
    ...source,
    getCompilationSettings: () => host.getCompilationSettings(),
    getScriptFileNames: () => host.getScriptFileNames(),
    getScriptKind: host.getScriptKind && ((fileName) => host.getScriptKind!(fileName)),
    getProjectReferences: host.getProjectReferences && (() => host.getProjectReferences!()),
    getParsedCommandLine:
      host.getParsedCommandLine && ((fileName) => host.getParsedCommandLine!(fileName)),
    // Internal in TypeScript: a referenced project's sources, not its declarations.
    ...(redirects && { useSourceOfProjectReferenceRedirect: () => redirects.call(host) }),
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
