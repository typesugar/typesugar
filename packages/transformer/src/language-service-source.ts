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

/** JSDoc tags that no macro reads; TypeScript has no node of their own for them. */
const DOCUMENTATION_TAGS = new Set([
  "alpha",
  "beta",
  "category",
  "default",
  "defaultValue",
  "description",
  "example",
  "experimental",
  "group",
  "internal",
  "note",
  "remarks",
  "since",
  "summary",
  "todo",
  "version",
]);

/** A file's transform: its source, and the code TypeScript sees. */
interface ExpandedFile {
  original: string;
  code: string;
  mapper: PositionMapper;
  /** What runs: `code` can have a macro's call as written, and this what it computed. */
  emitted: string;
}

/** Asks a program where a rename changes text. */
type Locate = (
  service: ts.LanguageService,
  fileName: string,
  position: number
) => readonly ts.RenameLocation[] | undefined;

export interface SourceMethodsContext {
  tsModule: typeof ts;
  /** TypeScript's own service, which reads the expanded code. */
  expanded: ts.LanguageService;
  /** The project's host, its `getScriptSnapshot` and `getScriptVersion` reading the source. */
  sourceHost: ts.LanguageServiceHost;
  /**
   * The file's transform, or null for a file TypeScript sees as written. For
   * what a request asks about; it may be newer than the program.
   */
  expandedResult(fileName: string): ExpandedFile | null;
  /**
   * The transform whose code the program holds: for what TypeScript answered.
   * A file that a macro reads can be saved while TypeScript works.
   */
  programResult(fileName: string): ExpandedFile | null;
  /**
   * With these files' texts replaced, the code a file would expand to; null
   * when its transform throws.
   */
  expandWith(texts: ReadonlyMap<string, string>): (fileName: string) => string | null;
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
  const { tsModule, expanded, sourceHost, expandedResult, programResult, toSourceSpan } = ctx;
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
    if (!programResult(fileName)) return result;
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
    const result = programResult(item.file);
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

const WORDS = /(\p{ID_Continue}+)/u;
/**
 * As `wordsIn`, for a word without `$`, but `$` ends a word, as in a template's
 * `Vec${x}`, and so does a backslash and a letter, as in `/\bVec/`.
 */
const textsIn = (text: string, word: string): number[] =>
  [
    ...text.matchAll(new RegExp(`(?<!(?<!\\\\)\\p{ID_Continue})${word}(?!\\p{ID_Continue})`, "gu")),
  ].map((match) => match.index);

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
  const { tsModule, expanded, expandedResult, programResult, toSourceSpan } = ctx;

  /**
   * The source of a declaration or statement that TypeScript found in the
   * expanded code, or null for one that a macro generated. Tokens at either end
   * often have no mapping (the printer writes `export`, `const` and closing
   * braces), and generated code maps onto the macro call. So the source's node
   * is the one of the same kind with that name, or, without a name, the smallest
   * of the same kind around the text that maps.
   */
  function declarationSpan(fileName: string, span: ts.TextSpan): ts.TextSpan | null {
    const result = programResult(fileName);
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
   * the same kind of thing is taken, then the use the mapper gives, any other
   * use, and last a declaration the source doesn't have there. A companion
   * is not a use of the name in the tag it comes from, and the `x` of a
   * generated `a.x` or `{ x: 1 }` is not a use of a variable `x`. An extension
   * method is a member only in the source.
   */
  function placesOf(fileName: string, result: ExpandedFile, name: string): Map<number, number> {
    let byName = namePlaces.get(result);
    if (!byName) namePlaces.set(result, (byName = new Map()));
    const known = byName.get(name);
    if (known) return known;
    const places = new Map<number, number>();
    const ranks = new Map<number, number>();
    const expandedFile = expanded.getProgram()?.getSourceFile(fileName);
    // Not kept for a transform that the program doesn't hold.
    if (expandedFile?.text !== result.code) return places;
    byName.set(name, places);
    const sourceFile = sourceFileOf(tsModule, fileName, result);
    const { length } = name;
    for (const at of wordsIn(result.code, name)) {
      const start = toSourceSpan(fileName, { start: at, length })?.start;
      if (start === undefined) continue;
      const [role, sourceRole] = [
        roleOf(expandedFile, at, length),
        roleOf(sourceFile, start, length),
      ];
      if (role !== sourceRole && !(role === "name" && sourceRole === "member")) continue;
      const kind = declarationKindOf(expandedFile, at, length);
      const declares = kind !== undefined && kind === declarationKindOf(sourceFile, start, length);
      if (kind !== undefined && !declares && !inExpression(sourceFile, start, length)) continue;
      let rank = kind === undefined ? 1 : 0;
      if (declares) rank = 3;
      else if (rank === 1 && result.mapper.toTransformed(start) === at) rank = 2;
      if (rank > (ranks.get(start) ?? -1)) {
        ranks.set(start, rank);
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
    const result = programResult(fileName);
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
   * The places a rename changes, or undefined when they aren't certain.
   *
   * A macro can replace a use of a name or give it another meaning, so neither
   * program knows every place by itself. The expanded code has lost the `p` of
   * `p + q`; in the source `p + q` has no type, and a name that a `seq:` block
   * or a pattern binds looks like one from outside it. Only when both give the
   * same places is the rename complete, so any difference refuses it, and so
   * does a place in generated code, unless `isRenamedByExpansion`.
   */
  function renameLocations(
    fileName: string,
    position: number,
    locate: Locate
  ): readonly ts.RenameLocation[] | undefined {
    const at = toExpandedName(fileName, position);
    const inExpanded = at === null ? undefined : locate(expanded, fileName, at);
    const words = new Set([sourceText(fileName, position)]);
    for (const { fileName: file, textSpan } of inExpanded ?? []) {
      if (!programResult(file)) words.add(sourceText(file, textSpan));
    }
    const touchesExpanded = inExpanded?.some((location) => programResult(location.fileName));
    if (!touchesExpanded && !isInExpandedFile(words)) return inExpanded;
    if (!inExpanded) return undefined;

    const inSource = locate(sourceService(), fileName, position) ?? [];
    const places = new Set(inSource.map(renamePlace));
    const found = new Set<string>();
    let inGenerated = false;
    for (const location of inExpanded) {
      const textSpan = sameText(location.fileName, location.textSpan);
      if (!textSpan) {
        inGenerated = true;
        continue;
      }
      const place = renamePlace({ ...location, textSpan });
      if (!places.has(place)) return undefined;
      found.add(place);
    }
    if (found.size === 0 || found.size < places.size) return undefined;
    if (hasUnknownUse(inExpanded, inSource) || isInWrittenString(inSource)) return undefined;
    return !inGenerated || tryRename(inExpanded, inSource) ? inSource : undefined;
  }

  // An editor asks whether a name can be renamed, and then for the places.
  let lastTrial: { program: WeakRef<ts.Program>; places: string; isRenamed: boolean } | undefined;
  function tryRename(
    inExpanded: readonly ts.RenameLocation[],
    inSource: readonly ts.RenameLocation[]
  ): boolean {
    const program = expanded.getProgram();
    if (!program) return false;
    const places = JSON.stringify([inExpanded.map(renamePlace), inSource.map(renamePlace)]);
    if (lastTrial?.places !== places || lastTrial.program.deref() !== program) {
      const isRenamed = isRenamedByExpansion(program, inExpanded, inSource);
      lastTrial = { program: new WeakRef(program), places, isRenamed };
    }
    return lastTrial.isRenamed;
  }

  /**
   * Does expanding the renamed source give the renamed expanded code, in every
   * file? Then the macros write the new name wherever they wrote the old one.
   * A generated name can follow it, as `isVec` does, if no source uses that.
   *
   * Asked only for the name of a type or class. Its uses are found by scope
   * alone; a member's depend on the types of expressions, and an expansion may
   * have none.
   */
  function isRenamedByExpansion(
    program: ts.Program,
    inExpanded: readonly ts.RenameLocation[],
    inSource: readonly ts.RenameLocation[]
  ): boolean {
    const name = sourceText(inSource[0].fileName, inSource[0].textSpan);
    const files = ownFilesOf(program);
    const fileNames = new Set(files.map((file) => file.fileName));
    if (
      // `$` ends a word below.
      name.includes("$") ||
      !inSource.some(isTypeDeclaration) ||
      // Without affixes, TypeScript can also rename an alias of the type.
      inSource.some((at) => sourceText(at.fileName, at.textSpan) !== name) ||
      [...inExpanded, ...inSource].some((at) => !fileNames.has(at.fileName))
    ) {
      return false;
    }
    if (files.some(({ fileName }) => hasUnknownUseIn(fileName, name, inSource))) return false;

    const sources = files.map((file) => programResult(file.fileName)?.original ?? file.text);
    let newName = `${name}_`;
    while ([...sources, ...files.map((file) => file.text)].some((text) => text.includes(newName))) {
      newName += "_";
    }
    const renamed = files.map(({ fileName }, i): [string, string] => [
      fileName,
      withNewName(sources[i], placesIn(fileName, inSource), newName),
    ]);
    const expand = ctx.expandWith(new Map(renamed.filter(([, text], i) => text !== sources[i])));
    const hasOtherUse = hasOtherUseIn(files, name, inSource);
    const isUsed = (word: string) => sources.some((text) => textsIn(text, word).length > 0);
    const mentions = (text: string) => text.toLowerCase().includes(name.toLowerCase());
    return files
      .filter(
        (file, i) => programResult(file.fileName) && (mentions(sources[i]) || mentions(file.text))
      )
      .every((file) => {
        const places = placesIn(file.fileName, inExpanded);
        const starts = new Set(places.map((at) => at.textSpan.start));
        // Macros also write the name in tags and strings, where TypeScript
        // doesn't rename. `hasUnknownUseIn` found no such tag in the source.
        const inText = textsIn(file.text, name)
          .filter(
            (start) =>
              !starts.has(start) &&
              (isInMacroTag(file, start) || (!hasOtherUse && isInString(file, start)))
          )
          .map((start) => ({
            fileName: file.fileName,
            textSpan: { start, length: name.length },
          }));
        // Or they name another type of that name.
        const code = expand(file.fileName);
        return [[...places, ...inText], places].some(
          (all) =>
            code !== null && isSameButForNames(withNewName(file.text, all, newName), code, isUsed)
        );
      });
  }

  /**
   * Has the source this name in its code anywhere but where it is renamed? That may be compared
   * with a generated string, and wouldn't follow it: `shape._tag === "Circle"`, `/^Circle/`,
   * `{ Circle: 1 }[shape._tag]`.
   */
  function hasOtherUseIn(
    files: readonly ts.SourceFile[],
    name: string,
    inSource: readonly ts.RenameLocation[]
  ): boolean {
    return files.some((file) => {
      const result = programResult(file.fileName);
      const source = result ? sourceFileOf(tsModule, file.fileName, result) : file;
      const starts = new Set(placesIn(file.fileName, inSource).map((at) => at.textSpan.start));
      return textsIn(source.text, name).some(
        (start) => !starts.has(start) && isInCode(source, start)
      );
    });
  }

  /**
   * Does a macro write the name of this type in a string that only the JavaScript has
   * (`typeInfo<User>()` is checked as written), and may the source compare it with something?
   */
  function isInWrittenString(inSource: readonly ts.RenameLocation[]): boolean {
    const program = expanded.getProgram();
    if (!program || !inSource.some(isTypeDeclaration)) return false;
    const name = sourceText(inSource[0].fileName, inSource[0].textSpan);
    const files = ownFilesOf(program);
    const inStrings = (fileName: string, text: string): number => {
      if (!text.includes(name)) return 0;
      const file = tsModule.createSourceFile(fileName, text, tsModule.ScriptTarget.Latest, true);
      return textsIn(text, name).filter((start) => isInString(file, start)).length;
    };
    const isWritten = files.some(({ fileName }) => {
      const result = programResult(fileName);
      return (
        result !== null &&
        result.emitted !== result.code &&
        inStrings(fileName, result.emitted) > inStrings(fileName, result.code)
      );
    });
    return isWritten && hasOtherUseIn(files, name, inSource);
  }

  /**
   * The program's files but for those of installed packages. By its path: TypeScript also calls
   * a file external when a link in `node_modules` leads to it, as to another package of the
   * workspace. Such a package's declarations are left out: they may mention another type of a
   * renamed one's name, and a rename that reaches them is refused.
   */
  const ownFilesOf = (program: ts.Program): ts.SourceFile[] =>
    program
      .getSourceFiles()
      .filter(
        (file) =>
          !program.isSourceFileDefaultLibrary(file) &&
          !file.fileName.includes("/node_modules/") &&
          !(file.isDeclarationFile && program.isSourceFileFromExternalLibrary(file))
      );

  /** Are the texts the same but for words that no source uses? */
  function isSameButForNames(
    text: string,
    other: string,
    isUsed: (word: string) => boolean
  ): boolean {
    const [words, others] = [text, other].map((code) => code.split(WORDS));
    return (
      words.length === others.length &&
      words.every(
        (word, i) =>
          word === others[i] ||
          (isWord(word) && isWord(others[i]) && !isUsed(word) && !isUsed(others[i]))
      )
    );
  }

  const placesIn = (
    fileName: string,
    locations: readonly ts.RenameLocation[]
  ): readonly ts.RenameLocation[] => locations.filter((at) => at.fileName === fileName);

  /** Is this the name in the source's declaration of an interface, a type alias, a class or an enum? */
  function isTypeDeclaration({ fileName, textSpan }: ts.RenameLocation): boolean {
    const file = sourceService().getProgram()?.getSourceFile(fileName);
    if (!file) return false;
    const end = textSpan.start + textSpan.length;
    const [parent, node] = nodesAround(file, textSpan.start, end).slice(-2);
    return (
      node !== undefined &&
      (tsModule.isInterfaceDeclaration(parent) ||
        tsModule.isTypeAliasDeclaration(parent) ||
        tsModule.isClassDeclaration(parent) ||
        tsModule.isEnumDeclaration(parent)) &&
      parent.name === node
    );
  }

  /** The text after a rename of these places in it. TypeScript lists some twice. */
  function withNewName(
    text: string,
    locations: readonly ts.RenameLocation[],
    newName: string
  ): string {
    let renamed = text;
    const places = new Map(locations.map((at) => [renamePlace(at), at]));
    for (const { textSpan, prefixText = "", suffixText = "" } of [...places.values()].sort(
      (a, b) => b.textSpan.start - a.textSpan.start
    )) {
      renamed =
        renamed.slice(0, textSpan.start) +
        prefixText +
        newName +
        suffixText +
        renamed.slice(textSpan.start + textSpan.length);
    }
    return renamed;
  }

  const renamePlace = (location: ts.RenameLocation): string => {
    const { fileName, textSpan, prefixText = "", suffixText = "" } = location;
    return JSON.stringify([fileName, textSpan.start, textSpan.length, prefixText, suffixText]);
  };

  /**
   * Is the same name in the source somewhere that neither program explains?
   * Both miss the `Eq` of `@derive(Eq)`: TypeScript finds no declaration for it
   * in the source, and the expanded code has lost it. A name that the expanded
   * code still has is another symbol's.
   */
  function hasUnknownUse(
    inExpanded: readonly ts.RenameLocation[],
    inSource: readonly ts.RenameLocation[]
  ): boolean {
    const names = new Map<string, Set<string>>();
    for (const { fileName, textSpan } of inExpanded) {
      const code = programResult(fileName)?.code;
      if (code === undefined) continue;
      const ofFile = names.get(fileName) ?? new Set();
      names.set(fileName, ofFile.add(code.slice(textSpan.start, textSpan.start + textSpan.length)));
    }
    return [...names].some(([fileName, ofFile]) =>
      [...ofFile].some((name) => hasUnknownUseIn(fileName, name, inSource))
    );
  }

  function hasUnknownUseIn(
    fileName: string,
    name: string,
    inSource: readonly ts.RenameLocation[]
  ): boolean {
    const result = programResult(fileName);
    const sourceFile = result
      ? sourceFileOf(tsModule, fileName, result)
      : expanded.getProgram()?.getSourceFile(fileName);
    if (!sourceFile) return false;
    const renamed = new Set(placesIn(fileName, inSource).map((at) => at.textSpan.start));
    const places = result && placesOf(fileName, result, name);
    return wordsIn(sourceFile.text, name).some(
      (start) =>
        !renamed.has(start) &&
        (isInMacroTag(sourceFile, start) ||
          (places !== null && !places.has(start) && isName(sourceFile, start, name)))
    );
  }

  /** An identifier, or a string that names a property: `{ "x": 1 }`, `a["x"]`. */
  function isName(file: ts.SourceFile, start: number, name: string): boolean {
    const [parent, node] = nodesAround(file, start, start + name.length).slice(-2);
    if (!node) return false;
    if (tsModule.isIdentifier(node)) return node.text === name;
    return (
      tsModule.isStringLiteralLike(node) &&
      node.text === name &&
      ((parent as ts.NamedDeclaration).name === node ||
        (tsModule.isBindingElement(parent) && parent.propertyName === node) ||
        tsModule.isElementAccessExpression(parent))
    );
  }

  /** Is this outside comments and the paths of imports? True if in doubt. */
  function isInCode(file: ts.SourceFile, start: number): boolean {
    const [parent, node] = nodesAround(file, start, start + 1).slice(-2);
    const inner = node ?? parent;
    if (!inner || inner.getStart(file) > start) return false;
    if (tsModule.isToken(inner)) {
      return !(
        (tsModule.isImportDeclaration(parent) || tsModule.isExportDeclaration(parent)) &&
        parent.moduleSpecifier === inner
      );
    }
    // Between the children of a node are only punctuation, keywords and comments.
    let from = inner.getStart(file);
    tsModule.forEachChild(inner, (child) => {
      if (child.end <= start) from = Math.max(from, child.end);
    });
    const { Latest } = tsModule.ScriptTarget;
    const scanner = tsModule.createScanner(Latest, true, file.languageVariant, file.text);
    scanner.resetTokenState(from);
    do scanner.scan();
    while (scanner.getTokenEnd() <= start);
    return scanner.getTokenStart() <= start;
  }

  function isInString(file: ts.SourceFile, start: number): boolean {
    const node = nodesAround(file, start, start + 1).at(-1);
    return (
      node !== undefined &&
      node.getStart(file) <= start &&
      (tsModule.isStringLiteralLike(node) ||
        tsModule.isTemplateHead(node) ||
        tsModule.isTemplateMiddleOrTemplateTail(node))
    );
  }

  /** Is this in a JSDoc tag that a macro may read, as `@impl Eq<User>`? */
  const isInMacroTag = (file: ts.SourceFile, start: number): boolean =>
    nodesAround(file, start, start + 1)
      .flatMap((node) => (node as { jsDoc?: ts.JSDoc[] }).jsDoc ?? [])
      .flatMap((doc) => doc.tags ?? [])
      .some(
        ({ kind, tagName, pos, end }) =>
          kind === tsModule.SyntaxKind.JSDocTag &&
          !DOCUMENTATION_TAGS.has(tagName.text) &&
          pos <= start &&
          start < end
      );

  /** The source of a span, if it has the same text there. */
  function sameText(fileName: string, span: ts.TextSpan): ts.TextSpan | null {
    const code = programResult(fileName)?.code;
    const mapped = toSourceSpan(fileName, span);
    if (code === undefined || !mapped) return mapped;
    const text = code.slice(span.start, span.start + span.length);
    return sourceText(fileName, mapped) === text ? mapped : null;
  }

  /** As `renameLocations`: a name without certain places can't be renamed. */
  function renameInfo(
    fileName: string,
    position: number,
    options: (ts.RenameInfoOptions & ts.UserPreferences) | undefined
  ): ts.RenameInfo {
    const service = expandedResult(fileName) ? sourceService() : expanded;
    const info = service.getRenameInfo(fileName, position, options);
    // The path in an import renames a file.
    if (!info.canRename || info.fileToRename !== undefined) return info;
    const locations = renameLocations(fileName, position, (asked, file, start) =>
      asked.findRenameLocations(file, start, false, false, options ?? {})
    );
    return locations?.length
      ? info
      : {
          canRename: false,
          localizedErrorMessage:
            "A macro rewrites code that uses this name, so it can't be renamed here.",
        };
  }

  /** A member of a value (`a.x`), the name of a property (`{ x: 1 }`), or another name. */
  function roleOf(file: ts.SourceFile, start: number, length: number): "member" | "key" | "name" {
    const [parent, node] = nodesAround(file, start, start + length).slice(-2);
    if (!node) return "name";
    if (tsModule.isPropertyAccessExpression(parent) && parent.name === node) return "member";
    if (tsModule.isQualifiedName(parent) && parent.right === node) return "member";
    const isKey =
      (tsModule.isBindingElement(parent) && parent.propertyName === node) ||
      ((tsModule.isPropertyAssignment(parent) ||
        tsModule.isClassElement(parent) ||
        tsModule.isTypeElement(parent)) &&
        parent.name === node);
    return isKey ? "key" : "name";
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
        const result = file && programResult(file.fileName);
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
    const result = programResult(fileName);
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
