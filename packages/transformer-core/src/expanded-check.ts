/**
 * The expanded-program check (PEP-060 item 3 W1): type-check program B, the
 * program over the expanded text, and report its diagnostics at the source
 * as written, through one diagnostic policy every host shares.
 *
 * _Program A_ is the program over the preprocessed source that the macros
 * query; _program B_ is a second Program over the text the expansion printed
 * (every file the macros left alone is A's own SourceFile, so only changed
 * files are parsed and bound again). This is not macro codegen: whole files
 * are printed and re-parsed, as the declaration emit does.
 *
 * The policy, numbered as in the PEP:
 * 1. One map per file: B → A through the expansion's source map, then A →
 *    the text as written through the preprocessing layers (comprehension
 *    rewrite, HKT rewrite), composed here.
 * 2. Generated code: a diagnostic whose span holds a source token from
 *    inside the invocation that produced it (origin-tags.ts) is placed at
 *    that token; a token a macro copied from elsewhere counts as generated.
 *    A generated span goes to the nearest enclosing source node inside the
 *    invocation, else to the invocation, with the expanded snippet as
 *    related information. Nothing is dropped.
 * 3. Cascades: a diagnostic only in generated code of an invocation that
 *    reported a macro error is dropped (listed in `dropped`).
 * 4. Directives: `@ts-expect-error`/`@ts-ignore` apply to the text as
 *    written, after mapping, in every expanded file (B's own copies are
 *    cleared: the printer can move them off the line they cover); TS2578
 *    is computed on the text as written. A directive that accepted a macro's
 *    error (core's `acceptsError`) is used, in every file.
 * 5. Unused bindings: B's unused-binding errors are dropped for a binding the
 *    source as written uses (resolved through A's checker), and for one that
 *    the source doesn't have, a macro's own: B can have the macro's call where
 *    the JavaScript has its expansion (core's `checkAsWritten`).
 * 6. Syntax errors come from A; a file with one gets no B diagnostics. Where
 *    the project's own TypeScript makes B, a file the macros left alone has its
 *    syntax errors from there: it can know syntax that TypeScript 6 doesn't.
 * 7. Duplicates (same code, span and message once mapped) collapse to one.
 * 8. Discarded code: where a macro dropped user code from its output, A's
 *    semantic diagnostics inside that code are reported (through
 *    `filterDiscarded`); A's semantic check runs only for those files.
 * 9. `erasableSyntaxOnly` is about the source: TS1294 is read from the syntax
 *    of A's text, and B's own, which also has the namespaces of generated
 *    companions, is dropped.
 * 10. A JavaScript file can't hold the types that generated code has in a
 *    TypeScript one: errors about a parameter without one there are dropped.
 *
 * @internal Shared by the CLI, the unplugin pipeline and `transformCode`;
 * not part of the public API. Browser-safe: no Node.js modules.
 */

import * as ts from "typescript";
import {
  TS9228,
  UNUSED_EXPECT_ERROR,
  commentDirectives,
  fileNameImported,
  forEachDescendant,
  hasModifier,
  isImportUsedByJSDocTag,
  isInstantiatedModule,
  type ErasedReads,
  isOwnSourceFile,
  isSyntheticNode,
  isUnchecked,
  type Keep,
  lineCoveredBy,
  parseAsWritten,
  preservesConstEnums,
  symbolReadBy,
  usedDirectivesIn,
  writeOf,
  type RawSourceMap,
  keepFor,
  VALUE_ERROR_CODES,
  valueReportedAt,
} from "@typesugar/core";
import { copyCompilerOptions } from "./compiler-options.js";
import { decodeSourceMap } from "./source-map-utils.js";
import type { DerivedCode } from "./derived-code.js";
import type { OriginSpan } from "./origin-tags.js";
import type { ErrorsIfOptional } from "./structural-uses.js";
import { leftGlobalCalls } from "./left-method-calls.js";
import { survivingMemberDiagnostics } from "./surviving-members.js";

/** One expanded file: its printed text and how to map it back. */
export interface ExpandedCheckFile {
  /** The expanded text served to program B. */
  readonly text: string;
  /** B → A source map (A: the text of program A's SourceFile), made on demand. */
  readonly map: () => RawSourceMap | null;
  /** The printed span of each macro output root (origin-tags.ts), made on demand. */
  readonly origins?: () => readonly OriginSpan[];
  /** What the derives made (derived-code.ts), for the check of the source, made on demand. */
  readonly derived?: () => DerivedCode | undefined;
  /** The TypeScript that the JavaScript is written from, where that isn't `text`: what is erased is gone. */
  readonly erased?: { readonly text: string; readonly map: () => RawSourceMap | null };
  /** Which of its member reads the JavaScript doesn't have (core's erased-expression.ts). */
  readonly erasedReads?: () => ErasedReads | undefined;
  /**
   * `"written"`: `map` goes straight to the text as written (the unplugin
   * pipeline's composed map), not to A's text; the policies that read A at
   * a position (2's invocation spans, 3, 8, and 5 but for added imports) are
   * skipped for this file.
   */
  readonly mapsTo?: "program" | "written";
}

/** The text as written of one file, and the layers from A's text to it. */
export interface WrittenText {
  readonly text: string;
  /** Applied in order: A's text → ... → the text as written. Null: unmappable. */
  readonly layers: ReadonlyArray<{ toOriginal(pos: number): number | null }>;
}

export type ExpandedDropReason =
  | "cascade"
  | "directive"
  | "unused-binding-used-as-written"
  | "unused-binding-of-a-macro"
  | "syntax-error-in-file"
  | "duplicate"
  | "reported-in-discarded-code"
  | "read-from-the-source"
  | "no-types-in-javascript";

export interface CheckExpandedProgramParams {
  /** Program A, which the expansion was made from. */
  readonly program: ts.Program;
  /** A's compiler host; B's serves the expanded text over it. */
  readonly host: ts.CompilerHost;
  /** B's roots and options (default: A's; `noEmit` is always set). */
  readonly rootNames?: readonly string[];
  readonly options?: ts.CompilerOptions;
  /** The expanded files, keyed by `key(fileName)`. */
  readonly expanded: ReadonlyMap<string, ExpandedCheckFile>;
  /** File name → the key of `expanded` (the CLI: `path.resolve`). Default: identity. */
  readonly key?: (fileName: string) => string;
  /** The text as written of a file whose A text was preprocessed; undefined: A's text is it. */
  readonly written?: (key: string) => WrittenText | undefined;
  /** Macro diagnostics, positioned in A's text: reported (mapped) and read by policy 3. */
  readonly macroDiagnostics?: readonly ts.Diagnostic[];
  /**
   * Where, in a file as written, the macros reported a member that wasn't erased (TS9228), when
   * that isn't in {@link macroDiagnostics}: the check finds it again.
   */
  readonly reportedMembers?: (key: string) => readonly number[] | undefined;
  /**
   * Where, in the text as written, the directives of a file are that accepted
   * a macro's error. Default: what the expansion recorded on A's SourceFile. A
   * host that caches an expansion for longer than A's SourceFile keeps them
   * with it.
   */
  readonly usedDirectives?: (key: string) => readonly number[] | undefined;
  /**
   * Policy 9: what `erasableSyntaxOnly` rejects in a file (`unerasableSyntax`),
   * in the text as written. Default: read from A's text and mapped. A host
   * whose expansion maps to the text as written has no map for A's text here,
   * and keeps this with the expansion.
   */
  readonly unerasable?: (key: string) => readonly ts.TextSpan[] | undefined;
  /** Keys of the files whose diagnostics are collected (default: all, with global ones). */
  readonly files?: ReadonlySet<string>;
  /** Policy 8: A's diagnostics in discarded code pass through this (the rules, until W6). */
  readonly filterDiscarded?: (diagnostics: readonly ts.Diagnostic[]) => readonly ts.Diagnostic[];
  /**
   * The source check's rules over B's own diagnostics, before anything else
   * (for its blind spots only; the expanded check registers none).
   */
  readonly filterRaw?: (
    diagnostics: readonly ts.Diagnostic[],
    programB: ts.Program
  ) => readonly ts.Diagnostic[];
  /**
   * Keep only the diagnostics this accepts, judged at A's positions (before
   * the written layers): the source check's blind spots. That
   * check reports A's own errors itself, and the macros', so policies 8 and 9
   * and unused directives are left to it. `isGenerated`: about code that only the expansion has.
   * What it returns is reported: the diagnostic, or the same with more to say.
   */
  readonly keepAtProgramPosition?: (
    d: ts.Diagnostic,
    isGenerated: boolean
  ) => ts.Diagnostic | undefined;
  /** `false`: return B's diagnostics in the expanded text, unmapped (strictOutput). */
  readonly mapPositions?: boolean;
  /** The program B reuses SourceFiles and resolutions from (default: `program`). */
  readonly reuse?: ts.Program;
  /** Makes program B. Default: with TypeScript 6. */
  readonly makeProgram?: (request: ExpandedProgramRequest) => ExpandedProgram;
}

export interface CheckExpandedProgramResult {
  /** Program B. */
  readonly program: ts.Program;
  /** What to report, at the positions as written (A's syntax and macro errors included). */
  readonly diagnostics: ts.Diagnostic[];
  /** The reported diagnostics that are only in generated code (PEP-060 Q2). */
  readonly generated: ReadonlySet<ts.Diagnostic>;
  /** Every B diagnostic not reported, with why (`--verbose` lists them). */
  readonly dropped: ReadonlyArray<{ diagnostic: ts.Diagnostic; reason: ExpandedDropReason }>;
  /**
   * B diagnostics neither reported nor dropped: none, unless the policy has
   * a hole (the corpus asserts it is empty). The source check's region
   * filter (`keepAtProgramPosition`) and `filterRaw` are not counted here.
   */
  readonly unaccounted: readonly ts.Diagnostic[];
}

/** What program B is made from. */
export interface ExpandedProgramRequest {
  /** Program A. */
  readonly program: ts.Program;
  readonly rootNames: readonly string[];
  readonly options: ts.CompilerOptions;
  /** Serves the expanded text over A's. */
  readonly host: ts.CompilerHost;
  /** The expanded text of a file; undefined for one the macros left alone. */
  readonly expandedText: (fileName: string) => string | undefined;
  /**
   * Whether `@ts-ignore` and `@ts-expect-error` are to do nothing in this file. Policy 4: the
   * printer keeps such a comment, but not always on the line above the code it was written over,
   * so B would apply it to the wrong line. It is applied as written instead.
   */
  readonly withoutDirectives: (fileName: string) => boolean;
  /** Does the check report on all of this file, and not only on what the source check can't see? */
  readonly isWhole: (fileName: string) => boolean;
  /** The program that SourceFiles and resolutions can be taken from. */
  readonly reuse: ts.Program | undefined;
}

/** Program B: TypeScript 6's, or an equivalent that the project's own TypeScript answers. */
export interface ExpandedProgram {
  readonly program: ts.Program;
  /** See {@link ErrorsIfOptional}. Default: TypeScript 6 is asked. */
  readonly errorsIfOptional?: ErrorsIfOptional;
}

/** B's unused-binding codes that policy 5 reads. */
const UNUSED_BINDING_CODES = new Set([6133, 6192, 6196, 6198, 6199, 6205]);

/** "This syntax is not allowed when 'erasableSyntaxOnly' is enabled." */
export const NOT_ERASABLE = 1294;

/** The TS1294 at `span` of `file`. */
export function notErasable(file: ts.SourceFile | undefined, span: ts.TextSpan): ts.Diagnostic {
  return {
    category: ts.DiagnosticCategory.Error,
    code: NOT_ERASABLE,
    file,
    start: span.start,
    length: span.length,
    messageText: "This syntax is not allowed when 'erasableSyntaxOnly' is enabled.",
  };
}

/**
 * Policy 9: what `erasableSyntaxOnly` rejects in `file`, at the places where
 * TypeScript's checker reports it. The checker decides by the syntax too.
 */
export function unerasableSyntax(
  file: ts.SourceFile,
  options: ts.CompilerOptions
): readonly ts.TextSpan[] {
  // `// @ts-nocheck`
  const { checkJsDirective } = file as { checkJsDirective?: { enabled: boolean } };
  if (!options.erasableSyntaxOnly || options.noCheck || checkJsDirective?.enabled === false) {
    return [];
  }

  const keepsConstEnums = preservesConstEnums(options);
  const found: Array<[start: number, end: number]> = [];
  const reported = (n: ts.Node, ambient: boolean): ts.Node | undefined => {
    if (ts.isParameter(n)) return ts.getModifiers(n) && n;
    if (ambient) return undefined;
    if (ts.isEnumDeclaration(n)) return n.name;
    if (ts.isModuleDeclaration(n))
      return isInstantiatedModule(n, keepsConstEnums) ? n.name : undefined;
    if (ts.isImportEqualsDeclaration(n)) return n;
    return ts.isExportAssignment(n) && n.isExportEquals ? n : undefined;
  };
  const nodes: Array<[node: ts.Node, ambient: boolean]> = [[file, false]];
  for (const [n, within] of nodes) {
    const ambient = within || hasModifier(n, ts.SyntaxKind.DeclareKeyword);
    const at = reported(n, ambient);
    if (at) found.push([at.getStart(file), at.end]);
    if (ts.isTypeAssertionExpression(n)) found.push([n.getStart(file), n.expression.pos]);
    ts.forEachChild(n, (child) => void nodes.push([child, ambient]));
  }
  return found.sort(([a], [b]) => a - b).map(([start, end]) => ({ start, length: end - start }));
}

interface FileMap {
  /** Sorted generated offsets of mapped tokens. */
  generated: number[];
  /** The source offset of each. */
  original: number[];
  /** The source offsets, sorted (for coverage queries). */
  covered: number[];
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lowerBound(xs: readonly number[], x: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function buildFileMap(map: RawSourceMap, expandedText: string, targetText: string): FileMap {
  const decoded = decodeSourceMap(map);
  const genStarts = lineStarts(expandedText);
  const origStarts = lineStarts(targetText);
  const pairs: Array<[number, number]> = [];
  decoded.mappings.forEach((segments, line) => {
    if (line >= genStarts.length) return;
    for (const s of segments) {
      if (s.sourceLine === undefined || s.sourceColumn === undefined) continue;
      if (s.sourceLine >= origStarts.length) continue;
      pairs.push([genStarts[line] + s.generatedColumn, origStarts[s.sourceLine] + s.sourceColumn]);
    }
  });
  pairs.sort((a, b) => a[0] - b[0]);
  const fm: FileMap = { generated: [], original: [], covered: [] };
  for (const [g, o] of pairs) {
    if (fm.generated[fm.generated.length - 1] === g) continue;
    fm.generated.push(g);
    fm.original.push(o);
  }
  fm.covered = [...fm.original].sort((a, b) => a - b);
  return fm;
}

/** The deepest node of `sf` containing `pos` (a top-down walk; no parent pointers needed). */
function deepestNodeAt(sf: ts.SourceFile, pos: number): ts.Node {
  let node: ts.Node = sf;
  for (;;) {
    const child = node.forEachChild((c) => (c.pos <= pos && pos < c.end ? c : undefined));
    if (!child) return node;
    node = child;
  }
}

/** The nodes of `sf` containing `pos`, outermost first. */
function nodesAt(sf: ts.SourceFile, pos: number): ts.Node[] {
  const nodes: ts.Node[] = [sf];
  let node: ts.Node = sf;
  for (;;) {
    const child = node.forEachChild((c) => (c.pos <= pos && pos < c.end ? c : undefined));
    if (!child) return nodes;
    nodes.push(child);
    node = child;
  }
}

/** How many names around it {@link counterpartOf} tries. */
const NAMES_TRIED = 16;

/**
 * The node of `target` that the one at `start` of `file` was, when no token of it is in the source
 * map: the same child of the same node, found from a name beside or above it (`load`, in
 * `load("/x", () => {})`, and `stop`, in `function stop() { return; }`). Nothing where the two
 * differ on the way.
 */
function counterpartOf(
  file: ts.SourceFile,
  start: number,
  length: number,
  target: ts.SourceFile,
  sourceOf: (pos: number) => number | undefined
): ts.Node | undefined {
  const path = nodesAt(file, start);
  const isAt = (n: ts.Node) => n.getStart(file) === start && !isStatementList(n);
  let last = path.findIndex((n) => isAt(n) && n.end === start + length);
  if (last < 0) last = path.length - 1;
  if (!isAt(path[last])) return undefined;

  const isSame = (here: ts.Node, there: ts.Node): boolean =>
    sourceOf(here.getStart(file)) === there.getStart(target);
  let tried = 0;
  for (let i = last - 1; i > 0; i--) {
    const names: ts.Node[] = [];
    const collect = (n: ts.Node): void => {
      if (n === path[i + 1] || names.length >= NAMES_TRIED) return;
      if (ts.isIdentifier(n) || ts.isLiteralExpression(n)) names.push(n);
      else ts.forEachChild(n, collect);
    };
    collect(path[i]);
    for (const name of names) {
      if (tried++ >= NAMES_TRIED) return undefined;
      const src = sourceOf(name.getStart(file));
      if (src === undefined) continue;
      // Up from the name to the node around both, in each, and down again.
      let there = nodesAt(target, src).pop();
      let here = nodesAt(file, name.getStart(file)).pop();
      while (here && there && here !== path[i] && here.kind === there.kind) {
        here = ancestorIn(file, here);
        there = ancestorIn(target, there);
      }
      // `map(o, f)` or `Point.Eq.equals(o, f)`, for `o.map(f)`.
      if (here && ts.isCallExpression(here) && there && ts.isPropertyAccessExpression(there)) {
        const call = ancestorIn(target, there);
        if (call && ts.isCallExpression(call) && call.expression === there) there = call;
      }
      if (here !== path[i] || here.kind !== there?.kind) continue;
      for (let k = i; there && k < last; k++) {
        there = sameChild(path[k], path[k + 1], there, isSame);
      }
      if (there) return there;
    }
  }
  return undefined;
}

/**
 * The child of `other` that `child` is of `parent`, if they have as many and it is of that kind.
 * `isSame`: do two names or literals, of the two, have one place in the source?
 */
function sameChild(
  parent: ts.Node,
  child: ts.Node,
  other: ts.Node,
  isSame: (node: ts.Node, other: ts.Node) => boolean
): ts.Node | undefined {
  if (
    ts.isCallExpression(parent) &&
    ts.isCallExpression(other) &&
    ts.isPropertyAccessExpression(other.expression) &&
    parent.arguments.length === other.arguments.length + 1 &&
    (!ts.isPropertyAccessExpression(parent.expression) ||
      isSame(parent.arguments[0], other.expression.expression))
  ) {
    // The receiver of a method call became the first argument.
    const found = other.arguments[parent.arguments.indexOf(child as ts.Expression) - 1];
    return found?.kind === child.kind ? found : undefined;
  }
  const [children, others] = [parent, other].map((n) => {
    const all: ts.Node[] = [];
    ts.forEachChild(n, (c) => void all.push(c));
    return all;
  });
  const found = others[children.indexOf(child)];
  return children.length === others.length && found?.kind === child.kind ? found : undefined;
}

/** The node around `n`, which may be of a file without parent links. */
function ancestorIn(file: ts.SourceFile, n: ts.Node): ts.Node | undefined {
  if (n.parent) return n.parent;
  const path = nodesAt(file, n.getStart(file));
  return path[path.indexOf(n) - 1];
}

function isStatementList(n: ts.Node): boolean {
  return (
    ts.isSourceFile(n) ||
    ts.isBlock(n) ||
    ts.isModuleBlock(n) ||
    ts.isCaseBlock(n) ||
    ts.isCaseClause(n) ||
    ts.isDefaultClause(n)
  );
}

/** The word at `start` of `text`, else one character. */
function tokenLength(text: string, start: number): number {
  const word = /^[\w$]+/.exec(text.slice(start, start + 256));
  return word ? word[0].length : 1;
}

/**
 * An offset in the text that `layers` start from, in the text as written. One that a layer
 * can't map, inside text it inserted, goes to the nearest one before it that it can.
 */
function offsetAsWritten(pos: number, { layers }: WrittenText): number {
  let p = pos;
  for (const layer of layers) {
    let mapped: number | null = null;
    for (let q = p; q >= 0 && mapped === null && p - q < 4096; q--) mapped = layer.toOriginal(q);
    p = mapped ?? 0;
  }
  return p;
}

/** `d`, positioned in the text that `written`'s layers start from, moved to `file`, the one as written. */
export function diagnosticAsWritten<D extends ts.DiagnosticRelatedInformation>(
  d: D,
  written: WrittenText,
  file: ts.SourceFile
): D {
  if (d.start === undefined) return { ...d, file };
  const start = offsetAsWritten(d.start, written);
  const end = offsetAsWritten(d.start + (d.length ?? 0), written);
  return { ...d, file, start, length: end > start ? end - start : tokenLength(file.text, start) };
}

/**
 * `program`'s file `fileName`, for a host of another program to return. When a
 * package is installed twice, a program has a stand-in for the second copy's
 * files that shows the first's, and TypeScript refuses one from a host. This is
 * the file behind it.
 */
export function reusableSourceFile(
  program: ts.Program,
  fileName: string
): ts.SourceFile | undefined {
  const file = program.getSourceFile(fileName) as
    | (ts.SourceFile & { redirectInfo?: { unredirected: ts.SourceFile } })
    | undefined;
  return file?.redirectInfo?.unredirected ?? file;
}

/** Policy 10: a parameter, a rest parameter or a binding is implicitly `any`. */
const UNTYPED_NAME: ReadonlySet<number> = new Set([7006, 7019, 7031]);

/** The name of the parameter or binding at `start`, however the text around it is laid out. */
function nameAt(text: string, start: number): string | undefined {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, /* skipTrivia */ true);
  scanner.setText(text, start);
  const first = scanner.scan();
  const token = first === ts.SyntaxKind.DotDotDotToken ? scanner.scan() : first;
  return token >= ts.SyntaxKind.Identifier ? scanner.getTokenValue() : undefined;
}

/** TypeScript's CommentDirectiveType.ExpectError. */
const EXPECT_ERROR = 0;

/**
 * Program B by TypeScript 6. Only changed files are parsed and bound again, and those whose unused
 * names B is to report: TypeScript notes on a symbol that it is used, also when a macro only asked
 * A's checker what a name means that the code assigns.
 */
export function makeExpandedProgram(request: ExpandedProgramRequest): ExpandedProgram {
  const { host: base, reuse, options } = request;
  const hasOwnSymbols = (file: ts.SourceFile): boolean =>
    !!(options.noUnusedLocals || options.noUnusedParameters) &&
    !file.isDeclarationFile &&
    request.isWhole(file.fileName);
  const hasIdleDirectives = (file: ts.SourceFile): boolean =>
    request.withoutDirectives(file.fileName) && commentDirectives(file).length > 0;
  const host: ts.CompilerHost = Object.create(base);
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreate) => {
    const text = base.readFile(fileName);
    if (text === undefined) {
      // A host that makes SourceFiles it can't read as text (an in-memory
      // host's empty lib files).
      return base.getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreate);
    }
    const old = reuse && reusableSourceFile(reuse, fileName);
    if (old?.text === text && !hasOwnSymbols(old) && !hasIdleDirectives(old)) return old;
    const sf = ts.createSourceFile(fileName, text, languageVersionOrOptions, true);
    // On a SourceFile made here, never on one that A owns.
    if (hasIdleDirectives(sf)) {
      (sf as unknown as { commentDirectives?: unknown }).commentDirectives = undefined;
    }
    return sf;
  };
  return { program: ts.createProgram(request.rootNames, request.options, host, reuse) };
}

/**
 * Type-check the expanded program and report its diagnostics at the source
 * as written, through the policy above.
 */
export function checkExpandedProgram(
  params: CheckExpandedProgramParams
): CheckExpandedProgramResult {
  const A = params.program;
  const key = params.key ?? ((f: string) => f);
  const mapPositions = params.mapPositions !== false;

  // --- Program B -----------------------------------------------------------
  const base = params.host;
  const lookup = (fileName: string) => params.expanded.get(key(fileName))?.text;
  // B is served the expanded text unmodified: `@opaque` types as declared
  // (PEP-060 item 3 Q1 (b)), with what the JavaScript erases as it was written.
  const readFile = (fileName: string): string | undefined =>
    lookup(fileName) ?? base.readFile(fileName);
  // Not the files of another copy of TypeScript (`transformCode` with a program
  // made by the caller's own): the two copies' numbering would collide.
  const given = params.reuse ?? A;
  const reuse = given.getSourceFiles().every(isOwnSourceFile) ? given : undefined;
  // Inherits the rest of `base` (a class instance's methods too, which a
  // spread would lose).
  const host: ts.CompilerHost = Object.create(base);
  Object.assign(host, {
    fileExists: (f: string) => lookup(f) !== undefined || base.fileExists(f),
    readFile,
  });
  const inScope = (fileName: string) => !params.files || params.files.has(key(fileName));
  /** Does the source check report on the files, and this one only what that can't see? */
  const isPartial = !!params.keepAtProgramPosition;
  const keep = params.keepAtProgramPosition ?? ((d: ts.Diagnostic) => d);
  const { program: B, errorsIfOptional } = (params.makeProgram ?? makeExpandedProgram)({
    program: A,
    rootNames: params.rootNames ?? A.getRootFileNames(),
    options: copyCompilerOptions(params.options ?? A.getCompilerOptions(), { noEmit: true }),
    host,
    expandedText: lookup,
    withoutDirectives: (f) => mapPositions && lookup(f) !== undefined,
    isWhole: (f) => inScope(f) && !isPartial,
    reuse,
  });

  const dropped: Array<{ diagnostic: ts.Diagnostic; reason: ExpandedDropReason }> = [];
  const generated = new Set<ts.Diagnostic>();

  // --- Policy 6: A's syntax errors ----------------------------------------
  const syntaxBroken = new Set<string>();
  const aSyntax: ts.Diagnostic[] = [];
  for (const sf of A.getSourceFiles()) {
    if (sf.isDeclarationFile || !inScope(sf.fileName)) continue;
    if (params.makeProgram && lookup(sf.fileName) === undefined) continue;
    const ds = A.getSyntacticDiagnostics(sf);
    if (ds.length > 0) {
      syntaxBroken.add(key(sf.fileName));
      aSyntax.push(...ds);
    }
  }

  // --- B's diagnostics -----------------------------------------------------
  let raw: ts.Diagnostic[] = [];
  if (!params.files) raw.push(...B.getOptionsDiagnostics(), ...B.getGlobalDiagnostics());
  for (const sf of B.getSourceFiles()) {
    // Every file, as getPreEmitDiagnostics (which skips declaration files
    // under skipLibCheck itself), or only the files asked for.
    if (!inScope(sf.fileName)) continue;
    const syntax = B.getSyntacticDiagnostics(sf);
    let ds = [...syntax, ...B.getSemanticDiagnostics(sf)];
    if (params.makeProgram && syntax.length > 0 && lookup(sf.fileName) === undefined) {
      // As written: policy 6, with the syntax that the project's TypeScript knows.
      syntaxBroken.add(key(sf.fileName));
      raw.push(...syntax);
      ds = ds.slice(syntax.length);
    }
    if (syntaxBroken.has(key(sf.fileName))) {
      for (const d of ds) dropped.push({ diagnostic: d, reason: "syntax-error-in-file" });
      continue;
    }
    raw.push(...ds);
  }

  if (params.filterRaw) {
    try {
      raw = [...params.filterRaw(raw, B)];
    } catch (e: unknown) {
      // Say what was skipped rather than fail the check (CLAUDE.md).
      console.error(
        `🧊 Warning: filtering the expanded program's diagnostics was skipped — ${
          e instanceof Error ? e.message : String(e)
        }`
      );
    }
  }

  // Accessors and methods of erased types still in the expanded code, which
  // B's declared types accept. Not filtered: no suppression rule is for them.
  const unbroken = (fileName: string) => inScope(fileName) && !syntaxBroken.has(key(fileName));
  const erasedReads = (fileName: string) => params.expanded.get(key(fileName))?.erasedReads?.();
  const answered = new Set<ts.Diagnostic>();
  const left = survivingMemberDiagnostics({
    A,
    B,
    inScope: unbroken,
    reported: raw,
    erasedReads,
    answered,
    errorsIfOptional,
  });
  const leftCalls = leftGlobalCalls({ A, B, inScope: unbroken, reported: raw });
  raw = [...raw.filter((d) => !answered.has(d)), ...left, ...leftCalls];

  if (!mapPositions) {
    // B's own diagnostics in the expanded text (strictOutput), nothing of A's.
    const out = collapseDuplicates(raw, dropped);
    return { program: B, diagnostics: out, generated, dropped, unaccounted: [] };
  }

  // --- Per-file state (local to this call; nothing outlives it) ------------
  const fileMaps = new Map<string, FileMap | null>();
  const fileMapOf = (k: string, targetText: string): FileMap | null => {
    let fm = fileMaps.get(k);
    if (fm === undefined) {
      const entry = params.expanded.get(k);
      const map = entry?.map();
      fm = entry && map ? buildFileMap(map, entry.text, targetText) : null;
      fileMaps.set(k, fm);
    }
    return fm;
  };
  const originsOf = new Map<string, readonly OriginSpan[]>();
  const originSpans = (k: string): readonly OriginSpan[] => {
    let o = originsOf.get(k);
    if (!o) {
      o = params.expanded.get(k)?.origins?.() ?? [];
      originsOf.set(k, o);
    }
    return o;
  };
  const writtenCache = new Map<string, { text: WrittenText | undefined; sf?: ts.SourceFile }>();
  const writtenOf = (k: string) => {
    let w = writtenCache.get(k);
    if (!w) {
      w = { text: params.written?.(k) };
      writtenCache.set(k, w);
    }
    return w;
  };
  /** The SourceFile of the text as written for a diagnostic on A's `aFile`. */
  const writtenFile = (aFile: ts.SourceFile): ts.SourceFile => {
    const w = writtenOf(key(aFile.fileName));
    if (!w.text) return aFile;
    return (w.sf ??= parseAsWritten(aFile, w.text.text));
  };
  /** A's offset `pos` in `aFile` → the offset as written. */
  const toWritten = (aFile: ts.SourceFile, pos: number): number => {
    const written = writtenOf(key(aFile.fileName)).text;
    return written ? offsetAsWritten(pos, written) : pos;
  };
  /** `d`, positioned in A's text of `aFile`, moved to the text as written. */
  const atWritten = (d: ts.Diagnostic, aFile: ts.SourceFile, start: number, length: number) => {
    const placed = { ...d, file: aFile, start, length };
    const written = writtenOf(key(aFile.fileName)).text;
    return written ? diagnosticAsWritten(placed, written, writtenFile(aFile)) : placed;
  };

  // The directives a macro's error used (policy 4), per file: in A's text and
  // as written. A preprocessor adds and removes none, so the nth is the nth.
  const usedByMacro = new Map<string, Record<"inA" | "written", ReadonlySet<number>>>();
  const directivesUsedByMacro = (aFile: ts.SourceFile) => {
    const k = key(aFile.fileName);
    let used = usedByMacro.get(k);
    if (!used) {
      const given = params.usedDirectives && new Set(params.usedDirectives(k));
      const known = given ?? usedDirectivesIn(aFile);
      const positions = (file: ts.SourceFile) => commentDirectives(file).map((d) => d.range.pos);
      const isUsed =
        known.size > 0
          ? positions(given ? writtenFile(aFile) : aFile).map((pos) => known.has(pos))
          : [];
      const usedIn = (file: ts.SourceFile): ReadonlySet<number> =>
        known.size > 0 ? new Set(positions(file).filter((_, i) => isUsed[i])) : known;
      used = { inA: usedIn(aFile), written: known.size > 0 ? usedIn(writtenFile(aFile)) : known };
      usedByMacro.set(k, used);
    }
    return used;
  };

  // The same for a text of B's that kept its directives: only a preprocessor
  // changed it, so again the nth is the nth.
  const isUsedByMacroIn = (bFile: ts.SourceFile, aFile: ts.SourceFile, start: number): boolean => {
    const { inA } = directivesUsedByMacro(aFile);
    const nth = commentDirectives(bFile).findIndex((dir) => dir.range.pos === start);
    return inA.has(commentDirectives(aFile)[nth]?.range.pos ?? -1);
  };

  // Macro errors per file (A positions), for policy 3.
  const macroErrors = new Map<string, Array<[number, number]>>();
  for (const d of params.macroDiagnostics ?? []) {
    if (!d.file || d.start === undefined || d.category !== ts.DiagnosticCategory.Error) continue;
    const k = key(d.file.fileName);
    const list = macroErrors.get(k) ?? [];
    list.push([d.start, d.start + Math.max(d.length ?? 0, 1)]);
    macroErrors.set(k, list);
  }
  const hasMacroError = (k: string, at: (start: number, end: number) => boolean): boolean =>
    macroErrors.get(k)?.some(([start, end]) => at(start, end)) ?? false;
  /** Is TypeScript's error `code` at `start` of `aFile` about a value that a macro has an error about? */
  const isAboutMacroError = (
    code: number,
    k: string,
    aFile: ts.SourceFile,
    start: number,
    end: number
  ): boolean => {
    if (!macroErrors.has(k) || !VALUE_ERROR_CODES.includes(code)) return false;
    // TypeScript marks only the word `return`.
    const node = nodesAt(aFile, start).find(
      (n) => n.getStart(aFile) === start && (n.end === end || ts.isReturnStatement(n))
    );
    const value = node && valueReportedAt(node);
    return !!value && hasMacroError(k, (s, e) => s === value.getStart(aFile) && e === value.end);
  };

  // --- Policy 8: discarded code -------------------------------------------
  // An identifier the user wrote: the text as written has the same name at
  // its mapped position (a preprocessor's own tag, `__labelvalue_0`, has none).
  const writtenIdentifier = (aFile: ts.SourceFile, id: ts.Identifier): boolean => {
    const w = writtenOf(key(aFile.fileName)).text;
    if (!w) return true;
    const at = toWritten(aFile, id.getStart(aFile));
    return w.text.slice(at, at + id.text.length) === id.text;
  };
  const discarded = isPartial
    ? new Map<string, DiscardedSpan[]>()
    : discardedSpans(A, params, key, fileMapOf, writtenIdentifier, keepFor(B));
  const discardedDiagnostics: Array<{ d: ts.Diagnostic; k: string; span: DiscardedSpan }> = [];
  /**
   * Policy 4 for discarded code: A applied its own directives there, so a
   * directive over a discarded line that A found used is used (A reports
   * TS2578 for the ones it didn't). A's directive positions, per file.
   */
  const usedInDiscarded: Array<{ aFile: ts.SourceFile; pos: number }> = [];
  for (const [k, spans] of discarded) {
    const sf = A.getSourceFiles().find((s) => key(s.fileName) === k);
    if (!sf || syntaxBroken.has(k)) continue;
    const inSpan = (d: ts.Diagnostic, plain: boolean) =>
      d.start !== undefined &&
      spans.some(([s, e, p]) => p === plain && s <= d.start! && d.start! < e);
    const all = A.getSemanticDiagnostics(sf).filter(
      (d) => d.code !== UNUSED_EXPECT_ERROR || !directivesUsedByMacro(sf).inA.has(d.start ?? -1)
    );
    const aUnused = new Set(all.filter((d) => d.code === UNUSED_EXPECT_ERROR).map((d) => d.start));
    for (const dir of commentDirectives(sf)) {
      if (aUnused.has(dir.range.pos)) continue;
      const covered = lineCoveredBy(sf.text, dir.range.end);
      if (covered === undefined) continue;
      const nl = sf.text.indexOf("\n", covered);
      const lineEnd = nl < 0 ? sf.text.length : nl;
      // The line it covers overlaps discarded code (an argument is part of a line).
      if (spans.some(([s, e]) => s < lineEnd && covered < e)) {
        usedInDiscarded.push({ aFile: sf, pos: dir.range.pos });
      }
    }
    let ds: readonly ts.Diagnostic[] = all.filter((d) => inSpan(d, false));
    if (params.filterDiscarded && ds.length > 0) ds = params.filterDiscarded(ds);
    // Plain code no macro touched needs no rule.
    ds = [...ds, ...all.filter((d) => inSpan(d, true) && !inSpan(d, false))];
    for (const d of ds) {
      const span = spans.find(([s, e]) => s <= d.start! && d.start! < e)!;
      discardedDiagnostics.push({ d, k, span });
    }
  }

  // --- Map each B diagnostic ----------------------------------------------
  const mapped: ts.Diagnostic[] = [];
  /** Unused-directive bookkeeping per written file (policy 4). */
  const directiveFiles = new Map<string, DirectiveState>();
  // Every expanded file's directives, so an unused one is reported even in a
  // file with no other diagnostic. Not for the source check, which reports
  // A's own TS2578.
  for (const sf of isPartial ? [] : B.getSourceFiles()) {
    const k = key(sf.fileName);
    const aFile = A.getSourceFile(sf.fileName);
    if (!aFile || !params.expanded.has(k) || !inScope(sf.fileName) || syntaxBroken.has(k)) {
      continue;
    }
    if (hasDirectives(sf)) continue;
    const st = directiveStateOf(directiveFiles, writtenFile(aFile));
    for (const dir of st?.directives ?? []) {
      if (directivesUsedByMacro(aFile).written.has(dir.range.pos)) dir.used = true;
    }
  }
  for (const { aFile, pos } of usedInDiscarded) {
    const wf = writtenFile(aFile);
    const st = directiveStateOf(directiveFiles, wf);
    const at = wf === aFile ? pos : toWritten(aFile, pos);
    const dir = st?.directives.find((x) => x.range.pos === at);
    if (dir) dir.used = true;
  }
  /** A directive over a diagnostic a policy dropped is used all the same. */
  const markDirective = (d: ts.Diagnostic) => {
    if (!d.file) return;
    const st = directiveStateOf(directiveFiles, d.file);
    if (st) suppressedByDirective(st, d);
  };
  const accounted = new Set<ts.Diagnostic>();

  // --- Policy 9: erasableSyntaxOnly ---------------------------------------
  const erasabilityFromSource = new Set<string>();
  for (const sf of B.getCompilerOptions().erasableSyntaxOnly ? B.getSourceFiles() : []) {
    const k = key(sf.fileName);
    const aFile = A.getSourceFile(sf.fileName);
    const entry = params.expanded.get(k);
    if (!entry || !aFile || !inScope(sf.fileName) || syntaxBroken.has(k)) continue;
    // A's own text, whose directives B applied: B's errors are the source's.
    if (hasDirectives(sf)) continue;
    erasabilityFromSource.add(k);
    // The source check reports A's.
    if (isPartial) continue;
    const found =
      params.unerasable?.(k)?.map((span) => notErasable(writtenFile(aFile), span)) ??
      unerasableSyntax(aFile, B.getCompilerOptions()).map((span) =>
        atWritten(notErasable(aFile, span), aFile, span.start, span.length)
      );
    for (const result of found) {
      const st = directiveStateOf(directiveFiles, result.file!);
      if (st && suppressedByDirective(st, result)) {
        dropped.push({ diagnostic: result, reason: "directive" });
      } else {
        mapped.push(result);
      }
    }
  }

  for (const d of raw) {
    accounted.add(d);
    const report = (result: ts.Diagnostic): void => {
      // Policy 4: directives as written, when the printed text has none.
      if (d.file && !hasDirectives(d.file) && result.file) {
        const st = directiveStateOf(directiveFiles, result.file);
        if (st && suppressedByDirective(st, result)) {
          dropped.push({ diagnostic: result, reason: "directive" });
          return;
        }
      }
      mapped.push(result);
    };
    if (d.code === NOT_ERASABLE && d.file && erasabilityFromSource.has(key(d.file.fileName))) {
      dropped.push({ diagnostic: d, reason: "read-from-the-source" });
      continue;
    }
    if (!d.file || d.start === undefined) {
      mapped.push(d);
      continue;
    }
    const k = key(d.file.fileName);
    const aFile = A.getSourceFile(d.file.fileName);
    const entry = params.expanded.get(k);
    if (!entry || !aFile) {
      // Not a file the macros changed: B's SourceFile is A's, so its
      // positions are A's.
      if (aFile && aFile.text.length === d.file.text.length) {
        const start = d.start;
        const length = d.length ?? 0;
        const placed = atWritten(d, aFile, start, length);
        if (d.code === UNUSED_EXPECT_ERROR && directivesUsedByMacro(aFile).inA.has(start)) {
          dropped.push({ diagnostic: placed, reason: "directive" });
          continue;
        }
        // Policy 5, in a file that is as it was because its macros failed: a tag uses the import.
        if (UNUSED_BINDING_CODES.has(d.code) && macroErrors.has(k)) {
          if (bindingsAsWritten(A, aFile, start, length).used === "all") {
            dropped.push({ diagnostic: placed, reason: "unused-binding-used-as-written" });
            continue;
          }
        }
        const kept = keep({ ...d, file: aFile, start }, false);
        if (kept) mapped.push(atWritten(kept, aFile, start, length));
      } else {
        mapped.push(d);
      }
      continue;
    }

    // Policy 4 (B's own TS2578 is replaced by the one computed as written,
    // once the printed text carries no directives).
    if (
      d.code === UNUSED_EXPECT_ERROR &&
      (!hasDirectives(d.file) || isUsedByMacroIn(d.file, aFile, d.start))
    ) {
      dropped.push({ diagnostic: d, reason: "directive" });
      continue;
    }

    const targetIsWritten = entry.mapsTo === "written";
    const targetText = targetIsWritten ? (writtenOf(k).text?.text ?? aFile.text) : aFile.text;
    const fm = fileMapOf(k, targetText);
    const placed = targetIsWritten
      ? placeInSource(d, fm, [], targetText)
      : placeInSource(d, fm, originSpans(k), targetText, aFile);

    // Policy 10. A generated name can be placed at a token of the source, which is another name.
    if (
      UNTYPED_NAME.has(d.code) &&
      /\.[cm]?jsx?$/.test(aFile.fileName) &&
      (placed.generated || nameAt(d.file.text, d.start) !== nameAt(targetText, placed.start))
    ) {
      dropped.push({ diagnostic: d, reason: "no-types-in-javascript" });
      continue;
    }

    // Policy 5: a binding that the source doesn't have, `destructurePoint` or an added import.
    if (
      UNUSED_BINDING_CODES.has(d.code) &&
      isBoundByMacro(d.file, d.start, aFile, nameAt(targetText, placed.start))
    ) {
      dropped.push({ diagnostic: d, reason: "unused-binding-of-a-macro" });
      continue;
    }

    let aDiag: ts.Diagnostic;
    let result: ts.Diagnostic;
    if (targetIsWritten) {
      const wf = writtenFile(aFile);
      result = { ...d, file: wf, start: placed.start, length: placed.length };
      aDiag = result;
    } else {
      aDiag = { ...d, file: aFile, start: placed.start, length: placed.length };
      // Policy 3: cascades. In code that a macro made, an error anywhere in the same invocation.
      // In code as written, one about the very same value: `[1, 2].map(labelOf)`.
      const o = placed.generated ? placed.origin : undefined;
      const end = placed.start + placed.length;
      const isCascade = o
        ? hasMacroError(k, (s, e) => s < o.end && o.start < e)
        : isAboutMacroError(d.code, k, aFile, placed.start, end);
      if (isCascade) {
        dropped.push({ diagnostic: aDiag, reason: "cascade" });
        markDirective(atWritten(d, aFile, placed.start, placed.length));
        continue;
      }
      if (o) {
        // Policy 8's twin: A already reports this error in the discarded code
        // of the same invocation.
        if (
          discardedDiagnostics.some(
            (x) => x.k === k && x.d.code === d.code && o.start <= x.span[0] && x.span[1] <= o.end
          )
        ) {
          dropped.push({ diagnostic: aDiag, reason: "reported-in-discarded-code" });
          markDirective(atWritten(d, aFile, placed.start, placed.length));
          continue;
        }
      }
      // Policy 5: unused bindings the source as written uses. TypeScript
      // reports an import whose every binding is unused on the whole
      // declaration; the macro-import cleanup may have rebuilt it with fewer
      // names, so its names are looked up in the import as written.
      if (UNUSED_BINDING_CODES.has(d.code)) {
        const bImport = importDeclarationStartingAt(d.file, d.start);
        const aImport = bImport && nodesAt(aFile, placed.start).find(ts.isImportDeclaration);
        const { used, unused } = aImport
          ? bindingsAsWritten(
              A,
              aFile,
              aImport.getStart(aFile),
              aImport.end - aImport.getStart(aFile),
              new Set(importBindingNames(bImport).map((n) => n.text))
            )
          : bindingsAsWritten(A, aFile, placed.start, placed.length);
        if (used === "all") {
          dropped.push({ diagnostic: aDiag, reason: "unused-binding-used-as-written" });
          markDirective(atWritten(d, aFile, placed.start, placed.length));
          continue;
        }
        // One error for several names ("All variables are unused"), of which the source uses some.
        if (used === "some") {
          for (const one of unused.map(unusedBinding)) {
            const kept = keep(one, false);
            if (kept) report(atWritten(kept, aFile, one.start, one.length));
          }
          continue;
        }
      }
      const kept = keep(aDiag, placed.generated);
      if (!kept) continue;
      result = atWritten(kept, aFile, placed.start, placed.length);
    }
    if (placed.generated) {
      generated.add(result);
      if (placed.snippet) {
        result.relatedInformation = [
          ...(result.relatedInformation ?? []),
          {
            category: ts.DiagnosticCategory.Message,
            code: 0,
            file: undefined,
            start: undefined,
            length: undefined,
            messageText: `In the expansion${placed.origin ? ` of '${placed.origin.macro}'` : ""}: ${placed.snippet}`,
          },
        ];
      }
    }
    report(result);
  }

  // A's syntax errors and macro errors, at the positions as written.
  const placedAsWritten = (d: ts.Diagnostic): ts.Diagnostic => {
    const aFile = d.file && A.getSourceFile(d.file.fileName);
    if (!aFile || d.start === undefined || aFile.text !== d.file!.text) return d;
    return atWritten(d, aFile, d.start, d.length ?? 0);
  };
  const macros = (params.macroDiagnostics ?? []).map(placedAsWritten);
  const fromA = [
    ...aSyntax.map(placedAsWritten),
    ...(isPartial ? [] : macros),
    ...discardedDiagnostics.map(({ d }) => atWritten(d, d.file!, d.start!, d.length ?? 0)),
  ];

  const isReported = (d: ts.Diagnostic): boolean =>
    d.code === TS9228.code &&
    d.file !== undefined &&
    (params.reportedMembers?.(key(d.file.fileName))?.includes(d.start!) ||
      macros.some((m) => {
        return (
          m.code === d.code &&
          m.start === d.start &&
          m.file &&
          key(m.file.fileName) === key(d.file!.fileName)
        );
      }));
  const kept = mapped.filter((d) => {
    if (!isReported(d)) return true;
    dropped.push({ diagnostic: d, reason: "duplicate" });
    return false;
  });

  // Policy 4: unused @ts-expect-error, computed on the text as written.
  const unusedDirectives: ts.Diagnostic[] = [];
  for (const st of isPartial ? [] : directiveFiles.values()) {
    unusedDirectives.push(...unusedDirectivesOf(st));
  }

  const diagnostics = collapseDuplicates([...fromA, ...kept, ...unusedDirectives], dropped);
  const unaccounted = raw.filter((d) => !accounted.has(d));
  return { program: B, diagnostics, generated, dropped, unaccounted };

  // --- helpers that read the per-call state ---------------------------------
  function hasDirectives(bFile: ts.SourceFile): boolean {
    return commentDirectives(bFile).length > 0;
  }
}

/** Policy 7: one diagnostic per (file, span, code, message). */
function collapseDuplicates(
  ds: readonly ts.Diagnostic[],
  dropped: Array<{ diagnostic: ts.Diagnostic; reason: ExpandedDropReason }>
): ts.Diagnostic[] {
  const seen = new Set<string>();
  const out: ts.Diagnostic[] = [];
  for (const d of ds) {
    const k = d.file
      ? `${d.file.fileName}\0${d.start}\0${d.length}\0${d.code}\0${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`
      : `\0${d.code}\0${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
    if (seen.has(k)) {
      dropped.push({ diagnostic: d, reason: "duplicate" });
      continue;
    }
    seen.add(k);
    out.push(d);
  }
  return out;
}

/**
 * Policy 2 for one expanded file whose map goes to the text as written: where
 * in that text a diagnostic on the expanded one belongs. For the editor, whose
 * language service checks the expanded text itself, so that it and
 * `checkExpandedProgram` put an error in the same place. `expandedText` is
 * parsed here: the editor's own file may be another TypeScript's.
 */
export function placementInSource(
  fileName: string,
  expandedText: string,
  map: RawSourceMap | null,
  written: string
): (start: number, length: number) => ts.TextSpan {
  const parsed = (text: string) =>
    ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false);
  const file = parsed(expandedText);
  const source = parsed(written);
  const fm = map && buildFileMap(map, expandedText, written);
  return (start, length) => {
    const placed = placeInSource({ file, start, length }, fm, [], written, source);
    return { start: placed.start, length: placed.length };
  };
}

interface Placed {
  start: number;
  length: number;
  /** No source token of its own invocation in the span: only in generated code. */
  generated: boolean;
  origin?: OriginSpan;
  snippet?: string;
}

/**
 * Policy 2: where in the map's target text (A's, or the text as written) a
 * B diagnostic `d` in an expanded file belongs.
 */
function placeInSource(
  d: Pick<ts.Diagnostic, "file" | "start" | "length">,
  fm: FileMap | null,
  origins: readonly OriginSpan[],
  targetText: string,
  /** The map's target as a SourceFile, when the caller has one. */
  targetFile?: ts.SourceFile
): Placed {
  const bFile = d.file!;
  const start = d.start!;
  const length = Math.max(d.length ?? 0, 1);
  // The innermost tagged output around the diagnostic.
  let origin: OriginSpan | undefined;
  for (const o of origins) {
    if (o.genStart <= start && start < o.genEnd) {
      if (!origin || o.genEnd - o.genStart < origin.genEnd - origin.genStart) origin = o;
    }
  }
  const inInvocation = (src: number) => !origin || (origin.start <= src && src < origin.end);
  const snippet = () => {
    const text = bFile.text.slice(start, start + Math.min(length, 120)).replace(/\s+/g, " ");
    return text.length > 0 ? `\`${text}\`` : undefined;
  };

  if (!fm) {
    // No map: the invocation if tagged, else where the diagnostic is (the
    // file's text may differ; better than dropping it).
    if (origin) {
      return {
        start: origin.start,
        length: tokenLength(targetText, origin.start),
        generated: true,
        origin,
        snippet: snippet(),
      };
    }
    return {
      start: Math.min(start, targetText.length),
      length,
      generated: true,
      snippet: snippet(),
    };
  }

  // A mapping is a token only where the expanded text has one: the map's
  // line-start entries (column 0 of a line, usually indentation) are not.
  const isToken = (i: number): boolean => {
    const ch = bFile.text.charAt(fm.generated[i]);
    return ch !== "" && !/\s/.test(ch);
  };
  /** The length at `src` of what the diagnostic is about, however either text is laid out. */
  const lengthFrom = (src: number): number => {
    const spanText = bFile.text.slice(start, start + (d.length ?? 0));
    if (targetText.slice(src, src + spanText.length) === spanText) return d.length ?? 0;
    const node = nodesAt(bFile, start).find(
      (n) => n.end === start + length && n.getStart(bFile) === start
    );
    const same =
      targetFile &&
      nodesAt(targetFile, src).find((n) => n.kind === node?.kind && n.getStart(targetFile) === src);
    return same ? same.end - src : tokenLength(targetText, src);
  };
  const lengthAt = (i: number, src: number): number =>
    fm.generated[i] === start ? lengthFrom(src) : tokenLength(targetText, src);

  // Its own start is a source token (the usual case: the expansion reuses
  // the user's node).
  const at = lowerBound(fm.generated, start);
  if (at < fm.generated.length && fm.generated[at] === start && isToken(at)) {
    const src = fm.original[at];
    if (inInvocation(src))
      return { start: src, length: lengthAt(at, src), generated: false, origin };
  }

  /**
   * A position with no token of its own in the map (a keyword, `return` or
   * a `string` return type; a `{`): the line's last mapped token before it,
   * the same distance on, when the source has the same text there (up to
   * the end of the line, at most `len`).
   */
  const sameTextOnLine = (pos: number, len: number): number | undefined => {
    const lineStart = pos - bFile.getLineAndCharacterOfPosition(pos).character;
    const j = lowerBound(fm.generated, pos + 1) - 1;
    if (j < 0 || fm.generated[j] < lineStart || !isToken(j)) return undefined;
    const src = fm.original[j] + (pos - fm.generated[j]);
    const firstLine = bFile.text.slice(pos, pos + Math.max(len, 1)).split("\n")[0];
    if (firstLine.length === 0 || !inInvocation(src)) return undefined;
    return targetText.slice(src, src + firstLine.length) === firstLine ? src : undefined;
  };
  {
    const src = sameTextOnLine(start, length);
    if (src !== undefined) {
      return { start: src, length: lengthFrom(src), generated: false, origin };
    }
  }

  // All that an invocation became (`(x) => f(g(x))`): the invocation. Its span is from the first
  // name or literal to the last. Of nested ones, the outermost.
  const isParentheses = (from: number, to: number): boolean =>
    /^[\s()]*$/.test(bFile.text.slice(from, to));
  const whole = origins
    .filter((o) => start <= o.genStart && o.genEnd <= start + length)
    .filter((o) => isParentheses(start, o.genStart) && isParentheses(o.genEnd, start + length))
    .sort((a, b) => a.start - b.start || b.end - a.end)[0];
  if (whole) {
    const { start: src, end } = whole;
    const ends = lowerBound(fm.generated, whole.genEnd);
    const hasSource = fm.original
      .slice(at, ends)
      .some((from, i) => isToken(at + i) && src <= from && from < end);
    return {
      start: src,
      length: end - src,
      generated: !hasSource,
      origin: whole,
      snippet: hasSource ? undefined : snippet(),
    };
  }

  // The node that starts there is one the expansion kept (re-wrapped, so
  // its first character moved: `= {` printed as `= ({`): the source node of
  // the same kind around its first token.
  if (targetFile) {
    // Of those that start there, the innermost with a token: in `public x = 1`, not `public`.
    const starting = nodesAt(bFile, start)
      .reverse()
      .filter((n) => n.getStart(bFile) === start && !isStatementList(n));
    for (const bNode of starting) {
      let i = at;
      while (fm.generated[i] < bNode.end && !(isToken(i) && inInvocation(fm.original[i]))) i++;
      if (!(fm.generated[i] < bNode.end)) continue;
      const same = nodesAt(targetFile, fm.original[i])
        .reverse()
        .find((n) => n.kind === bNode.kind);
      const src = same?.getStart(targetFile);
      if (same && src !== undefined && inInvocation(src) && src <= fm.original[i]) {
        return {
          start: src,
          length: Math.min(d.length ?? 0, same.end - src) || tokenLength(targetText, src),
          generated: false,
          origin,
        };
      }
      break;
    }
  }

  // One without a name or literal, `() => {}` or `return;`: by its place in the code around it.
  if (targetFile && !fm.generated.some((pos, i) => i >= at && pos < start + length && isToken(i))) {
    const same = counterpartOf(bFile, start, length, targetFile, (pos) => {
      const i = lowerBound(fm.generated, pos);
      return fm.generated[i] === pos && inInvocation(fm.original[i]) ? fm.original[i] : undefined;
    });
    const src = same?.getStart(targetFile);
    if (same && src !== undefined && inInvocation(src)) {
      return { start: src, length: same.end - src, generated: false, origin };
    }
  }

  // A source token from the invocation inside the span: the user's own code.
  for (let i = at; i < fm.generated.length; i++) {
    if (fm.generated[i] >= start + length) break;
    if (!isToken(i)) continue;
    const src = fm.original[i];
    if (!inInvocation(src)) continue;
    return { start: src, length: lengthAt(i, src), generated: false, origin };
  }

  // A rebuilt statement's `return` keyword: the user's returned value.
  const ret = returnKeywordSite(fm, bFile, start, targetText, inInvocation);
  if (ret !== undefined) {
    return { start: ret, length: "return".length, generated: false, origin };
  }

  // Only generated code: the nearest enclosing node with a source token from
  // the invocation (its first one), else the invocation. A case clause
  // counts by its label only (its statements are what the walk came from).
  const nodes = nodesAt(bFile, start);
  for (let k = nodes.length - 1; k >= 1; k--) {
    const n = nodes[k];
    const label = ts.isCaseClause(n) ? n.expression : undefined;
    if (isStatementList(n) && !label) continue;
    const ns = n.getStart(bFile);
    // The node's own start, where the source has it (the old placement:
    // an `@impl` instance's `satisfies` error at its initializer's `{`).
    const own = label ? undefined : sameTextOnLine(ns, n.end - ns);
    if (own !== undefined) {
      return {
        start: own,
        length: tokenLength(targetText, own),
        generated: true,
        origin,
        snippet: snippet(),
      };
    }
    const end = label ? label.end : n.end;
    for (let i = lowerBound(fm.generated, ns); i < fm.generated.length; i++) {
      if (fm.generated[i] >= end) break;
      if (!isToken(i) || !inInvocation(fm.original[i])) continue;
      const src = fm.original[i];
      const named = targetFile && sameNameNear(bFile, start, targetFile, src, inInvocation);
      if (named !== undefined) {
        return { start: named.start, length: named.length, generated: false, origin };
      }
      return {
        start: src,
        length: tokenLength(targetText, src),
        generated: true,
        origin,
        snippet: snippet(),
      };
    }
    // Leave the invocation's output: the site must be inside it.
    if (origin && ns <= origin.genStart && n.end >= origin.genEnd) break;
  }
  if (origin) {
    return {
      start: origin.start,
      length: tokenLength(targetText, origin.start),
      generated: true,
      origin,
      snippet: snippet(),
    };
  }
  // Untagged and nothing around it came from the source: the last source
  // token before it, on any line (never offset 0 when there is one).
  let i = lowerBound(fm.generated, start + 1) - 1;
  while (i >= 0 && !isToken(i)) i--;
  const src = i >= 0 ? fm.original[i] : 0;
  return { start: src, length: tokenLength(targetText, src), generated: true, snippet: snippet() };
}

/**
 * For a diagnostic on an identifier the expansion made itself (a binding a
 * pattern declares, printed as `const h = _s.h`): the identifier with the
 * same text in the smallest source node around `site` (the user's token
 * the walk found nearby) that has one, inside the invocation. Placement
 * only, by the identifier's text: nothing is decided about a type.
 */
function sameNameNear(
  bFile: ts.SourceFile,
  pos: number,
  targetFile: ts.SourceFile,
  site: number,
  inInvocation: (src: number) => boolean
): { start: number; length: number } | undefined {
  const id = deepestNodeAt(bFile, pos);
  if (!ts.isIdentifier(id) || id.getStart(bFile) !== pos) return undefined;
  const path = nodesAt(targetFile, site);
  for (let k = path.length - 1; k >= 0; k--) {
    const n = path[k];
    const ns = n.getStart(targetFile);
    if (!inInvocation(ns) || !inInvocation(Math.max(ns, n.end - 1))) return undefined;
    let found: ts.Identifier | undefined;
    const visit = (c: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(c) && c.text === id.text) found = c;
      else ts.forEachChild(c, visit);
    };
    visit(n);
    if (found) return { start: found.getStart(targetFile), length: found.text.length };
  }
  return undefined;
}

/**
 * For a diagnostic on the `return` keyword of a statement the expansion
 * rebuilt (`return match(u)...` became `return (() => { ... })()`): the
 * source's `return` that the statement's first mapped token lies in.
 */
function returnKeywordSite(
  fm: FileMap,
  bFile: ts.SourceFile,
  pos: number,
  targetText: string,
  inInvocation: (src: number) => boolean
): number | undefined {
  const stmt = deepestNodeAt(bFile, pos);
  if (!ts.isReturnStatement(stmt) || stmt.getStart(bFile) !== pos) return undefined;
  const i = lowerBound(fm.generated, pos);
  if (i >= fm.generated.length || fm.generated[i] >= stmt.end) return undefined;
  const at = fm.original[i];
  if (!inInvocation(at)) return undefined;
  const target = ts.createSourceFile("target.ts", targetText, ts.ScriptTarget.Latest, false);
  const path = nodesAt(target, at);
  for (let k = path.length - 1; k >= 0; k--) {
    const n = path[k];
    if (ts.isReturnStatement(n)) return n.getStart(target);
    if (ts.isFunctionLike(n)) break;
  }
  return undefined;
}

/** The import declaration that starts at `pos` in `sf`, if any. */
function importDeclarationStartingAt(
  sf: ts.SourceFile,
  pos: number
): ts.ImportDeclaration | undefined {
  const st = sf.statements.find((s) => s.getStart(sf) === pos);
  return st && ts.isImportDeclaration(st) ? st : undefined;
}

/**
 * Is what B says is unused at `pos` of its text a macro's? The source as written binds no such name
 * then, and doesn't have it in that place either (`written`: a pattern of `match` makes bindings).
 */
function isBoundByMacro(
  bFile: ts.SourceFile,
  pos: number,
  aFile: ts.SourceFile,
  written: string | undefined
): boolean {
  const added = importDeclarationStartingAt(bFile, pos);
  const names = added ? importBindingNames(added) : nodesAt(bFile, pos).slice(-1);
  const isOwn = ({ text }: ts.Identifier) => text === written || namesBoundIn(aFile).has(text);
  return names.length > 0 && names.every((n) => ts.isIdentifier(n) && !isOwn(n));
}

/** The names an import declaration binds. */
function importBindingNames(decl: ts.ImportDeclaration): ts.Identifier[] {
  const clause = decl.importClause;
  const names: ts.Identifier[] = [];
  if (clause?.name) names.push(clause.name);
  const nb = clause?.namedBindings;
  if (nb && ts.isNamespaceImport(nb)) names.push(nb.name);
  if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) names.push(el.name);
  return names;
}

/**
 * Policy 5: does the source as written use the bindings that an unused-binding error at its
 * `start..start+length` is about (only those named in `only`, when given), and which doesn't it?
 */
function bindingsAsWritten(
  A: ts.Program,
  aFile: ts.SourceFile,
  start: number,
  length: number,
  only?: ReadonlySet<string>
): { used: "all" | "some" | "none"; unused: ts.Identifier[] } {
  const checker = A.getTypeChecker();
  const end = start + Math.max(length, 1);
  const names: ts.Identifier[] = [];
  const collect = (n: ts.Node): void => {
    if (n.end <= start || n.pos >= end) return;
    if (
      ts.isIdentifier(n) &&
      n.getStart(aFile) >= start &&
      n.end <= end &&
      isBindingName(n) &&
      (!only || only.has(n.text))
    ) {
      names.push(n);
    }
    // Of a whole variable, its name: not what the functions in its value bind.
    const isVariable = ts.isVariableDeclaration(n) || ts.isBindingElement(n) || ts.isParameter(n);
    if (isVariable && n.getStart(aFile) >= start) collect(n.name);
    else n.forEachChild(collect);
  };
  collect(aFile);
  // By a JSDoc macro tag (F23: TypeScript doesn't count a comment as a use), or by a reference that
  // resolves to its symbol, of those TypeScript counts.
  const pending = new Map<ts.Symbol, ts.Identifier>();
  const unused: ts.Identifier[] = [];
  for (const n of names) {
    if (isSyntheticNode(n)) return { used: "none", unused: names };
    if (isImportUsedByJSDocTag(n, checker)) continue;
    const s = checker.getSymbolAtLocation(n);
    if (s) pending.set(s, n);
    else unused.push(n);
  }
  const texts = new Set([...pending.values()].map((n) => n.text));
  const search = (n: ts.Node): void => {
    if (pending.size === 0) return;
    if (ts.isIdentifier(n) && texts.has(n.text) && !names.includes(n) && !onlyWrites(n)) {
      const s = symbolReadBy(checker, n);
      const name = s && pending.get(s);
      if (name && !isInItsDeclaration(n, name)) pending.delete(s);
    }
    n.forEachChild(search);
  };
  search(aFile);
  unused.push(...pending.values());
  if (unused.length === names.length) return { used: "none", unused };
  return { used: unused.length === 0 ? "all" : "some", unused };
}

/** TypeScript's error for one name that is unused beside others that aren't. */
function unusedBinding(name: ts.Identifier): ts.DiagnosticWithLocation {
  const { parent } = name;
  const isType = ts.isImportSpecifier(parent) && parent.parent.parent.isTypeOnly;
  const file = name.getSourceFile();
  const start = name.getStart(file);
  return {
    category: ts.DiagnosticCategory.Error,
    code: isType ? 6196 : 6133,
    file,
    start,
    length: name.end - start,
    messageText: isType
      ? `'${name.text}' is declared but never used.`
      : `'${name.text}' is declared but its value is never read.`,
  };
}

/** Does the reference `id` only write the variable (`x = 1`)? To TypeScript, `x++` reads it too. */
function onlyWrites(id: ts.Identifier): boolean {
  const by = writeOf(id);
  if (!by) return false;
  return ts.isBinaryExpression(by)
    ? by.operatorToken.kind === ts.SyntaxKind.EqualsToken
    : ts.isForInStatement(by) || ts.isForOfStatement(by);
}

/** Is the reference `id` in the function, class or type that `name` is the name of? */
function isInItsDeclaration(id: ts.Identifier, name: ts.Identifier): boolean {
  const { parent } = name;
  return (
    (ts.isFunctionDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isModuleDeclaration(parent)) &&
    parent.pos <= id.pos &&
    id.end <= parent.end
  );
}

/** The names that the code of `file` binds, read once. */
function namesBoundIn(file: ts.SourceFile): ReadonlySet<string> {
  let names = boundNames.get(file);
  if (!names) {
    const found = new Set<string>();
    forEachDescendant(file, (n) => {
      if (ts.isIdentifier(n) && isBindingName(n)) found.add(n.text);
    });
    boundNames.set(file, (names = found));
  }
  return names;
}
const boundNames = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

function isBindingName(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return false;
  return (
    ((ts.isVariableDeclaration(p) ||
      ts.isParameter(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isClassDeclaration(p) ||
      ts.isInterfaceDeclaration(p) ||
      ts.isTypeAliasDeclaration(p) ||
      ts.isEnumDeclaration(p) ||
      ts.isModuleDeclaration(p) ||
      ts.isBindingElement(p) ||
      ts.isTypeParameterDeclaration(p) ||
      ts.isImportClause(p) ||
      ts.isNamespaceImport(p) ||
      ts.isImportEqualsDeclaration(p)) &&
      (p as { name?: ts.Node }).name === id) ||
    (ts.isImportSpecifier(p) && p.name === id)
  );
}

interface DirectiveState {
  file: ts.SourceFile;
  lines: number[];
  directives: Array<{ range: ts.TextRange; type: number; line: number; used: boolean }>;
}

/** The directives of the text as written `file` (once per file), or undefined when it has none. */
function directiveStateOf(
  cache: Map<string, DirectiveState>,
  file: ts.SourceFile
): DirectiveState | undefined {
  let st = cache.get(file.fileName);
  if (st) return st.file === file ? st : undefined;
  // The written SourceFile may have been made without parse-time directive
  // collection (setParentNodes false is fine; directives are always read).
  const dirs = commentDirectives(file);
  if (dirs.length === 0) return undefined;
  const lines = lineStarts(file.text);
  const lineOf = (pos: number) => lowerBound(lines, pos + 1) - 1;
  st = {
    file,
    lines,
    directives: dirs.map((d) => ({
      range: d.range,
      type: d.type,
      line: lineOf(d.range.end),
      used: false,
    })),
  };
  cache.set(file.fileName, st);
  return st;
}

/**
 * As TypeScript applies a directive: to a diagnostic starting on the line
 * after it, past blank and `//`-comment lines.
 */
function suppressedByDirective(st: DirectiveState, d: ts.Diagnostic): boolean {
  if (d.start === undefined || d.category !== ts.DiagnosticCategory.Error) return false;
  const text = st.file.text;
  const line = lowerBound(st.lines, d.start + 1) - 1;
  for (let l = line - 1; l >= 0; l--) {
    const dir = st.directives.find((x) => x.line === l);
    if (dir) {
      dir.used = true;
      return true;
    }
    const lineText = text.slice(st.lines[l], st.lines[l + 1] ?? text.length).trim();
    if (lineText !== "" && !lineText.startsWith("//")) return false;
  }
  return false;
}

/** The `@ts-expect-error`s over nothing that TypeScript rejects. */
function unusedDirectivesOf({ file, directives }: DirectiveState): ts.Diagnostic[] {
  if (isUnchecked(file)) return [];
  return directives
    .filter(({ type, used }) => type === EXPECT_ERROR && !used)
    .map(({ range }) => ({
      category: ts.DiagnosticCategory.Error,
      code: UNUSED_EXPECT_ERROR,
      file,
      start: range.pos,
      length: range.end - range.pos,
      messageText: "Unused '@ts-expect-error' directive.",
    }));
}

/** The directives of `file`, for errors at places in it that are of a program with another text. */
export class Directives {
  private readonly state: DirectiveState | undefined;

  constructor(file: ts.SourceFile) {
    this.state = directiveStateOf(new Map(), file);
  }

  /** Is there one over `d`? It is used, then. */
  accept(d: ts.Diagnostic): boolean {
    return !!this.state && suppressedByDirective(this.state, d);
  }

  unused(): ts.Diagnostic[] {
    return this.state ? unusedDirectivesOf(this.state) : [];
  }
}

/**
 * A span of discarded code: `[start, end, plain]`. `plain`: code no macro
 * touched (a decorator the printer drops), whose diagnostics skip
 * `filterDiscarded`.
 */
type DiscardedSpan = [number, number, boolean];

/** The module of `st` if there is none, or else the names that it doesn't export. */
function unresolvedIn(A: ts.Program, sf: ts.SourceFile, st: ts.ImportDeclaration): ts.Node[] {
  const { moduleSpecifier, importClause } = st;
  if (!ts.isStringLiteral(moduleSpecifier)) return [];
  const checker = A.getTypeChecker();
  if (fileNameImported(A, sf, moduleSpecifier) === undefined) {
    // `declare module "name"` needs no file.
    return checker.getSymbolAtLocation(moduleSpecifier) ? [] : [moduleSpecifier];
  }
  const names = importClause?.namedBindings;
  if (!names || !ts.isNamedImports(names)) return [];
  return names.elements.filter(({ name }) => {
    const alias = checker.getSymbolAtLocation(name);
    return alias && !checker.getAliasedSymbol(alias).declarations?.length;
  });
}

/**
 * Policy 8: per expanded file (keys), the spans of A's text a macro dropped
 * from its output: an argument or type argument of a tagged call, the body
 * of a tagged labeled statement, or a whole statement (not an import),
 * none of whose tokens the expansion's map covers and which holds an
 * identifier; and, plain, a decorator outside every invocation that the
 * printer dropped, and what leads nowhere in an import that went.
 */
function discardedSpans(
  A: ts.Program,
  params: CheckExpandedProgramParams,
  key: (f: string) => string,
  fileMapOf: (k: string, targetText: string) => FileMap | null,
  writtenIdentifier: (aFile: ts.SourceFile, id: ts.Identifier) => boolean,
  keep: Keep
): Map<string, DiscardedSpan[]> {
  const out = new Map<string, DiscardedSpan[]>();
  for (const sf of A.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    const k = key(sf.fileName);
    const entry = params.expanded.get(k);
    if (!entry || entry.mapsTo === "written") continue;
    if (params.files && !params.files.has(k)) continue;
    const found = keep("discarded code", sf.fileName, () => spansIn(sf, k, entry));
    if (found.length > 0) out.set(k, found);
  }
  return out;

  function spansIn(sf: ts.SourceFile, k: string, entry: ExpandedCheckFile): DiscardedSpan[] {
    const fm = fileMapOf(k, sf.text);
    if (!fm) return [];
    const origins = entry.origins?.() ?? [];
    const spanOf = (o: { start: number; end: number }): string => `${o.start}:${o.end}`;
    const invocationStarts = new Set(origins.map(spanOf));
    const labeledStarts = new Set(origins.map((o) => o.start));
    const covered = (s: number, e: number) => {
      const i = lowerBound(fm.covered, s);
      return i < fm.covered.length && fm.covered[i] < e;
    };
    // Holds an identifier the user wrote (not one a preprocessor inserted).
    const hasIdentifier = (n: ts.Node): boolean =>
      (ts.isIdentifier(n) && writtenIdentifier(sf, n)) ||
      (n.forEachChild((c) => (hasIdentifier(c) ? true : undefined)) ?? false);
    // Holds an operator a typeclass replaced (`return a * b;`), outside any
    // macro that may have dropped it: the call it became is printed, though
    // none of its tokens has a place in the map.
    const holdsOperator = (n: ts.Node): boolean => {
      const span = spanOf({ start: n.getStart(sf), end: n.end });
      if (invocationStarts.has(span)) {
        return ts.isBinaryExpression(n) || ts.isPrefixUnaryExpression(n);
      }
      return n.forEachChild((c) => (holdsOperator(c) ? true : undefined)) ?? false;
    };
    const spans: DiscardedSpan[] = [];
    const consider = (n: ts.Node, plain = false) => {
      const s = n.getStart(sf);
      if (!covered(s, n.end) && hasIdentifier(n)) spans.push([s, n.end, plain]);
    };
    // A decorator the printer dropped (the printer writes no decorator on
    // an interface or type alias): A's diagnostics on it are the only ones
    // it gets. One inside a macro's invocation is the macro's to consume.
    const inInvocation = (s: number, e: number) => origins.some((o) => o.start <= s && e <= o.end);
    const considerDecorators = (n: ts.Node) => {
      const modifiers = (n as { modifiers?: ts.NodeArray<ts.ModifierLike> }).modifiers;
      for (const m of modifiers ?? []) {
        if (ts.isDecorator(m) && !inInvocation(m.getStart(sf), m.end)) consider(m, true);
      }
    };
    const visit = (n: ts.Node): void => {
      considerDecorators(n);
      if (isStatementList(n)) {
        const statements = (n as { statements?: ts.NodeArray<ts.Statement> }).statements ?? [];
        for (const st of statements) {
          if (ts.isImportDeclaration(st)) {
            if (covered(st.getStart(sf), st.end)) continue;
            for (const n of unresolvedIn(A, sf, st)) spans.push([n.getStart(sf), n.end, true]);
            continue;
          }
          if (ts.isImportEqualsDeclaration(st)) continue;
          if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) {
            considerDecorators(st);
            continue;
          }
          const s = st.getStart(sf);
          if (!covered(s, st.end) && hasIdentifier(st) && !holdsOperator(st)) {
            spans.push([s, st.end, false]);
            continue;
          }
          visit(st);
        }
        return;
      }
      if (ts.isCallExpression(n) && invocationStarts.has(`${n.getStart(sf)}:${n.end}`)) {
        for (const a of n.arguments) consider(a);
        for (const t of n.typeArguments ?? []) consider(t);
      } else if (ts.isLabeledStatement(n) && labeledStarts.has(n.getStart(sf))) {
        consider(n.statement);
      }
      n.forEachChild(visit);
    };
    visit(sf);
    return spans;
  }
}
