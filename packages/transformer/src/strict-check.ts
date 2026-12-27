/**
 * Type-check the EXPANDED program: `typesugar build` / `check` for the files
 * whose errors the source-level check can't see, `--strict` for every file.
 *
 * The expansion checked is the one the build itself produced (the emit's
 * `captureExpandedSource`, or `expandProgramSources` under `check`), the
 * same text the declarations are emitted from. It used to be a separate
 * expansion of detached re-parsed copies, made before anything else: the
 * macros then asked the checker about nodes of a tree it never bound, which
 * expanded some calls wrongly or not at all (fp's `case Some(v)`), and left
 * errors such as "Cannot find name 's'" for a parameter in the checker's
 * diagnostics for that file name, which the unexpanded program's diagnostics
 * then included. Its diagnostics were also suppression-filtered against the
 * unexpanded program, whose text their positions don't refer to.
 *
 * The expanded text is printed and re-parsed as whole files (as the
 * declaration emit does): this is a second Program over generated source,
 * not macro codegen. Every file whose text is unchanged (lib and
 * node_modules declarations, sources the macros left alone) is the first
 * program's own SourceFile, so only the files the macros changed are parsed
 * and bound again.
 */

import * as ts from "typescript";
import * as path from "path";
import {
  filterDiagnostics,
  getDiagnosticSuppressionRules,
  getMemberRewrites,
  type RawSourceMap,
  TS9228,
} from "@typesugar/core";
import {
  type CheckExpandedProgramParams,
  checkWithDerivedCode,
  type CheckWithDerivedCodeResult,
  copyCompilerOptions,
  decodeSourceMap,
  ensureTypeRewriteProviders,
  type ExpandedCheckFile,
  type HiddenDiagnostic,
  leftAsMethod,
  NO_SURE_VALUE,
  type PlaceWithDerivedCode,
  reusableSourceFile,
} from "@typesugar/transformer-core";
import {
  hasExtensionNamed,
  hasOwnMethod,
  registerAllDiagnosticSuppressionRules,
  usesDerivedValue,
} from "@typesugar/macros";
import { createExpandedHost } from "./declarations.js";
import { enclosingSourceSite, sourceTokenLength } from "./generated-diagnostic-site.js";
import {
  deepestNodeAt,
  isCallee,
  isUntypedAsWritten,
  statementAround,
  widestNodeAt,
} from "./untyped-as-written.js";

/**
 * Type-check `rootNames` with `expanded` (absolute path → expanded text of
 * each file the macros changed) in place of the source, `@opaque` types as
 * declared (PEP-060 item 3 Q1 (b)). Returns the diagnostics of `files` (absolute paths; every file's,
 * global and option diagnostics included, when absent), suppression-filtered
 * against THAT program: its checker and its source files, the ones the
 * diagnostics' positions refer to.
 *
 * `reuse` is the program the expansion was made from: a file whose text is
 * the text of its SourceFile there is that SourceFile, not a fresh parse (and
 * `reuse` is the new program's `oldProgram`, so module resolutions carry over
 * too).
 */
export function typecheckExpandedProgram(params: {
  rootNames: readonly string[];
  options: ts.CompilerOptions;
  host: ts.CompilerHost;
  expanded: ReadonlyMap<string, { readonly text: string }>;
  reuse?: ts.Program;
  files?: ReadonlySet<string>;
  /**
   * Measurement only (PEP-060 item 3 W0, `diagnostic-sets.ts`): `false`
   * returns the diagnostics unfiltered even when suppression rules are
   * registered ("B raw").
   */
  suppress?: boolean;
}): ts.Diagnostic[] {
  const base = createExpandedHost(params.host, params.expanded);
  const readFile = (fileName: string): string | undefined => base.readFile(fileName);
  const host: ts.CompilerHost = {
    ...base,
    readFile,
    getSourceFile: (fileName, languageVersionOrOptions, onError) => {
      const text = readFile(fileName);
      if (text === undefined) {
        onError?.(`Cannot read file '${fileName}'.`);
        return undefined;
      }
      const old = params.reuse && reusableSourceFile(params.reuse, fileName);
      if (old?.text === text) return old;
      return ts.createSourceFile(fileName, text, languageVersionOrOptions, true);
    },
  };
  const program = ts.createProgram(
    params.rootNames,
    copyCompilerOptions(params.options, { noEmit: true }),
    host,
    params.reuse
  );
  let diagnostics: ts.Diagnostic[];
  if (params.files) {
    diagnostics = [];
    for (const sf of program.getSourceFiles()) {
      if (!params.files.has(path.resolve(sf.fileName))) continue;
      diagnostics.push(
        ...program.getSyntacticDiagnostics(sf),
        ...program.getSemanticDiagnostics(sf)
      );
    }
  } else {
    diagnostics = [...ts.getPreEmitDiagnostics(program)];
  }

  if (params.suppress === false || getDiagnosticSuppressionRules().length === 0) {
    return diagnostics;
  }
  ensureTypeRewriteProviders();
  try {
    return filterDiagnostics(
      diagnostics,
      program.getTypeChecker(),
      (fn) => program.getSourceFile(fn),
      { program }
    );
  } catch (e: unknown) {
    console.error(
      `🧊 Warning: diagnostic suppression filtering of the expanded program's diagnostics skipped — ${
        e instanceof Error ? e.message : String(e)
      }`
    );
    return diagnostics;
  }
}

/** Generated → source offsets of one expanded file's mapped tokens, sorted by generated offset. */
interface ExpandedFileMap {
  generated: number[];
  original: number[];
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function buildFileMap(
  map: RawSourceMap,
  expandedText: string,
  originalText: string
): ExpandedFileMap {
  const decoded = decodeSourceMap(map);
  const genStarts = lineStarts(expandedText);
  const origStarts = lineStarts(originalText);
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
  const fileMap: ExpandedFileMap = { generated: [], original: [] };
  for (const [g, o] of pairs) {
    if (fileMap.generated[fileMap.generated.length - 1] === g) continue;
    fileMap.generated.push(g);
    fileMap.original.push(o);
  }
  return fileMap;
}

/** Index of the first entry of the sorted `xs` that is >= `x`. */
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

/**
 * The source offset of the generated offset `pos` of `file`, as the editor's
 * position mapper finds it (position-mapping-core.ts `toOriginal`): from the
 * last mapped token at or before it on its line, the same distance on; none
 * when nothing before it on its line is mapped.
 */
function toOriginal(fm: ExpandedFileMap, file: ts.SourceFile, pos: number): number | undefined {
  const lineStart = pos - file.getLineAndCharacterOfPosition(pos).character;
  const i = lowerBound(fm.generated, pos + 1) - 1;
  if (i < 0 || fm.generated[i] < lineStart) return undefined;
  return fm.original[i] + (pos - fm.generated[i]);
}

/**
 * For a diagnostic on the `return` keyword of a statement the expansion
 * rebuilt (TypeScript reports a returned value's wrong type there:
 * `return match(u)...` became `return (() => { ... })()`): the keyword is
 * not a source-map token, so the nearest mapped node around it was the
 * enclosing function, and the error was reported at the function's first
 * line. It belongs at the source's `return` that the statement's first
 * mapped token lies in. Undefined when `pos` is not such a keyword or that
 * `return` can't be found.
 */
function returnKeywordSite(
  fm: ExpandedFileMap,
  file: ts.SourceFile,
  pos: number,
  original: ts.SourceFile
): number | undefined {
  const stmt = deepestNodeAt(file, pos);
  if (!ts.isReturnStatement(stmt) || stmt.getStart(file) !== pos) return undefined;
  const i = lowerBound(fm.generated, pos);
  if (i >= fm.generated.length || fm.generated[i] >= stmt.end) return undefined;
  // Top-down by position (no parent pointers needed), innermost last.
  const at = fm.original[i];
  const path: ts.Node[] = [];
  for (let n: ts.Node | undefined = original; n; ) {
    path.push(n);
    n = n.forEachChild((c) => (c.pos <= at && at < c.end ? c : undefined));
  }
  for (let k = path.length - 1; k >= 0; k--) {
    const n = path[k];
    if (ts.isReturnStatement(n)) return n.getStart(original);
    if (ts.isFunctionLike(n)) break;
  }
  return undefined;
}

/**
 * Diagnostics of the expanded program (`typecheckExpandedProgram`), moved
 * from the expanded text to the program's own source files (`program`, the
 * one the expansion was made from), through each file's source map (`map`,
 * from `captureExpandedSource`).
 *
 * A diagnostic is placed at the first token of its span that came from the
 * source: its own start when that token did (`user.nme`'s `nme`), else a
 * source token inside it (a generated call is placed at the user's
 * expression it wraps). A macro that gives its output the call site's
 * position (`setTextRange`) has its generated tokens placed there. A
 * diagnostic with no source token in its span is in generated code: it is
 * placed at the nearest node around it that has one (an `@impl` instance's
 * generated `satisfies` is reported at the instance's initializer;
 * generated-diagnostic-site.ts). Only one whose
 * whole statement is generated is `unmapped`: the caller decides (plain
 * check drops it, `--strict` reports it in the expanded text). One in a file
 * the macros didn't change is already at its source position.
 *
 * `generated` holds the `mapped` diagnostics that were placed from a span
 * with no source token (at the nearest source node around it), other than a
 * rebuilt statement's `return` keyword: with `unmapped`, the errors only in
 * generated code (PEP-060 item 3 Q2).
 */
export function mapExpandedDiagnostics(
  diagnostics: readonly ts.Diagnostic[],
  params: {
    program: ts.Program;
    expanded: ReadonlyMap<string, Pick<ExpandedCheckFile, "text" | "map">>;
  }
): { mapped: ts.Diagnostic[]; unmapped: ts.Diagnostic[]; generated: Set<ts.Diagnostic> } {
  const fileMaps = new Map<string, ExpandedFileMap | null>();
  const fileMapOf = (resolved: string, original: ts.SourceFile): ExpandedFileMap | null => {
    let fm = fileMaps.get(resolved);
    if (fm === undefined) {
      const file = params.expanded.get(resolved);
      const map = file?.map();
      fm = file && map ? buildFileMap(map, file.text, original.text) : null;
      fileMaps.set(resolved, fm);
    }
    return fm;
  };

  const mapped: ts.Diagnostic[] = [];
  const unmapped: ts.Diagnostic[] = [];
  const generated = new Set<ts.Diagnostic>();
  for (const d of diagnostics) {
    if (!d.file || d.start === undefined) {
      mapped.push(d);
      continue;
    }
    const resolved = path.resolve(d.file.fileName);
    const original = params.program.getSourceFile(d.file.fileName);
    if (!params.expanded.has(resolved) || !original) {
      // Not a file the macros changed: its position is a source position
      // (its SourceFile is the program's own unless @opaque rewrote it).
      mapped.push(original && original.text === d.file.text ? { ...d, file: original } : d);
      continue;
    }
    const fm = fileMapOf(resolved, original);
    if (!fm) {
      unmapped.push(d);
      continue;
    }
    const length = Math.max(d.length ?? 0, 1);
    const i = lowerBound(fm.generated, d.start);
    if (i >= fm.generated.length || fm.generated[i] >= d.start + length) {
      // Only generated code in its span: at the nearest node around it that
      // came from the source.
      const file = d.file;
      const returnSite = returnKeywordSite(fm, file, d.start, original);
      const start =
        returnSite ?? enclosingSourceSite(file, d.start, (s) => toOriginal(fm, file, s));
      if (start === undefined) {
        unmapped.push(d);
        continue;
      }
      const placed: ts.Diagnostic = {
        ...d,
        file: original,
        start,
        length: sourceTokenLength(original.text, start),
      };
      mapped.push(placed);
      // A rebuilt statement's `return`: the user's returned value has the
      // wrong type, which is not an error only in generated code.
      if (returnSite === undefined) generated.add(placed);
      continue;
    }
    const start = fm.original[i];
    const spanText = d.file.text.slice(d.start, d.start + (d.length ?? 0));
    // Keep the length where the source has the same text there (the usual
    // case: the expansion reuses the user's node); else mark the token.
    let len = d.length;
    if (
      fm.generated[i] !== d.start ||
      original.text.slice(start, start + spanText.length) !== spanText
    ) {
      const word = /^[\w$]+/.exec(original.text.slice(start));
      len = word ? word[0].length : 1;
    }
    mapped.push({ ...d, file: original, start, length: len });
  }
  return { mapped, unmapped, generated };
}

/**
 * The errors of the declarations written from the expanded program (`emitExpandedDeclarations`), at
 * their places as written. One in a statement that a macro made has none, and stays in the expansion.
 */
export function mapDeclarationErrors(
  diagnostics: readonly ts.Diagnostic[],
  params: Parameters<typeof mapExpandedDiagnostics>[1],
  written: (diagnostics: readonly ts.Diagnostic[]) => readonly ts.Diagnostic[]
): readonly ts.Diagnostic[] {
  const { mapped, unmapped } = mapExpandedDiagnostics(diagnostics, params);
  return [...written(mapped), ...unmapped];
}

/**
 * The rules whose suppression leaves the source-level check blind to code
 * the expansion makes checkable: they hide "Cannot find name" for the names
 * a construct binds (a comprehension's steps, a `match:` case's pattern, an
 * `ensures:` block's `result`, a fluent `match()` chain's patterns), so every
 * use of those names is unchecked as written; and RewrittenOperatorResult,
 * which hides the one error TypeScript gives for a literal or a call
 * (rewrittenValueRegion). Matched by rule name, the registry's key.
 *
 * A fluent `match()` reads a scrutinee TypeScript has narrowed at its
 * declared type (std's match.ts `scrutineeReading`), so its expansion
 * type-checks as the chain was written: a `.case` for a variant the value
 * can't be at that point is not TS2678 there.
 */
const BLIND_SPOT_RULES = new Set([
  "ComprehensionBlock",
  "MatchSwitch",
  "ContractBlock",
  "MacroCallChain",
  "RewrittenOperatorResult",
]);

/** The chain methods of a fluent `match()` (std's match.ts parseArms). */
const MATCH_CHAIN_METHODS = new Set(["case", "or", "as", "if", "then", "else"]);

/**
 * When `call` is a link of a fluent chain `m(x).case(p).then(r)...` (not the
 * root call itself), the name its root call calls; by syntax only. The
 * MacroCallChain rule has already decided, by symbol, that the chain is
 * typesugar's `match`; this only finds the chain's extent.
 */
function chainRootName(call: ts.CallExpression): string | undefined {
  let expr: ts.Expression = call;
  let links = 0;
  while (ts.isCallExpression(expr)) {
    const callee = expr.expression;
    if (ts.isIdentifier(callee)) return links > 0 ? callee.text : undefined;
    if (!ts.isPropertyAccessExpression(callee) || !MATCH_CHAIN_METHODS.has(callee.name.text)) {
      return undefined;
    }
    links++;
    expr = callee.expression;
  }
  return undefined;
}

/**
 * The outermost fluent chain around `node` rooted at the same name as the
 * innermost one (a `match()` in another's arm is inside it; `fetch(u).then(...)`
 * around a `match()` is not part of it).
 */
function enclosingMatchChain(node: ts.Node): ts.CallExpression | undefined {
  let name: string | undefined;
  let outermost: ts.CallExpression | undefined;
  for (let n: ts.Node | undefined = node; n; n = n.parent) {
    if (!ts.isCallExpression(n)) continue;
    const root = chainRootName(n);
    if (root === undefined) continue;
    if (name === undefined) name = root;
    if (root === name) outermost = n;
  }
  return outermost;
}

/**
 * Where a fluent chain's value meets a declared type, outside the chain: the
 * `return` keyword of the `return` it is the value of, the name of the
 * variable, property or parameter it initializes, the left side of an
 * assignment, the start of a comparison, a `satisfies`, and each call argument
 * containing it (TypeScript reports a wrong type there). Followed out
 * through the expressions around the chain (an arrow's expression body
 * included, as in `xs.map((x) => match(x)...)`), not out of a block. The
 * chain's arms use names the source check couldn't see (they are `any` as
 * written), so without these the expansion's wrong result type went
 * unreported: `return match(u).case({ kind: "user", name: n }).then(n)...`
 * in a function returning `number`.
 *
 * Where nothing declares the type (`const rows = match(b)...`, a function
 * without a return type), the uses are found by {@link BlindSpots.untyped}.
 */
function chainSinks(chain: ts.Node, sf: ts.SourceFile): Array<[number, number]> {
  const sinks: Array<[number, number]> = [];
  const nameSpan = (name: ts.Node): [number, number] => [name.getStart(sf), name.end];
  for (let n: ts.Node = chain; n.parent; n = n.parent) {
    const p: ts.Node = n.parent;
    if (ts.isReturnStatement(p)) {
      const start = p.getStart(sf);
      sinks.push([start, start + "return".length]);
      break;
    }
    if (
      (ts.isVariableDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isParameter(p)) &&
      p.initializer === n
    ) {
      sinks.push(nameSpan(p.name));
      break;
    }
    if (ts.isPropertyAssignment(p) && p.initializer === n) {
      sinks.push(nameSpan(p.name));
      continue;
    }
    if (
      (ts.isCallExpression(p) || ts.isNewExpression(p)) &&
      p.arguments?.includes(n as ts.Expression)
    ) {
      sinks.push([n.getStart(sf), n.end]);
      continue;
    }
    if (ts.isBinaryExpression(p)) {
      // An assignment's wrong type is reported on its left side, a comparison's
      // on the whole expression: both start here.
      const start = p.getStart(sf);
      sinks.push([start, start + 1]);
      continue;
    }
    if (ts.isSatisfiesExpression(p)) {
      sinks.push([p.expression.end, p.type.getStart(sf)]);
      continue;
    }
    if (ts.isArrowFunction(p) && p.body === n) continue;
    if (!ts.isExpression(p) && !ts.isSpreadAssignment(p) && !ts.isTemplateSpan(p)) break;
  }
  return sinks;
}

/**
 * What the source check leaves unchecked around a rewritten operator's value
 * whose error the RewrittenOperatorResult rule hid: the innermost statement
 * around it, or a class member or a parameter, to leave out the rest of its
 * class or function. TypeScript reports the one part of a literal, a call, a
 * JSX element or a template that doesn't fit and stops: `{ amount: a * b }`
 * with `name` missing is an error on `amount` only, and a wrong later argument
 * isn't mentioned. A conditional's other branch may have a type that depends
 * on a rewritten operator too. The next error can be anywhere in the
 * statement; listing the places it can be let real errors through.
 */
function rewrittenValueRegion(node: ts.Node, sf: ts.SourceFile): [number, number] {
  const around = statementAround(node, sf);
  return [around.getStart(sf), around.end];
}

/** An implicit `any` parameter (the ComprehensionBlock rule hides it on an untyped callback). */
const IMPLICIT_ANY_PARAMETER_CODES = new Set([7006, 7019, 7031]);

/**
 * The innermost call around `node`, out to the end of the chain it starts:
 * `(await p.then(f)).items` for an `f` in it.
 */
function enclosingCallChain(node: ts.Node): ts.Expression | undefined {
  let n: ts.Node | undefined = node;
  while (n && !ts.isCallExpression(n)) n = n.parent;
  if (!n) return undefined;
  let chain: ts.Expression = n;
  for (let p: ts.Node = chain.parent; ; p = p.parent) {
    const continues =
      ts.isParenthesizedExpression(p) ||
      ts.isAwaitExpression(p) ||
      ts.isNonNullExpression(p) ||
      ((ts.isPropertyAccessExpression(p) ||
        ts.isElementAccessExpression(p) ||
        ts.isCallExpression(p)) &&
        p.expression === chain);
    if (!continues) return chain;
    chain = p as ts.Expression;
  }
}

/** Continuation labels: the statement after a comprehension's block that belongs to it. */
const CONTINUATION_LABELS = new Set(["yield", "pure", "return"]);

function statementsOf(node: ts.Node): readonly ts.Statement[] | undefined {
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) return node.statements;
  if (ts.isCaseClause(node) || ts.isDefaultClause(node)) return node.statements;
  return undefined;
}

/**
 * For each file, the spans (in the text of the diagnostics' SourceFiles) of
 * the constructs where a {@link BLIND_SPOT_RULES} rule hid a diagnostic: the
 * outermost labeled statement around it, with its comprehension's
 * continuation (or, for a continuation, its block); for MacroCallChain, the
 * outermost fluent `match()` chain around it; for RewrittenOperatorResult, the
 * statement around it (rewrittenValueRegion). The
 * expanded check reports only what lies in these spans: elsewhere the source
 * check already saw the code, and the expansion may differ from it in ways
 * that are not errors in what the user wrote.
 */
export function blindSpotRegions(
  suppressed: ReadonlyArray<{ diagnostic: ts.Diagnostic; rule: string }>
): Map<string, Array<[number, number]>> {
  const regions = new Map<string, Array<[number, number]>>();
  for (const { diagnostic: d, rule } of suppressed) {
    if (!BLIND_SPOT_RULES.has(rule) || !d.file || d.start === undefined) continue;
    const sf = d.file;
    if (rule === "RewrittenOperatorResult") {
      const key = path.resolve(sf.fileName);
      const region = rewrittenValueRegion(deepestNodeAt(sf, d.start), sf);
      regions.set(key, [...(regions.get(key) ?? []), region]);
      continue;
    }
    if (rule === "MacroCallChain") {
      // A fluent chain is an expression: the region is the whole chain, and
      // the places its value is checked against a type (chainSinks). An
      // assignability error the rule hid because the chain's type as written
      // is wrong (a shadowed pattern name in an arm's result, which is not
      // inside a chain: it is on `return` or on the declared name) is a
      // region of its own, so the expanded check reports it there if the
      // expansion's type is wrong too.
      const key = path.resolve(sf.fileName);
      const list = regions.get(key) ?? [];
      const chain = enclosingMatchChain(deepestNodeAt(sf, d.start));
      if (chain) {
        list.push([chain.getStart(sf), chain.end], ...chainSinks(chain, sf));
      } else {
        list.push([d.start, d.start + Math.max(d.length ?? 0, 1)]);
      }
      regions.set(key, list);
      continue;
    }
    if (IMPLICIT_ANY_PARAMETER_CODES.has(d.code)) {
      // A callback's parameter whose type comes from a comprehension's value:
      // the call the callback is passed to, with the chain it is part of. The
      // chain may be outside any comprehension.
      // Its value was `any` as written, so the places that value meets a
      // declared type are checked there too (chainSinks).
      const chain = enclosingCallChain(deepestNodeAt(sf, d.start));
      if (chain) {
        const key = path.resolve(sf.fileName);
        const list = regions.get(key) ?? [];
        list.push([chain.getStart(sf), chain.end], ...chainSinks(chain, sf));
        regions.set(key, list);
      }
    }
    let labeled: ts.LabeledStatement | undefined;
    for (let n: ts.Node | undefined = deepestNodeAt(sf, d.start); n; n = n.parent) {
      if (ts.isLabeledStatement(n)) labeled = n;
    }
    if (!labeled) continue;
    let first: ts.Statement = labeled;
    let last: ts.Statement = labeled;
    const siblings = labeled.parent ? statementsOf(labeled.parent) : undefined;
    if (siblings) {
      const i = siblings.indexOf(labeled);
      const isContinuation = (s: ts.Statement | undefined): s is ts.LabeledStatement =>
        s !== undefined && ts.isLabeledStatement(s) && CONTINUATION_LABELS.has(s.label.text);
      if (isContinuation(labeled) && i > 0 && ts.isLabeledStatement(siblings[i - 1])) {
        first = siblings[i - 1];
      } else if (isContinuation(siblings[i + 1])) {
        last = siblings[i + 1];
      }
    }
    const key = path.resolve(sf.fileName);
    const list = regions.get(key) ?? [];
    list.push([first.getStart(sf), last.end]);
    regions.set(key, list);
  }
  return regions;
}

/**
 * For each source file of `program`, the spans of its `@impl`
 * instance declarations: an unannotated instance is checked against its
 * typeclass only in the expansion, which `satisfies` the typeclass's expanded
 * type (typeclass.ts `asOpenSatisfiesTarget`), so the source-level check
 * can't see a missing or misspelled member. By syntax: which JSDoc tag a
 * statement has (the macro itself decides, by symbol, what the instance is
 * for).
 */
export function instanceRegions(program: ts.Program): Map<string, Array<[number, number]>> {
  const regions = new Map<string, Array<[number, number]>>();
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !/@(impl|instance)\b/.test(sf.text)) continue;
    const spans: Array<[number, number]> = [];
    const visit = (statements: readonly ts.Statement[]): void => {
      for (const st of statements) {
        if (ts.isModuleDeclaration(st)) {
          let body = st.body;
          while (body && ts.isModuleDeclaration(body)) body = body.body;
          if (body && ts.isModuleBlock(body)) visit(body.statements);
          continue;
        }
        if (!ts.isVariableStatement(st)) continue;
        if (ts.getJSDocTags(st).some((t) => t.tagName.text === "impl")) {
          spans.push([st.getStart(sf), st.end]);
        }
      }
    };
    visit(sf.statements);
    if (spans.length > 0) regions.set(path.resolve(sf.fileName), spans);
  }
  return regions;
}

/** The rules that hide the names a `match` arm binds. */
const MATCH_RULES = new Set(["MacroCallChain", "MatchSwitch"]);

/** What the check of the source found, at places in the program's texts. */
export interface SourceErrors {
  readonly diagnostics: readonly ts.Diagnostic[];
  /** What the suppression rules hid. */
  readonly suppressed: readonly HiddenDiagnostic[];
  readonly blindSpots: BlindSpots;
}

/**
 * The errors of the source: those of `program`, and for `derivedFiles`
 * (`filesWithDerivedValues`) those of a program with what the derives made in it
 * (transformer-core's derived-check.ts). `reported` and `suppressed` are what the rules left and hid
 * of the errors of `program`; `tidy` does to the new ones what else the host did to those.
 */
export function checkSource(params: {
  program: ts.Program;
  host: ts.CompilerHost;
  rootNames?: readonly string[];
  expanded: ReadonlyMap<string, ExpandedCheckFile>;
  derivedFiles: ReadonlySet<string>;
  reported: readonly ts.Diagnostic[];
  suppressed: readonly HiddenDiagnostic[];
  tidy: (diagnostics: readonly ts.Diagnostic[]) => readonly ts.Diagnostic[];
}): SourceErrors {
  const { program, derivedFiles: files, reported, suppressed } = params;
  if (files.size === 0) {
    const blindSpots = expandedCheckRegions(suppressed, program);
    return { diagnostics: reported, suppressed, blindSpots };
  }
  const checked = checkWithDerivedCode({
    ...params,
    files,
    key: (fileName) => path.resolve(fileName),
    filter: (ds, withDerived, onHidden) => {
      if (getDiagnosticSuppressionRules().length === 0) return ds;
      ensureTypeRewriteProviders();
      const fileOf = (name: string) => withDerived.getSourceFile(name);
      const checker = withDerived.getTypeChecker();
      return filterDiagnostics(ds, checker, fileOf, { program: withDerived }, onHidden);
    },
  });
  const isElsewhere = ({ file }: ts.Diagnostic): boolean =>
    !file || !files.has(path.resolve(file.fileName));
  const hidden = [
    ...suppressed.filter(({ diagnostic }) => isElsewhere(diagnostic)),
    ...checked.suppressed,
  ];
  return {
    diagnostics: [...reported.filter(isElsewhere), ...params.tidy(checked.diagnostics)],
    suppressed: hidden,
    blindSpots: expandedCheckRegions(hidden, program, { ...checked, files }),
  };
}

/** Where the expanded check reports, by default ({@link expandedCheckRegions}). */
export interface BlindSpots {
  /** The files (absolute paths) with any. */
  readonly files: ReadonlySet<string>;
  /** Is `d` (positioned in its file's source text) in one? */
  covers(d: ts.Diagnostic): boolean;
}

/**
 * Where the expanded check reports, by default: the constructs whose bound
 * names the suppression filter hid ({@link blindSpotRegions}), the `@impl`
 * instances ({@link instanceRegions}), and, anywhere in a file where the
 * filter hid a name a `match` arm binds, code about a value that is `any` as
 * written ({@link isUntypedAsWritten}): `const rows = match(b)...`, a function
 * that returns one, and all that is made from them. What another file makes of
 * an exported one is not covered.
 *
 * Of a value made from a comprehension's, in a file with one, only a call that fails when run
 * ({@link failsWhenRun}). The expansion can lose a part of its type (`Either<unknown, number>` for
 * an `Either<string, number>`), so an error about the type can be one the user can't mend.
 *
 * And in a file of `derived`, where the macros had no type for some values, what they left as it was
 * (an extension called as a method, a member of an `@opaque` type), and an argument of what only the
 * macros know ({@link isGivenToAnother}), in a statement that has no error yet.
 */
export function expandedCheckRegions(
  suppressed: readonly HiddenDiagnostic[],
  program: ts.Program,
  derived?: Pick<CheckWithDerivedCodeResult, "placeOf" | "diagnostics"> & {
    readonly files: ReadonlySet<string>;
  }
): BlindSpots {
  const regions = blindSpotRegions(suppressed);
  for (const [file, spans] of instanceRegions(program)) {
    regions.set(file, [...(regions.get(file) ?? []), ...spans]);
  }
  const withMatch = new Set<string>();
  const withUntyped = new Set(derived?.files);
  for (const { diagnostic, rule } of suppressed) {
    if (!diagnostic.file) continue;
    const file = path.resolve(diagnostic.file.fileName);
    if (MATCH_RULES.has(rule)) withMatch.add(file);
    if (rule === "ComprehensionBlock") withUntyped.add(file);
  }
  const checker = program.getTypeChecker();
  /** Has the statement that `d` is in an error already? The rewrite moves one to another place in it. */
  const isSaidBeside = ({ file: sf, start }: ts.Diagnostic): boolean => {
    const statement = statementAround(deepestNodeAt(sf!, start!), sf!);
    return derived!.diagnostics.some(
      (said) =>
        said.category === ts.DiagnosticCategory.Error &&
        said.file === sf &&
        statement.getStart(sf) <= said.start! &&
        said.start! < statement.end
    );
  };
  return {
    files: new Set([...regions.keys(), ...withMatch, ...withUntyped]),
    covers(d) {
      if (!d.file || d.start === undefined) return false;
      const { start } = d;
      const file = path.resolve(d.file.fileName);
      if (regions.get(file)?.some(([s, e]) => s <= start && start < e)) return true;
      if ("leftAsMethod" in d && derived?.files.has(file)) return true;
      if (withUntyped.has(file) && failsWhenRun(d) && isUntypedAsWritten(d, checker)) return true;
      const place = derived?.placeOf(d.file, start);
      if (place && isGivenToAnother(d, place) && !isSaidBeside(d)) return true;
      if (!withMatch.has(file)) return false;
      return place
        ? isUntypedAsWritten({ ...d, file: place.file, start: place.start }, place.checker)
        : isUntypedAsWritten(d, checker);
    },
  };
}

/** Must the program be expanded for {@link checkSource} and its blind spots? */
export function needsExpansion(
  suppressed: readonly HiddenDiagnostic[],
  derivedFiles: ReadonlySet<string>,
  program: ts.Program
): boolean {
  return derivedFiles.size > 0 || expandedCheckRegions(suppressed, program).files.size > 0;
}

/**
 * Without those of `program` that the suppression rules explain, and those of a statement that uses
 * a value which a derive makes: for code a macro discarded (policy 8), which isn't in the expansion.
 */
export function filterByRules(
  diagnostics: readonly ts.Diagnostic[],
  program: ts.Program
): readonly ts.Diagnostic[] {
  if (diagnostics.length === 0) return diagnostics;
  if (getDiagnosticSuppressionRules().length === 0) registerAllDiagnosticSuppressionRules();
  ensureTypeRewriteProviders();
  const checker = program.getTypeChecker();
  const fileOf = (name: string) => program.getSourceFile(name);
  const isAboutOne = ({ file, start }: ts.Diagnostic): boolean =>
    !!file &&
    start !== undefined &&
    usesDerivedValue(checker, statementAround(deepestNodeAt(file, start), file));
  return filterDiagnostics(diagnostics, checker, fileOf, { program }).filter((d) => !isAboutOne(d));
}

/**
 * The suppression rules, for the diagnostics of the EXPANDED program in the
 * regions the source check can't see. An extension call the source check hides
 * is one the macros rewrite; one still in the expansion they did not rewrite
 * (its receiver had no type yet: `all.then(({ a }) => a.twice())`), and it
 * would throw when run, so it is reported, with what to write. `source` is the
 * program as written, whose imports say what an extension is.
 */
export function filterExpandedDiagnostics(
  diagnostics: readonly ts.Diagnostic[],
  program: ts.Program,
  source: ts.Program
): readonly ts.Diagnostic[] {
  const unexpanded = new Set<ts.Diagnostic>();
  const rest = filterDiagnostics(
    diagnostics,
    program.getTypeChecker(),
    (fn) => program.getSourceFile(fn),
    { program },
    (d, rule) => {
      if (rule === "ExtensionMethodCall") unexpanded.add(d);
    }
  );
  const reported = [...rest, ...unexpanded];
  const callees = new Map<ts.PropertyAccessExpression, ts.Diagnostic>();
  // The error about the name says it, or else the one about the value.
  for (const part of ["name", "expression"] as const) {
    for (const d of reported) {
      const callee = methodCallAt(d, part);
      if (!callee || callees.has(callee)) continue;
      if (unexpanded.has(d) || isLeftCall(callee, program, source)) callees.set(callee, d);
    }
  }
  const names = new Map([...callees].map(([{ name }, d]) => [d, name.text]));
  const checker = program.getTypeChecker();
  return reported.map((d) =>
    names.has(d) ? leftAsMethod(d, names.get(d)!) : withArgumentTypes(d, checker)
  );
}

/** TypeScript's errors about a member that isn't there, and about a value that may have none. */
const LEFT_CALL_CODES = {
  name: new Set([2339, 2551]),
  expression: NO_SURE_VALUE,
};

/** The `list.pop().plus` of a call that `d` is about: about its name, or the value it is called on. */
function methodCallAt(
  { file, start, length = 0, code }: ts.Diagnostic,
  part: "name" | "expression"
): ts.PropertyAccessExpression | undefined {
  if (!file || start === undefined || !LEFT_CALL_CODES[part].has(code)) return undefined;
  const { parent: callee } = widestNodeAt(file, start, start + length);
  if (!callee || !ts.isPropertyAccessExpression(callee) || !isCallee(callee)) return undefined;
  return callee[part].getStart(file) === start ? callee : undefined;
}

/** Is `callee`, of a call that has an error, a method that the value lacks when run? */
function isLeftCall(
  callee: ts.PropertyAccessExpression,
  program: ts.Program,
  source: ts.Program
): boolean {
  const checker = program.getTypeChecker();
  const { text: name } = callee.name;
  const type = checker.getNonNullableType(checker.getTypeAtLocation(callee.expression));
  // The type has the method, and only an `@opaque` one has none at run time.
  if (hasOwnMethod(checker, type, name)) {
    return getMemberRewrites(program, type, name, (e) => !!e.methods?.has(name)).length > 0;
  }
  // By its name: the value's type needn't fit the extension (`list.pop().plus(1)`). In the file as
  // written: the macros import more than that has.
  const sourceFile = source.getSourceFile(callee.getSourceFile().fileName);
  if (!sourceFile) return false;
  // The expansion asked the same, and says what failed.
  const env = { checker: source.getTypeChecker(), program: source, sourceFile, warn: () => {} };
  return hasExtensionNamed(env, name);
}

/** Is `d` about a method the value lacks when run: an extension, or one of an `@opaque` type? */
function failsWhenRun(d: ts.Diagnostic): boolean {
  return "leftAsMethod" in d || d.code === TS9228.code;
}

/** TypeScript's "Argument of type '{0}' is not assignable to parameter of type '{1}'." */
const NOT_ASSIGNABLE_TO_PARAMETER = 2345;

/** An error about an argument in the expansion. */
interface AboutArgument extends ts.Diagnostic {
  /** The types there of the call's arguments, up to that one. */
  readonly argumentTypes: readonly string[];
}

/** As TypeScript writes it: a type of one program is never one of another. */
function typeText(checker: ts.TypeChecker, node: ts.Node): string {
  const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType;
  return checker.typeToString(checker.getTypeAtLocation(node), undefined, flags);
}

function withArgumentTypes(d: ts.Diagnostic, checker: ts.TypeChecker): ts.Diagnostic {
  const { file, start, length = 0, code } = d;
  if (code !== NOT_ASSIGNABLE_TO_PARAMETER || !file || start === undefined) return d;
  // TypeScript places it in the parentheses.
  let node = widestNodeAt(file, start, start + length);
  while (node.parent && ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const { parent: call } = node;
  if (!call || !(ts.isCallExpression(call) || ts.isNewExpression(call))) return d;
  const given = call.arguments?.slice(0, call.arguments.indexOf(node as ts.Expression) + 1) ?? [];
  return { ...d, argumentTypes: given.map((a) => typeText(checker, a)) } as AboutArgument;
}

/**
 * Is `d` about an argument of a call that TypeScript didn't check at its `place` in the source with
 * the derived code: of a method that it doesn't know, or with an instance that isn't there?
 * `pick(V(1))` was that of the first overload to the macros, as `V(1)` was `any`, and so they called
 * `W`'s instance with it, or gave that to an `= implicit()` parameter after it.
 *
 * The argument has to have the type there that it has in the expansion, which can lose one: what a
 * comprehension gives is an `Either<unknown, number>` in it, for an `Either<string, number>`.
 */
function isGivenToAnother(
  d: ts.Diagnostic,
  { file, start, checker }: PlaceWithDerivedCode
): boolean {
  if (!("argumentTypes" in d)) return false;
  const types = (d as AboutArgument).argumentTypes;
  const isLast = (node: ts.Node) => typeText(checker, node) === types.at(-1);
  for (let node = deepestNodeAt(file, start); !ts.isStatement(node); node = node.parent) {
    const { parent } = node;
    if (!parent) return false;
    const isReceiver = ts.isPropertyAccessExpression(parent) && parent.expression === node;
    const call = isReceiver && isCallee(parent) ? parent.parent : parent;
    if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) continue;
    const { expression, arguments: given = [] } = call;
    if (expression !== node) {
      const isKnown = checker.getResolvedSignature(call)?.declaration !== undefined;
      if (!isKnown && isLast(node)) return true;
      // The `ops` of `ops.same(p, q)` isn't given.
      if (isReceiver) continue;
      return false;
    }
    // The instance is after them.
    const hasInstance = given.length > 0 && given.length < types.length;
    if (hasInstance && given.every((a, i) => typeText(checker, a) === types[i])) return true;
  }
  return false;
}

/**
 * For {@link checkExpandedProgram}: report only what lies in `blindSpots`.
 * `macroDiagnostics`: what the macros said, which the caller reports.
 */
export function onlyBlindSpots(
  blindSpots: BlindSpots,
  program: ts.Program,
  macroDiagnostics: readonly ts.Diagnostic[]
): Partial<CheckExpandedProgramParams> {
  return {
    // Changed by the macros or not: a file that only uses a value another
    // file's comprehension makes has a blind spot too.
    files: blindSpots.files,
    macroDiagnostics,
    filterRaw: (ds, p) => {
      if (getDiagnosticSuppressionRules().length === 0) return ds;
      ensureTypeRewriteProviders();
      return filterExpandedDiagnostics(ds, p, program);
    },
    keepAtProgramPosition: (d) => blindSpots.covers(d),
  };
}

/**
 * The expanded check's diagnostics (at the positions as written) that the
 * source as written does not already report (`writtenTs`): an error is not
 * repeated at the same place, nor with the same message on the same line.
 */
export function notReportedAsWritten(
  writtenTs: readonly ts.Diagnostic[],
  expanded: readonly ts.Diagnostic[]
): ts.Diagnostic[] {
  const sameError = (d: ts.Diagnostic): string[] => {
    if (!d.file || d.start === undefined) return [];
    const line = d.file.getLineAndCharacterOfPosition(d.start).line;
    const message = ts.flattenDiagnosticMessageText(d.messageText, "\n");
    return [
      `${d.file.fileName}\0@${d.start}`,
      `${d.file.fileName}\0${line}\0${d.code}\0${message}`,
    ];
  };
  const reported = new Set(writtenTs.flatMap(sameError));
  return expanded.filter((d) => !sameError(d).some((k) => reported.has(k)));
}
