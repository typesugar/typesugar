/**
 * Expression-position labeled blocks (PEP-066): the text rewrite.
 *
 * Deliberate exception to the CLAUDE.md "AST over string manipulation" rule:
 *
 * TypeScript's parser produces error-recovered ASTs when a labeled block
 * (`let: {…} yield: {…}`, or any label whose macro returns a value) appears in
 * expression position:
 *
 *   const fn = (x) =>
 *   let: { ... } yield: { ... }
 *
 * The arrow's body is parsed as the bare identifier `let`, the `yield:` block's
 * `{ user }` becomes an ObjectBindingPattern on a sibling `VariableDeclaration`,
 * and subsequent `name << expr` statements are error-recovered BinaryExpressions.
 * The recovered AST is too fragile to stitch with `ts.factory.update*`.
 *
 * Instead: we parse once with TS, detect the broken-shape AST, re-parse the
 * block's text on its own (where it is a clean statement-position
 * `LabeledStatement` + continuation), and use MagicString to move it into
 * statement position, followed by a statement that reads its value through a
 * tag (`@typesugar/core` `label-value.ts`). `transformCode` then reparses the
 * rewritten source, which now parses without error recovery:
 *
 *   1. Arrow body:     (x) => BLOCK          → (x) => { BLOCK; return __labelvalue_N; }
 *   2. return:         return BLOCK          → { BLOCK; return __labelvalue_N; }
 *                      (same line or next)
 *   3. export default: export default BLOCK  → BLOCK; export default __labelvalue_N;
 *   4. declaration:    const r = BLOCK       → BLOCK; const r = __labelvalue_N;
 *
 * Which labels are rewritten comes from the caller (label-expression-gate.ts):
 * the ones the file imports whose macro defines `expandExpression`. The
 * transformer fills each tag with that macro's expression and collapses
 * `{ const __labelvalue_N = E; return __labelvalue_N; }` back into `=> E` /
 * `return E` (transformer-core `label-value.ts`). Because the block is parsed
 * as an ordinary statement, every form works in every one of these positions:
 * for do-notation `par:`/`all:`, nested `par:` groups, a `||`/`??` fallback on
 * the first bind, and `yield: <expr>` continuations.
 *
 * `await let:/yield:` is intentionally NOT rewritten — any wrap inside a
 * function body runs into the same stray-`}` problem as iife, and no reliable
 * hoist is available without breaking closure semantics. Users should bind
 * the comprehension to a `const` explicitly and await that.
 */

import type { DiagnosticData } from "@typesugar/core";
import * as ts from "typescript";
import MagicString from "magic-string";
import { labelValueTag, TS9229, type RawSourceMap } from "@typesugar/core";
import { createPositionMapper } from "./position-mapper.js";

/**
 * The labels to rewrite in expression position, as the file writes them, each
 * with the continuation labels its macro consumes.
 */
export type LabelExpressionSyntax = ReadonlyMap<string, ReadonlySet<string>>;

export interface PreprocessDiagnostic {
  /** typesugar error code (e.g. 9223). */
  code: number;
  /** 0-based character offset into the original source. */
  start: number;
  /** Length of the span in characters. */
  length: number;
  message: string;
  severity: "error" | "warning";
  /** Notes, help and fixes, positioned like `start`. */
  data?: DiagnosticData;
}

export interface PreprocessResult {
  source: string;
  /** MagicString-generated source map from rewritten → original. undefined if no rewrites. */
  sourceMap?: RawSourceMap;
  /** Whether any rewrite was performed. */
  changed: boolean;
  /** Preprocessor-emitted diagnostics (e.g. TS9223 for yield: in generators). */
  diagnostics: PreprocessDiagnostic[];
  /**
   * The expression-position blocks found (rewritten or not): the main label
   * and its span in `source`. The gate uses them to warn TS9224 at each one
   * whose label the file does not import.
   */
  sites?: { label: string; start: number; length: number }[];
}

/**
 * Detect and rewrite the labeled blocks of `syntax` in expression position, so
 * that subsequent TS parsing produces a shape the transformer can handle.
 */
export function preprocessLabelExpressions(
  source: string,
  fileName: string,
  syntax: LabelExpressionSyntax
): PreprocessResult {
  if (syntax.size === 0) {
    return { source, changed: false, diagnostics: [] };
  }

  const diagnostics: PreprocessDiagnostic[] = [];

  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    /*setParentNodes*/ true
  );

  // By the label's position, so a block the recovered parse shows twice is
  // rewritten once.
  const rewrites = new Map<number, Rewrite>();
  const add = (rw: Rewrite) => {
    if (!rewrites.has(rw.labelStart)) rewrites.set(rw.labelStart, rw);
  };
  const reportUnsupported = (comp: ParsedLabeledBlock, why: string) =>
    diagnostics.push({
      code: TS9229.code,
      start: comp.start,
      length: comp.label.length,
      message: `'${comp.label}:' cannot be used as a value here: ${why}. Assign it to a \`const\` first.`,
      severity: "error",
    });
  let tagCounter = 0;
  const nextTag = () => labelValueTag(tagCounter++);
  // `yield:` can't be a label in a generator; the other continuations can,
  // except `return`, which is a reserved word everywhere.
  const continuations = new Set(
    [...syntax.values()].flatMap((labels) => (labels.has("yield") ? [...labels] : []))
  );
  const usesYield = continuations.delete("yield");
  continuations.delete("return");
  const yieldHint =
    continuations.size > 0
      ? ` Use ${[...continuations].map((label) => `\`${label}:\``).join(" or ")} instead.`
      : "";

  function visit(node: ts.Node): void {
    // Skip descending into type positions — comprehensions are statements/expressions,
    // never types. This also avoids false positives inside function-type signatures.
    if (isTypeNode(node)) return;

    // Pattern A: arrow body is a bare label Identifier.
    //   (x) => let: {...} yield: {...}
    //   → (x) => { let: {...} yield: {...}; return __tag; }
    if (ts.isArrowFunction(node)) {
      const comp = labeledBlockValue(source, sourceFile, node.body, fileName, syntax);
      if (comp) {
        const labelStart = comp.start;
        add({ kind: "block-return", start: labelStart, labelStart, comp, tag: nextTag() });
      }
    }

    // Pattern C: `export default <Identifier LABEL>`
    //   → let: {...} yield: {...}; export default __tag;
    if (ts.isExportAssignment(node) && !node.isExportEquals) {
      const comp = labeledBlockValue(source, sourceFile, node.expression, fileName, syntax);
      if (comp) {
        add({
          kind: "hoist",
          start: node.getStart(sourceFile),
          labelStart: comp.start,
          comp,
          tag: nextTag(),
          prefix: "export default ",
          lead: "",
        });
      }
    }

    // Pattern B2: `return let: {...} yield: {...}` on ONE line -- parsed as
    // `return let` (the label as an identifier expression).
    //   → { let: {...} yield: {...}; return __tag; }
    if (ts.isReturnStatement(node) && node.expression) {
      const comp = labeledBlockValue(source, sourceFile, node.expression, fileName, syntax);
      if (comp) {
        add({
          kind: "block-return",
          start: node.getStart(sourceFile),
          labelStart: comp.start,
          comp,
          tag: nextTag(),
        });
      }
    }

    // Pattern D: `const r = LABEL: {...} <cont>: {...}`.
    //   → let: {...} <cont>: {...}; const r = __tag;
    // (Always hoisted: the transformer's older `const x = let;` merge works
    // on the error-recovered parse and mangles a fallback first bind, a
    // `par:` group, `yield: <expr>`, generics in a bind, … — docs review
    // 2026-10, A#10.)
    // A later declarator (`const a = f(), r = let: {...}`) splits the statement
    // there, so `f()` still runs first.
    if (ts.isVariableStatement(node) && mayDeclareLabeledBlock(node.declarationList, syntax)) {
      const start = node.getStart(sourceFile);
      for (const { comp, declStart, previousEnd, listStart } of labeledInitializers(
        source,
        start,
        fileName,
        syntax
      )) {
        add({
          kind: "hoist",
          start: previousEnd ?? start,
          lead: previousEnd === undefined ? "" : "; ",
          labelStart: comp.start,
          comp,
          tag: nextTag(),
          prefix: source.slice(start, listStart) + source.slice(declStart, comp.start),
        });
      }
    }

    // Pattern B: bare `return;` (no expression, ASI-inserted) immediately followed in
    // the enclosing block by a LabeledStatement whose label is one of them.
    //   return
    //   let: {...} yield: {...}
    //   → { let: {...} yield: {...}; return __tag; }
    if (ts.isReturnStatement(node) && node.expression === undefined) {
      const parent = node.parent;
      if (parent && (ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isModuleBlock(parent))) {
        const siblings = parent.statements;
        const idx = siblings.indexOf(node as unknown as ts.Statement);
        if (idx >= 0 && idx + 1 < siblings.length) {
          const next = siblings[idx + 1];
          if (ts.isLabeledStatement(next) && syntax.has(next.label.text)) {
            const labelStart = next.getStart(sourceFile);
            const comp = parseLabeledBlockAt(source, labelStart, fileName, syntax);
            if (comp) {
              add({
                kind: "block-return",
                start: node.getStart(sourceFile),
                labelStart,
                comp,
                tag: nextTag(),
              });
            }
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  for (const [at, rw] of rewrites) {
    if (rw.comp.isOperand) {
      // Moving the block out would silently drop the rest of the expression.
      rewrites.delete(at);
      reportUnsupported(rw.comp, "it is an operand of a larger expression");
    } else if (
      rw.kind === "hoist" &&
      [...rewrites.keys()].some((other) => other >= rw.start && other < rw.labelStart)
    ) {
      // `const { a = () => sum: {…} } = sum: {…}`: the text to move is itself rewritten.
      rewrites.delete(at);
      reportUnsupported(rw.comp, "the pattern it is assigned to contains another labeled block");
    }
  }

  const sites = [...rewrites.values()].map(({ comp }) => ({
    label: comp.label,
    start: comp.start,
    length: comp.label.length,
  }));

  if (rewrites.size === 0) {
    if (usesYield) reportYieldInGenerators(source, (position) => position);
    return { source, changed: false, diagnostics, sites };
  }

  const s = new MagicString(source);

  // Every rewrite leaves the user's comprehension text untouched, in
  // STATEMENT position (where it parses cleanly), and follows it with a
  // statement that reads its value through the synthetic tag. The transformer
  // binds the macro's value to the tag (`const __tag = <value>;`) and collapses
  // `{ const __tag = E; return __tag; }` back into `=> E` / `return E`.
  // Last label first: where one block ends inside another's `yield: <expr>`, the
  // inner one closes first, and a declarator's text is replaced before the
  // declarator in front of it adds its own ending there.
  const ordered = [...rewrites.values()].sort((a, b) => b.labelStart - a.labelStart);
  for (const rw of ordered) {
    const end = rw.comp.end;
    // A separator before the follow-up statement unless the block already ends
    // one. A `}` alone doesn't say so: `yield: () => { … }` ends in one too.
    const sep = rw.comp.endsStatement ? "" : ";";
    switch (rw.kind) {
      case "block-return":
        if (rw.start < rw.labelStart) {
          // `return COMP;` — the `;` closing the return goes inside the block.
          s.overwrite(rw.start, rw.labelStart, "{ ");
          const semi = source.slice(end).match(/^[ \t]*;/);
          s.appendRight(end + (semi ? semi[0].length : 0), `${sep} return ${rw.tag}; }`);
        } else {
          s.prependLeft(rw.labelStart, "{ ");
          s.appendRight(end, `${sep} return ${rw.tag}; }`);
        }
        break;
      case "hoist": {
        s.overwrite(rw.start, rw.labelStart, rw.lead);
        // Close the moved declaration unless the source already does (`;`)
        // or continues it (`, other = …`).
        const after = source.slice(end).match(NEXT_SEPARATOR)?.[1];
        s.appendRight(end, `${sep} ${rw.prefix}${rw.tag}${after ? "" : ";"}`);
        break;
      }
    }
  }

  const rawMap = s.generateMap({ hires: true, source: fileName, includeContent: true });

  const rewritten = s.toString();
  const sourceMap: RawSourceMap = {
    version: 3,
    sources: rawMap.sources as string[],
    names: rawMap.names as string[],
    mappings: rawMap.mappings as string,
    sourcesContent: rawMap.sourcesContent as string[],
    file: rawMap.file as string | undefined,
  };
  if (usesYield) {
    const mapper = createPositionMapper(sourceMap, source, rewritten);
    reportYieldInGenerators(rewritten, (position) => mapper.toOriginal(position));
  }
  return { source: rewritten, sourceMap, changed: true, diagnostics, sites };

  /**
   * TS9223: `yield:` directly in a generator collides with the `yield` keyword,
   * so it doesn't parse as a continuation label, and by the time the macro runs
   * it is gone from the AST (a bare `yield` expression). Looked for in the
   * REWRITTEN text: there every block is in statement position, so its `}` no
   * longer closes the function around it early and the functions have their
   * real extents.
   */
  function reportYieldInGenerators(
    text: string,
    toOriginal: (position: number) => number | null
  ): void {
    if (!YIELD_LABEL.test(text)) return;
    const parsed =
      text === source
        ? sourceFile
        : ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, /*setParentNodes*/ true);
    const visitGenerators = (node: ts.Node): void => {
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isFunctionExpression(node) ||
          ts.isMethodDeclaration(node)) &&
        node.asteriskToken !== undefined &&
        node.body
      ) {
        for (const span of findYieldLabelsIn(text, node.body.getStart(parsed))) {
          // In a nested function `yield` is a label again.
          if (functionAround(parsed, span.start) !== node) continue;
          const start = toOriginal(span.start);
          if (start === null) continue;
          diagnostics.push({
            code: 9223,
            start,
            length: span.length,
            message:
              "`yield:` cannot be used as a continuation label inside a generator function." +
              yieldHint,
            severity: "error",
          });
        }
      }
      ts.forEachChild(node, visitGenerators);
    };
    visitGenerators(parsed);
  }
}

/** `yield:`, a cheap test before looking for one in a generator. */
const YIELD_LABEL = /\byield\s*:/;

/** A `;` or `,` that comes next, after any whitespace and comments. */
const NEXT_SEPARATOR = /^(?:\s|\/\/[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*([;,])/;

/**
 * The `yield:` labels in the braced body that opens at `openBrace`: a `yield`
 * after a block's `}` and before `:`, or after `;` and before `: {`. Tokens, not text, so a comment or string does not count,
 * and a property `{ a, yield: {} }` is not a statement. Scans to the body's
 * matching `}`, which the broken parse can place too early.
 */
function findYieldLabelsIn(
  source: string,
  openBrace: number
): Array<{ start: number; length: number }> {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    /*skipTrivia*/ true,
    ts.LanguageVariant.Standard,
    source
  );
  scanner.setTextPos(openBrace);
  const hits: Array<{ start: number; length: number }> = [];
  const recent: Array<{ kind: ts.SyntaxKind; start: number }> = [];
  const complete = scanBracedBlock(scanner, (kind, start) => {
    recent.push({ kind, start });
    if (recent.length > 4) recent.shift();
    const [before, label, colon, next] = recent;
    if (
      next &&
      colon.kind === ts.SyntaxKind.ColonToken &&
      label.kind === ts.SyntaxKind.YieldKeyword &&
      (before.kind === ts.SyntaxKind.CloseBraceToken ||
        (before.kind === ts.SyntaxKind.SemicolonToken &&
          next.kind === ts.SyntaxKind.OpenBraceToken))
    ) {
      hits.push({ start: label.start, length: "yield".length });
    }
  });
  return complete === -1 ? [] : hits;
}

/** The innermost function, class or object type around `position`. */
function functionAround(sourceFile: ts.SourceFile, position: number): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    if (position < node.pos || position >= node.end) return;
    if (
      ts.isFunctionLike(node) ||
      ts.isClassLike(node) ||
      ts.isTypeLiteralNode(node) ||
      ts.isInterfaceDeclaration(node)
    ) {
      found = node;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

// ============================================================================
// Helpers
// ============================================================================

/** A labeled block parsed cleanly in statement position (see parseLabeledBlockAt). */
interface ParsedLabeledBlock {
  /** Offset of its label. */
  start: number;
  /** End offset of the last labeled block / continuation. */
  end: number;
  /** The main label's name. */
  label: string;
  /** Whether the text up to `end` already ends a statement (it is a block). */
  endsStatement: boolean;
  /** An operator after it takes it as an operand (`sum: { … } + 1`): not supported. */
  isOperand: boolean;
}

type Rewrite =
  /** `=> COMP` / `return COMP` → `{ COMP; return __tag; }` (from `start`). */
  | {
      kind: "block-return";
      start: number;
      labelStart: number;
      comp: ParsedLabeledBlock;
      tag: string;
    }
  /** `<prefix>COMP` → `COMP; <prefix>__tag` (`export default `, `const r = `). */
  | {
      kind: "hoist";
      start: number;
      labelStart: number;
      comp: ParsedLabeledBlock;
      tag: string;
      prefix: string;
      /** What to leave before the block (ends the declarators before it). */
      lead: string;
    };

const isLabelName = (
  node: ts.Node | undefined,
  syntax: LabelExpressionSyntax
): node is ts.Identifier => !!node && ts.isIdentifier(node) && syntax.has(node.text);

/**
 * The labeled block that `value` (what the recovered parse shows as an arrow's
 * body, an initializer, or a returned or exported expression) starts, if it is
 * a label of `syntax` on a block, and not valid TypeScript that only looks
 * like one: `c ? () => sum : { a: 1 }`, `case () => sum: { … }`.
 */
function labeledBlockValue(
  text: string,
  sf: ts.SourceFile,
  value: ts.Node,
  fileName: string,
  syntax: LabelExpressionSyntax
): ParsedLabeledBlock | undefined {
  if (!isLabelName(value, syntax)) return undefined;
  const colon = tokenAt(text, value.end);
  if (colon.kind !== ts.SyntaxKind.ColonToken) return undefined;
  // Where a comma ends the expression around the block, it ends the block's.
  const endAtComma = !ts.isReturnStatement(value.parent);
  const start = value.getStart(sf);

  // The colons that conditionals and `case`s around it own. The recovered parse
  // of a real block gives one the label's colon too, but where a bracket is
  // still open there (`c ? (() => sum: {…})() : 3`), with an error at the colon.
  let conditional = false;
  const owned = new Set<number>();
  const openBracket = hasParseErrorAt(sf, colon.start);
  for (let n: ts.Node = value; n.parent; n = n.parent) {
    const { parent } = n;
    if (ts.isCaseClause(parent) && parent.expression === n) {
      const at = tokenAt(text, n.end).start;
      if (at === colon.start && !openBracket) return undefined;
      owned.add(at);
    } else if (ts.isConditionalExpression(parent)) {
      const at = parent.colonToken.getStart(sf);
      owned.add(at);
      if (at === colon.start && !openBracket) conditional = true;
    }
  }
  const comp = parseLabeledBlockAt(text, start, fileName, syntax, endAtComma);
  if (comp && conditional) {
    // `c ? () => sum : { … }` is a plain conditional unless the block is
    // followed by the `:` the conditional still needs.
    const next = tokenAt(text, comp.end);
    if (next.kind !== ts.SyntaxKind.ColonToken || owned.has(next.start)) {
      return undefined;
    }
  }
  return comp;
}

/**
 * Whether a declarator of `list` may have a labeled block as its initializer.
 * A block in an arrow counts too (`const f = () => sum: {…}, r = sum: {…}`):
 * the recovered parse loses the declarators after it. One in a function body
 * or class doesn't end the list.
 */
function mayDeclareLabeledBlock(node: ts.Node, syntax: LabelExpressionSyntax): boolean {
  if (ts.isBlock(node) || ts.isClassLike(node) || isTypeNode(node)) return false;
  if (ts.isVariableDeclaration(node) && isLabelName(node.initializer, syntax)) return true;
  if (ts.isArrowFunction(node) && isLabelName(node.body, syntax)) return true;
  return ts.forEachChild(node, (child) => mayDeclareLabeledBlock(child, syntax)) ?? false;
}

/** Whether the parser reported an error at `position`. */
function hasParseErrorAt(sf: ts.SourceFile, position: number): boolean {
  // Internal to TypeScript, and there from the parse on.
  const { parseDiagnostics } = sf as unknown as {
    parseDiagnostics?: readonly { start?: number }[];
  };
  return parseDiagnostics?.some((d) => d.start === position) ?? false;
}

/**
 * How much text after a block (or variable statement) to parse with it at
 * first. The whole rest of the file would do, but then a file with many
 * blocks costs the square of its length.
 */
const FIRST_WINDOW = 2_000;

/**
 * Whether a parse of the first `size` characters of `text` shows what ends at
 * `end` as a parse of all of it would: the token after it is well inside.
 */
function fitsWindow(text: string, size: number, end: number): boolean {
  return size >= text.length || tokenAt(text, end).start + 200 < size;
}

/** The first labeled block used as a value in `sf` that starts in (`from`, `to`). */
function firstLabeledBlockValue(
  text: string,
  sf: ts.SourceFile,
  from: number,
  to: number,
  fileName: string,
  syntax: LabelExpressionSyntax
): ParsedLabeledBlock | undefined {
  const visit = (node: ts.Node): ParsedLabeledBlock | undefined => {
    if (node.pos >= to || node.end <= from || isTypeNode(node)) return undefined;
    const value = ts.isArrowFunction(node)
      ? node.body
      : ts.isReturnStatement(node)
        ? node.expression
        : ts.isVariableDeclaration(node)
          ? node.initializer
          : undefined;
    if (value && value.getStart(sf) > from && value.getStart(sf) < to) {
      const comp = labeledBlockValue(text, sf, value, fileName, syntax);
      if (comp) return comp;
    }
    return ts.forEachChild(node, visit);
  };
  return visit(sf);
}

/** `text` with a block replaced by one number token of the same length, so positions hold. */
function maskBlock(text: string, block: ParsedLabeledBlock): string {
  return text.slice(0, block.start) + "1".repeat(block.end - block.start) + text.slice(block.end);
}

/**
 * The declarators of the variable statement at `start` whose initializer is a
 * labeled block. The recovered parse of the statement is only right up to its
 * first block, so each one found is masked and the statement parsed again.
 */
function labeledInitializers(
  source: string,
  start: number,
  fileName: string,
  syntax: LabelExpressionSyntax
): Array<{
  comp: ParsedLabeledBlock;
  declStart: number;
  /** Where the declarator before it ends; undefined for the first one. */
  previousEnd: number | undefined;
  /** Where the first declarator starts (after `export const`). */
  listStart: number;
}> {
  const blocks = new Map<number, ParsedLabeledBlock>();
  let text = source.slice(start);
  let size = FIRST_WINDOW;
  while (true) {
    const window = text.slice(0, size);
    const sf = ts.createSourceFile(fileName, window, ts.ScriptTarget.Latest, true);
    const statement = sf.statements[0];
    if (!statement || !ts.isVariableStatement(statement)) return [];
    if (!fitsWindow(text, size, statement.end)) {
      size *= 2;
      continue;
    }
    const comp = firstLabeledBlockValue(text, sf, -1, statement.end, fileName, syntax);
    if (comp) {
      blocks.set(comp.start, comp);
      text = maskBlock(text, comp);
      continue;
    }
    const decls = statement.declarationList.declarations;
    return decls.flatMap((d, i) => {
      const block = d.initializer && blocks.get(d.initializer.getStart(sf));
      if (!block) return [];
      return [
        {
          comp: { ...block, start: start + block.start, end: start + block.end },
          declStart: start + d.getStart(sf),
          previousEnd: i === 0 ? undefined : start + decls[i - 1].end,
          listStart: start + decls[0].getStart(sf),
        },
      ];
    });
  }
}

/**
 * Parse the labeled block that starts at `labelStart` the way it parses in
 * STATEMENT position — i.e. parse `text.slice(labelStart)` on its own, where
 * `let: { … }` is a real LabeledStatement and the continuation
 * (`yield: { … }` or `yield: <expr>`) is its sibling. Returns its span, or
 * undefined when the text there is not a block of `syntax` (e.g. a genuine
 * variable named `par`).
 *
 * Blocks used as values inside it break that parse in turn (`yield: () =>
 * let: { … } yield: y`), so each is masked and the text parsed again.
 *
 * `endAtComma`: the block stands where a comma ends the expression (an arrow's
 * body, an initializer), so `yield: <expr>` stops at its first top-level
 * comma: in `later(() => let: {…} yield: f(x), 1000)`, `1000` is `later`'s.
 */
function parseLabeledBlockAt(
  text: string,
  labelStart: number,
  fileName: string,
  syntax: LabelExpressionSyntax,
  endAtComma = false
): ParsedLabeledBlock | undefined {
  let rest = text.slice(labelStart);
  let size = FIRST_WINDOW;
  while (true) {
    const sf = ts.createSourceFile(
      fileName,
      rest.slice(0, size),
      ts.ScriptTarget.Latest,
      /*setParentNodes*/ true
    );
    const [main, next] = sf.statements;
    if (
      !main ||
      !ts.isLabeledStatement(main) ||
      !ts.isBlock(main.statement) ||
      main.getStart(sf) !== 0
    ) {
      return undefined;
    }
    const continuations = syntax.get(main.label.text);
    if (!continuations) return undefined;
    const continuation =
      next && ts.isLabeledStatement(next) && continuations.has(next.label.text) ? next : undefined;
    const last = continuation ?? main;
    if (!fitsWindow(rest, size, last.end)) {
      size *= 2;
      continue;
    }
    let end = last.end;
    if (ts.isExpressionStatement(last.statement)) {
      // Without its `;`, which ends the statement the block is in.
      let value = last.statement.expression;
      end = value.end;
      while (
        endAtComma &&
        ts.isBinaryExpression(value) &&
        value.operatorToken.kind === ts.SyntaxKind.CommaToken
      ) {
        value = value.left;
        end = value.end;
      }
    }
    const inner = firstLabeledBlockValue(rest, sf, 0, end, fileName, syntax);
    if (inner) {
      rest = maskBlock(rest, inner);
      continue;
    }
    const isBlock = ts.isBlock(last.statement);
    return {
      start: labelStart,
      end: labelStart + end,
      label: main.label.text,
      endsStatement: isBlock,
      isOperand: isBlock && continuesExpression(rest, end),
    };
  }
}

/**
 * Whether what follows takes the block that ends at `end` as its operand. On
 * the next line only `+` and `-` count: `(`, `[` and a template there are more
 * likely a new statement in code without semicolons, and the other operators
 * are syntax errors by themselves.
 */
function continuesExpression(text: string, end: number): boolean {
  const { kind, start } = tokenAt(text, end);
  if (text.slice(end, start).includes("\n")) {
    return kind === ts.SyntaxKind.PlusToken || kind === ts.SyntaxKind.MinusToken;
  }
  switch (kind) {
    case ts.SyntaxKind.ColonToken:
    case ts.SyntaxKind.AtToken:
      return false;
    case ts.SyntaxKind.DotToken:
    case ts.SyntaxKind.QuestionDotToken:
    case ts.SyntaxKind.OpenParenToken:
    case ts.SyntaxKind.OpenBracketToken:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.TemplateHead:
    case ts.SyntaxKind.AsKeyword:
    case ts.SyntaxKind.SatisfiesKeyword:
    case ts.SyntaxKind.InKeyword:
    case ts.SyntaxKind.InstanceOfKeyword:
      return true;
    default:
      return kind >= ts.SyntaxKind.FirstBinaryOperator && kind <= ts.SyntaxKind.LastBinaryOperator;
  }
}

/** The token at or after `position`, skipping whitespace and comments. */
function tokenAt(text: string, position: number): { kind: ts.SyntaxKind; start: number } {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    /*skipTrivia*/ true,
    ts.LanguageVariant.Standard,
    text
  );
  scanner.setTextPos(position);
  const kind = scanner.scan();
  return { kind, start: scanner.getTokenStart() };
}

function isTypeNode(node: ts.Node): boolean {
  // Skip TypeNode subtrees — comprehensions don't appear in types, and scanning
  // inside type positions can mislead downstream logic.
  return (
    ts.isTypeNode(node) ||
    node.kind === ts.SyntaxKind.TypeLiteral ||
    node.kind === ts.SyntaxKind.FunctionType ||
    node.kind === ts.SyntaxKind.ConstructorType
  );
}

/**
 * Expect the scanner to be positioned before an `{` token. Consume `{`, balance
 * inner braces, and return the position immediately after the matching `}`.
 * Returns -1 if the shape doesn't match.
 *
 * Handles template literals with substitutions (`` `...${expr}...` ``): when
 * `scan()` returns `TemplateHead`, the closing `}` of each substitution must
 * be consumed via `reScanTemplateToken` so it isn't mistaken for a block close.
 */
function scanBracedBlock(
  scanner: ts.Scanner,
  onToken: (kind: ts.SyntaxKind, start: number) => void
): number {
  const open = scanner.scan();
  if (open !== ts.SyntaxKind.OpenBraceToken) return -1;
  let depth = 1;
  while (depth > 0) {
    const tok = scanner.scan();
    if (tok === ts.SyntaxKind.EndOfFileToken) return -1;
    onToken(tok, scanner.getTokenStart());
    if (tok === ts.SyntaxKind.OpenBraceToken) {
      depth++;
      continue;
    }
    if (tok === ts.SyntaxKind.CloseBraceToken) {
      depth--;
      continue;
    }
    if (tok === ts.SyntaxKind.TemplateHead) {
      if (!consumeTemplateSubstitutions(scanner, onToken)) return -1;
      continue;
    }
  }
  return scanner.getTextPos();
}

/**
 * After `TemplateHead`, consume tokens inside each `${…}` substitution and
 * re-scan at each closing `}` so the template literal is consumed as a whole
 * without leaking its internal `{`/`}` into the outer brace-balance counter.
 */
function consumeTemplateSubstitutions(
  scanner: ts.Scanner,
  onToken: (kind: ts.SyntaxKind, start: number) => void
): boolean {
  while (true) {
    // Scan the expression inside `${...}` with local brace tracking.
    let innerDepth = 1;
    while (innerDepth > 0) {
      const t = scanner.scan();
      if (t === ts.SyntaxKind.EndOfFileToken) return false;
      onToken(t, scanner.getTokenStart());
      if (t === ts.SyntaxKind.OpenBraceToken) innerDepth++;
      else if (t === ts.SyntaxKind.CloseBraceToken) innerDepth--;
      else if (t === ts.SyntaxKind.TemplateHead) {
        if (!consumeTemplateSubstitutions(scanner, onToken)) return false;
      }
    }
    // Rescan the just-consumed `}` as a template continuation.
    const cont = scanner.reScanTemplateToken(/*isTaggedTemplate*/ false);
    if (cont === ts.SyntaxKind.TemplateMiddle) continue;
    if (cont === ts.SyntaxKind.TemplateTail) return true;
    return false;
  }
}
