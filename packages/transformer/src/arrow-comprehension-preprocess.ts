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
 *   5. anywhere else:  f(x(), BLOCK)         → f(x(), (() => { BLOCK; return __labelvalue_wN; })())
 *      (arguments, array elements, operands, property values, parentheses, …)
 *
 * Which labels are rewritten comes from the caller (label-expression-gate.ts):
 * the ones the file imports whose macro defines `expandExpression`. The
 * transformer fills each tag with that macro's expression and collapses
 * `{ const __labelvalue_N = E; return __labelvalue_N; }` back into `=> E` /
 * `return E`, and the wrapper of 5 into `E` (transformer-core `label-value.ts`).
 * Only 1-4 leave the block in a statement list of the user's own; the wrapper
 * keeps the order of evaluation where moving the block out would change it. It
 * is `(await (async () => …)())` when the block awaits. Because the block is parsed
 * as an ordinary statement, every form works in every one of these positions:
 * for do-notation `par:`/`all:`, nested `par:` groups, a `||`/`??` fallback on
 * the first bind, and `yield: <expr>` continuations.
 *
 * A position is a value position only where `name: {` can't be valid
 * TypeScript (valuePositionOf): not a direct branch of a conditional, a `case`,
 * an object key or anything with a type annotation. Parentheses make one:
 * `c ? (sum: {…}) : d`.
 *
 * The recovered parse is right only up to the first such block. So each block
 * found is masked by a name of the same length and its statement parsed again,
 * until the statement is clean; where each block stands is then read from that
 * clean parse (placeBlocks).
 */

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
  const finder = new BlockFinder(fileName, syntax);
  const blocks = finder.blocksOf(source);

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

  const rewrites: Rewrite[] = [];
  for (const block of blocks) {
    const { placement } = block;
    if (placement.kind === "unsupported") {
      diagnostics.push({
        code: TS9229.code,
        start: block.start,
        length: block.label.length,
        message: `'${block.label}:' cannot be used as a value here: ${placement.why}. Assign it to a \`const\` first.`,
        severity: "error",
      });
    } else {
      const tag = labelValueTag(rewrites.length, placement.kind === "wrap");
      rewrites.push({ block, placement, tag });
    }
  }

  const sites = blocks.map(({ label, start }) => ({ label, start, length: label.length }));

  if (rewrites.length === 0) {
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
  const ordered = [...rewrites].sort((a, b) => b.block.start - a.block.start);
  for (const { block, placement, tag } of ordered) {
    const { start, end } = block;
    // A separator before the follow-up statement unless the block already ends
    // one. A `}` alone doesn't say so: `yield: () => { … }` ends in one too.
    const sep = block.endsStatement ? "" : ";";
    switch (placement.kind) {
      case "block-return":
        if (placement.start < start) {
          // `return COMP;` — the `;` closing the return goes inside the block.
          s.overwrite(placement.start, start, "{ ");
          const semi = source.slice(end).match(/^[ \t]*;/);
          s.appendRight(end + (semi ? semi[0].length : 0), `${sep} return ${tag}; }`);
        } else {
          s.prependLeft(start, "{ ");
          s.appendRight(end, `${sep} return ${tag}; }`);
        }
        break;
      case "hoist": {
        s.overwrite(placement.start, start, placement.lead);
        // Close the moved declaration unless the source already does (`;`)
        // or continues it (`, other = …`).
        const after = source.slice(end).match(NEXT_SEPARATOR)?.[1];
        s.appendRight(end, `${sep} ${placement.prefix}${tag}${after ? "" : ";"}`);
        break;
      }
      case "wrap":
        s.prependLeft(start, placement.async ? "(await (async () => { " : "(() => { ");
        s.appendRight(end, `${sep} return ${tag}; })()${placement.async ? ")" : ""}`);
        break;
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
        ? finder.parse(source)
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

/** A labeled block used as a value. Offsets are in the text it was found in. */
interface LabeledBlock {
  /** Offset of its label. */
  start: number;
  /** End offset of the last labeled block / continuation. */
  end: number;
  /** The main label's name. */
  label: string;
  /** Whether the text up to `end` already ends a statement (it is a block). */
  endsStatement: boolean;
  /** Offset of the bare `return` on the line before it, if that is what returns it. */
  bareReturn?: number;
  /** What the block does that an arrow around it would change. */
  effects: BlockEffects;
  /** The blocks used as values inside it. */
  inner: PlacedBlock[];
}

interface BlockEffects {
  awaits: boolean;
  yields: boolean;
  /** `return`, or a `break`/`continue` whose target is outside the block. */
  jumps: boolean;
}

type Placement =
  /** `=> COMP` / `return COMP` → `{ COMP; return __tag; }` (from `start`). */
  | { kind: "block-return"; start: number }
  /**
   * `<prefix>COMP` → `COMP; <prefix>__tag` (`export default `, `const r = `).
   * `lead` is what to leave before the block (it ends the declarators before it).
   */
  | { kind: "hoist"; start: number; prefix: string; lead: string }
  /** `COMP` → `(() => { COMP; return __tag; })()`, in place. */
  | { kind: "wrap"; async: boolean }
  | { kind: "unsupported"; why: string };

type PlacedBlock = LabeledBlock & { placement: Placement };

interface Rewrite {
  block: PlacedBlock;
  placement: Placement;
  tag: string;
}

/**
 * How much text to parse with a block or statement at first. The whole rest
 * of the file would do, but then a file with many blocks costs the square of
 * its length.
 */
const FIRST_WINDOW = 2_000;

/** Whitespace and comments, one way to match each (no backtracking through runs of them). */
const TRIVIA = String.raw`(?:\s|\/\/[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*`;

/** Finds the labeled blocks of `syntax` that are used as values. */
class BlockFinder {
  /** One of the labels on a `{`: a text test, to parse only what may have a block. */
  private readonly label: RegExp;

  constructor(
    private readonly fileName: string,
    private readonly syntax: LabelExpressionSyntax
  ) {
    const names = [...syntax.keys()].map((name) => name.replace(/\$/g, "\\$&"));
    this.label = new RegExp(
      String.raw`(?<![\p{ID_Continue}$])(?:${names.join("|")})${TRIVIA}:${TRIVIA}\{`,
      "gu"
    );
  }

  parse(text: string): ts.SourceFile {
    return ts.createSourceFile(
      this.fileName,
      text,
      ts.ScriptTarget.Latest,
      /*setParentNodes*/ true
    );
  }

  private mayHaveBlock(text: string, from: number): boolean {
    this.label.lastIndex = from;
    return this.label.test(text);
  }

  /** Every block of `source`, outer before inner, with its place. */
  blocksOf(source: string): PlacedBlock[] {
    const placed: PlacedBlock[] = [];
    let text = source;
    let base = 0;
    // The whole file first: most files that get here have no block to rewrite.
    let size = source.length;
    let pending: LabeledBlock[] = [];
    while (base < text.length && (pending.length > 0 || this.mayHaveBlock(text, base))) {
      const rest = text.slice(base);
      const sf = this.parse(rest.slice(0, size));
      // Top-level statements the window may cut short wait for a larger one.
      const complete = sf.statements.filter((stmt) => fitsWindow(rest, size, stmt.end));
      const limit = size >= rest.length ? rest.length : complete.at(-1)?.end;
      if (limit === undefined) {
        size *= 2;
        continue;
      }
      const block = this.firstBlock(rest, sf, -1, limit);
      if (!block) {
        placed.push(...placeBlocks(pending, sf, rest).map((b) => shifted(b, base)));
        pending = [];
        base += limit;
        size = FIRST_WINDOW;
        continue;
      }
      // Mask it, and parse again from the statement it is in: everything
      // before that statement is clean and has no block.
      text = text.slice(0, base) + maskBlock(rest, block);
      const from = block.bareReturn ?? block.start;
      const statement = sf.statements.find((stmt) => stmt.pos <= from && from < stmt.end);
      const skip = statement?.pos ?? 0;
      const done = pending.filter((b) => b.start < skip);
      placed.push(...placeBlocks(done, sf, rest).map((b) => shifted(b, base)));
      pending = [...pending.filter((b) => b.start >= skip), block].map((b) => shifted(b, -skip));
      base += skip;
      size = FIRST_WINDOW;
    }
    return placed.flatMap(withInner);
  }

  /** The first labeled block used as a value in `sf` that starts in (`from`, `to`). */
  private firstBlock(
    text: string,
    sf: ts.SourceFile,
    from: number,
    to: number
  ): LabeledBlock | undefined {
    const visit = (node: ts.Node): LabeledBlock | undefined => {
      if (node.pos >= to || node.end <= from) return undefined;
      const label = valuePositionOf(node);
      if (label && this.syntax.has(label.text)) {
        const start = label.getStart(sf);
        const block = start > from && start < to ? this.blockAtLabel(text, sf, label) : undefined;
        if (block) return block;
      }
      if (isTypeNode(node)) return undefined;
      return ts.forEachChild(node, visit);
    };
    return visit(sf);
  }

  /**
   * The labeled block that starts at `label`, unless it is valid TypeScript
   * that only looks like one: `c ? () => sum : { a: 1 }`, `case () => sum: { … }`.
   */
  private blockAtLabel(
    text: string,
    sf: ts.SourceFile,
    label: ts.Identifier
  ): LabeledBlock | undefined {
    const start = label.getStart(sf);
    const { parent } = label;
    if (ts.isLabeledStatement(parent)) {
      const block = this.parseBlock(text, start, /*endAtComma*/ false);
      return block && { ...block, bareReturn: bareReturnBefore(parent)!.getStart(sf) };
    }
    const colon = tokenAt(text, label.end);
    if (colon.kind !== ts.SyntaxKind.ColonToken) return undefined;

    // The colons that conditionals and `case`s around it own. The recovered parse
    // of a real block gives one the label's colon too, but where a bracket is
    // still open there (`c ? (() => sum: {…})() : 3`), with an error at the colon.
    let conditional = false;
    const owned = new Set<number>();
    const openBracket = hasParseErrorAt(sf, colon.start);
    for (let n: ts.Node = label; n.parent; n = n.parent) {
      if (ts.isParameter(n)) break; // `(sum: {…})`, recovered as an arrow's parameter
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
    // Where a comma ends the expression around the block, it ends the block's.
    const block = this.parseBlock(text, start, !ts.isReturnStatement(parent));
    if (block && conditional) {
      // `c ? () => sum : { … }` is a plain conditional unless the block is
      // followed by the `:` the conditional still needs.
      const next = tokenAt(text, block.end);
      if (next.kind !== ts.SyntaxKind.ColonToken || owned.has(next.start)) return undefined;
    }
    return block;
  }

  /**
   * Parse the labeled block that starts at `labelStart` the way it parses in
   * STATEMENT position — i.e. parse `text.slice(labelStart)` on its own, where
   * `let: { … }` is a real LabeledStatement and the continuation
   * (`yield: { … }` or `yield: <expr>`) is its sibling. Undefined when the text
   * there is not a block of `syntax` (e.g. a genuine variable named `par`).
   *
   * Blocks used as values inside it break that parse in turn (`yield: () =>
   * let: { … } yield: y`), so each is masked and the text parsed again.
   *
   * `endAtComma`: the block stands where a comma ends the expression (an arrow's
   * body, an initializer, an argument), so `yield: <expr>` stops at its first
   * top-level comma: in `later(() => let: {…} yield: f(x), 1000)`, `1000` is
   * `later`'s.
   */
  private parseBlock(
    text: string,
    labelStart: number,
    endAtComma: boolean
  ): LabeledBlock | undefined {
    let rest = text.slice(labelStart);
    let size = FIRST_WINDOW;
    const inner: LabeledBlock[] = [];
    while (true) {
      const sf = this.parse(rest.slice(0, size));
      const [main, next] = sf.statements;
      if (
        !main ||
        !ts.isLabeledStatement(main) ||
        !ts.isBlock(main.statement) ||
        main.getStart(sf) !== 0
      ) {
        return undefined;
      }
      const continuations = this.syntax.get(main.label.text);
      if (!continuations) return undefined;
      const continuation =
        next && ts.isLabeledStatement(next) && continuations.has(next.label.text)
          ? next
          : undefined;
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
      const found = this.firstBlock(rest, sf, 0, end);
      if (found) {
        inner.push(found);
        rest = maskBlock(rest, found);
        continue;
      }
      const effects: BlockEffects = { awaits: false, yields: false, jumps: false };
      for (const stmt of continuation ? [main, continuation] : [main]) {
        addEffects(stmt.statement, effects, inner, sf);
      }
      return {
        start: labelStart,
        end: labelStart + end,
        label: main.label.text,
        endsStatement: ts.isBlock(last.statement),
        effects,
        inner: placeBlocks(inner, sf, rest).map((b) => shifted(b, labelStart)),
      };
    }
  }
}

/** `block` and the blocks in it, moved by `by`. */
function shifted<T extends LabeledBlock>(block: T, by: number): T {
  if (by === 0) return block;
  const moved: T = { ...block, start: block.start + by, end: block.end + by };
  if (moved.bareReturn !== undefined) moved.bareReturn += by;
  if ("placement" in moved) {
    const placement = moved.placement as Placement;
    if ("start" in placement) {
      (moved as unknown as PlacedBlock).placement = { ...placement, start: placement.start + by };
    }
  }
  moved.inner = block.inner.map((b) => shifted(b, by));
  return moved;
}

function withInner(block: PlacedBlock): PlacedBlock[] {
  return [block, ...block.inner.flatMap(withInner)];
}

/**
 * The name that `node` has where a value is expected and `name: {` can't be
 * valid TypeScript, so that a colon and `{` after it make it a labeled block.
 * Decided from the recovered parse, where the block's label is such a name.
 */
function valuePositionOf(node: ts.Node): ts.Identifier | undefined {
  // `return` on the line before the block.
  if (ts.isLabeledStatement(node)) return bareReturnBefore(node) ? node.label : undefined;
  // `(sum: { … })` parses as the parameters of an arrow function, whose `=>`
  // is then missing.
  if (
    ts.isArrowFunction(node) &&
    node.equalsGreaterThanToken.pos === node.equalsGreaterThanToken.end
  ) {
    const name = node.parameters[0]?.name;
    if (name && ts.isIdentifier(name)) return name;
  }
  if (!ts.isIdentifier(node) || !node.parent) return undefined;
  const { parent } = node;
  switch (parent.kind) {
    case ts.SyntaxKind.ArrowFunction:
      return (parent as ts.ArrowFunction).body === node ? node : undefined;
    case ts.SyntaxKind.VariableDeclaration:
    case ts.SyntaxKind.PropertyAssignment:
      return (parent as ts.VariableDeclaration | ts.PropertyAssignment).initializer === node
        ? node
        : undefined;
    case ts.SyntaxKind.ExportAssignment:
      return (parent as ts.ExportAssignment).isExportEquals ? undefined : node;
    case ts.SyntaxKind.BinaryExpression:
      return (parent as ts.BinaryExpression).right === node ? node : undefined;
    case ts.SyntaxKind.CallExpression:
    case ts.SyntaxKind.NewExpression:
      return (parent as ts.CallExpression | ts.NewExpression).expression === node
        ? undefined
        : node;
    case ts.SyntaxKind.ElementAccessExpression:
      return (parent as ts.ElementAccessExpression).argumentExpression === node ? node : undefined;
    case ts.SyntaxKind.ForOfStatement:
    case ts.SyntaxKind.ForInStatement:
    case ts.SyntaxKind.IfStatement:
    case ts.SyntaxKind.WhileStatement:
    case ts.SyntaxKind.DoStatement:
    case ts.SyntaxKind.SwitchStatement:
      return (parent as ts.IfStatement).expression === node ? node : undefined;
    case ts.SyntaxKind.ReturnStatement:
    case ts.SyntaxKind.ThrowStatement:
    case ts.SyntaxKind.ArrayLiteralExpression:
    case ts.SyntaxKind.SpreadElement:
    case ts.SyntaxKind.SpreadAssignment:
    case ts.SyntaxKind.PrefixUnaryExpression:
    case ts.SyntaxKind.AwaitExpression:
    case ts.SyntaxKind.YieldExpression:
    case ts.SyntaxKind.TypeOfExpression:
    case ts.SyntaxKind.VoidExpression:
    case ts.SyntaxKind.ParenthesizedExpression:
    case ts.SyntaxKind.TemplateSpan:
    case ts.SyntaxKind.JsxExpression:
    case ts.SyntaxKind.JsxSpreadAttribute:
      return node;
    default:
      return undefined;
  }
}

/** The bare `return` (its line ended there) that `stmt` directly follows. */
function bareReturnBefore(stmt: ts.Statement): ts.ReturnStatement | undefined {
  const { parent } = stmt;
  if (!isStatementList(parent)) return undefined;
  const previous = parent.statements[parent.statements.indexOf(stmt) - 1];
  return previous && ts.isReturnStatement(previous) && !previous.expression ? previous : undefined;
}

/** Where statements can be added next to one another (not a `case`: labels don't expand there). */
function isStatementList(
  node: ts.Node | undefined
): node is ts.Block | ts.SourceFile | ts.ModuleBlock {
  return !!node && (ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node));
}

/**
 * `text` with a block replaced by one name of the same length, so positions
 * hold. A `(`, `[`, template, `/` or `<` on the line after the block starts a
 * new statement: in code without semicolons it is more likely one than a call
 * or an index of the block's value.
 */
function maskBlock(text: string, block: LabeledBlock): string {
  const length = block.end - block.start;
  const next = tokenAt(text, block.end);
  const endsHere =
    block.endsStatement &&
    text.slice(block.end, next.start).includes("\n") &&
    STARTS_STATEMENT.has(next.kind);
  const name = endsHere ? "_".repeat(length - 1) + ";" : "_".repeat(length);
  return text.slice(0, block.start) + name + text.slice(block.end);
}

const STARTS_STATEMENT: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.OpenParenToken,
  ts.SyntaxKind.OpenBracketToken,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.LessThanToken,
]);

/**
 * Where each of `blocks` stands, read from `sf`: the parse of `text` with all
 * of them masked.
 */
function placeBlocks(
  blocks: readonly LabeledBlock[],
  sf: ts.SourceFile,
  text: string
): PlacedBlock[] {
  return blocks.map((block) => ({ ...block, placement: placementOf(block, blocks, sf, text) }));
}

function placementOf(
  block: LabeledBlock,
  blocks: readonly LabeledBlock[],
  sf: ts.SourceFile,
  text: string
): Placement {
  const node = nameAt(sf, block.start);
  const parent = node?.parent;
  if (block.bareReturn !== undefined) {
    return parent && ts.isExpressionStatement(parent)
      ? { kind: "block-return", start: block.bareReturn }
      : { kind: "unsupported", why: "it is an operand, on the line after its `return`" };
  }
  if (parent && ts.isArrowFunction(parent)) return { kind: "block-return", start: block.start };
  if (parent && ts.isReturnStatement(parent)) {
    return { kind: "block-return", start: parent.getStart(sf) };
  }
  if (parent && ts.isExportAssignment(parent)) {
    return {
      kind: "hoist",
      start: parent.getStart(sf),
      prefix: "export default ",
      lead: "",
    };
  }
  // A later declarator (`const a = f(), r = let: {...}`) splits the statement
  // there, so `f()` still runs first.
  const statement = parent && ts.isVariableDeclaration(parent) ? parent.parent.parent : undefined;
  if (statement && ts.isVariableStatement(statement) && isStatementList(statement.parent)) {
    const decls = statement.declarationList.declarations;
    const index = decls.indexOf(parent as ts.VariableDeclaration);
    const declStart = decls[index].getStart(sf);
    const start = index === 0 ? statement.getStart(sf) : decls[index - 1].end;
    // Not when the text to move has a block itself (`const { a = () => sum: {…} } = sum: {…}`).
    if (!blocks.some((other) => other.start >= start && other.start < block.start)) {
      return {
        kind: "hoist",
        start,
        prefix:
          text.slice(statement.getStart(sf), decls[0].getStart(sf)) +
          text.slice(declStart, block.start),
        lead: index === 0 ? "" : "; ",
      };
    }
  }
  if (block.effects.yields) {
    return { kind: "unsupported", why: "it contains a `yield`, which only its generator can run" };
  }
  if (block.effects.jumps) {
    return {
      kind: "unsupported",
      why: "it contains a `return`, `break` or `continue` that leaves the block",
    };
  }
  return { kind: "wrap", async: block.effects.awaits };
}

/** The name that starts at `position`. */
function nameAt(sf: ts.SourceFile, position: number): ts.Identifier | undefined {
  const visit = (node: ts.Node): ts.Identifier | undefined => {
    if (position < node.pos || position >= node.end) return undefined;
    if (ts.isIdentifier(node) && node.getStart(sf) === position) return node;
    return ts.forEachChild(node, visit);
  };
  return visit(sf);
}

/**
 * Add to `effects` what `body` does outside nested functions. The text is
 * parsed as a script, where `await` and `yield` are names. `inner` are the
 * blocks masked in it; what they do counts too.
 */
function addEffects(
  body: ts.Statement,
  effects: BlockEffects,
  inner: readonly LabeledBlock[],
  sf: ts.SourceFile
): void {
  const visit = (node: ts.Node, breaks: boolean, continues: boolean, labels: string[]): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || isTypeNode(node)) return;
    if (ts.isIdentifier(node)) {
      const { parent } = node;
      const isValue =
        !(ts.isPropertyAccessExpression(parent) && parent.name === node) &&
        !(ts.isPropertyAssignment(parent) && parent.name === node) &&
        !ts.isLabeledStatement(parent);
      if (isValue && node.text === "await") effects.awaits = true;
      if (isValue && node.text === "yield") effects.yields = true;
      const start = node.getStart(sf);
      const masked = inner.find((block) => block.start === start);
      if (masked) {
        effects.awaits ||= masked.effects.awaits;
        effects.yields ||= masked.effects.yields;
        effects.jumps ||= masked.effects.jumps;
        if (masked.bareReturn !== undefined) effects.jumps = true;
      }
    } else if (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier)) {
      effects.awaits = true;
    } else if (ts.isYieldExpression(node)) {
      effects.yields = true;
    } else if (ts.isReturnStatement(node)) {
      effects.jumps = true;
    } else if (ts.isBreakStatement(node)) {
      if (node.label ? !labels.includes(node.label.text) : !breaks) effects.jumps = true;
    } else if (ts.isContinueStatement(node)) {
      if (node.label ? !labels.includes(node.label.text) : !continues) effects.jumps = true;
    }
    const loop = ts.isIterationStatement(node, /*lookInLabeledStatements*/ false);
    const inBreaks = breaks || loop || ts.isSwitchStatement(node);
    const inLabels = ts.isLabeledStatement(node) ? [...labels, node.label.text] : labels;
    ts.forEachChild(node, (child) => visit(child, inBreaks, continues || loop, inLabels));
  };
  visit(body, false, false, []);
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
 * Whether a parse of the first `size` characters of `text` shows what ends at
 * `end` as a parse of all of it would: the token after it is well inside.
 */
function fitsWindow(text: string, size: number, end: number): boolean {
  return size >= text.length || tokenAt(text, end).start + 200 < size;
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
