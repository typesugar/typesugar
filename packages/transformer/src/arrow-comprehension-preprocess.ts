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
 * is masked by a name of the same length and the text parsed again, until it is
 * clean; where each block stands is then read from that clean parse
 * (placeBlocks).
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
          // `return COMP;` — the `;` closing the return goes inside the block. The
          // `return` is moved, so that an error on it is where it was, and not past
          // the `;`: another statement with a block can start there.
          const semi = source.slice(end).match(/^[ \t]*;/);
          const afterReturn = placement.start + "return".length;
          s.move(placement.start, afterReturn, end);
          s.prependRight(afterReturn, "{");
          s.prependRight(placement.start, `${sep} `);
          s.appendLeft(afterReturn, ` ${tag}${semi ? "" : "; }"}`);
          if (semi) s.appendLeft(end + semi[0].length, " }");
        } else {
          s.prependLeft(start, "{ ");
          s.appendLeft(end, `${sep} return ${tag}; }`);
        }
        break;
      case "hoist": {
        // The text that the block is the value of goes after it; a directive
        // between the two (`@ts-expect-error`) stays, to keep its line. It is
        // moved, not written again, so that an error on it is where it was.
        if (placement.comma !== undefined) {
          s.overwrite(placement.comma, placement.comma + 1, ";");
        }
        s.move(placement.start, placement.valueStart, end);
        s.prependRight(placement.start, `${sep} ${placement.keywords ?? ""}`);
        // Close the moved declaration unless the source already does (`;`)
        // or continues it (`, other = …`).
        const after = source.slice(end).match(NEXT_SEPARATOR)?.[1];
        s.appendLeft(placement.valueStart, `${placement.gap}${tag}${after ? "" : ";"}`);
        break;
      }
      case "wrap":
        s.prependLeft(start, placement.async ? "(await (async () => { " : "(() => { ");
        s.appendLeft(
          end,
          `${sep} return ${tag}; })()${placement.async ? ")" : ""}${block.endsLine ? ";" : ""}`
        );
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
  /**
   * The next line starts a new statement, though it could go on with this one:
   * a `(`, `[`, template, `/` or `<`, outside brackets. In code without
   * semicolons it is more likely one than a call or an index of the block's value.
   */
  endsLine: boolean;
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
  /** Has a `return`. */
  returns: boolean;
  /** Has a `break` or a `continue` without a label, of a loop or switch around the block. */
  breaks: boolean;
  continues: boolean;
  /** The labels outside the block that a `break` or `continue` in it names. */
  labels: string[];
}

type Placement =
  /** `=> COMP` / `return COMP` → `{ COMP; return __tag; }` (from `start`). */
  | { kind: "block-return"; start: number }
  /**
   * `<prefix>COMP` → `COMP; <prefix>__tag` (`export default `, `const r = `).
   * The prefix is the text from `start` to `valueStart`, and `gap` goes after it:
   * a space where a directive stood. For a declarator after another one, `comma`
   * is what stands between them, and `keywords` the declaration's (`const `).
   */
  | {
      kind: "hoist";
      start: number;
      valueStart: number;
      gap: "" | " ";
      comma?: number;
      keywords?: string;
    }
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
 * How much text to parse with a block at first. The whole rest of the file
 * would do, but then a file with many blocks costs the square of its length.
 */
const FIRST_WINDOW = 2_000;

/** A comment or a quoted string, by text alone. */
const COMMENT_OR_STRING =
  /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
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

  /** `sf` with `block` masked, as {@link maskBlock} masks its text; parses only what changed. */
  private masked(sf: ts.SourceFile, block: LabeledBlock): ts.SourceFile {
    const span = ts.createTextSpan(block.start, block.end - block.start);
    const change = ts.createTextChangeRange(span, span.length);
    return ts.updateSourceFile(sf, maskBlock(sf.text, block), change);
  }

  /** Every block of `source`, outer before inner, with its place. */
  blocksOf(source: string): PlacedBlock[] {
    if (source.search(this.label) < 0) return [];
    const guess = this.guessBlocks(source);
    return this.completed(guess.blocks, guess.sf) ?? this.completed([], this.parse(source))!;
  }

  /**
   * `blocks`, all masked in `sf`, and those they miss, found one at a time: the
   * recovered parse is right up to the first block. Undefined if a missed one
   * comes before or around one of `blocks`: that one was then judged in a parse
   * the missed one had broken.
   */
  private completed(blocks: readonly LabeledBlock[], sf: ts.SourceFile): PlacedBlock[] | undefined {
    const found: LabeledBlock[] = [];
    while (true) {
      const block = this.firstBlock(sf.text, sf, found.at(-1)?.start ?? -1, sf.text.length);
      if (!block) break;
      if (blocks.some((b) => b.end > block.start)) return undefined;
      found.push(block);
      sf = this.masked(sf, block);
    }
    const all = [...blocks, ...found].sort((a, b) => a.start - b.start);
    return placeBlocks(all, sf).flatMap(withInner);
  }

  /**
   * Most blocks of `source`, at the cost of a few parses in all, where
   * `completed` alone needs one per block. Takes every label on a `{` for a
   * block, masks them all, and drops those whose name then isn't where a value
   * is (an object key, a parameter, a statement's own label), until none is.
   */
  private guessBlocks(source: string): { blocks: LabeledBlock[]; sf: ts.SourceFile } {
    // Not in a comment or a string: `// see sum: { …` would be a block up to
    // the end of the file. Where COMMENT_OR_STRING misreads the text (a quote in
    // a template or a regular expression), `completed` finds the block.
    const skipped = [...source.matchAll(COMMENT_OR_STRING)];
    let next = 0;
    const starts = [...source.matchAll(this.label)]
      .map((match) => match.index)
      .filter((start) => {
        while (next < skipped.length && skipped[next].index + skipped[next][0].length <= start) {
          next++;
        }
        return next === skipped.length || start < skipped[next].index;
      });
    const parsed = new Map<number, LabeledBlock | undefined>();
    for (let round = 0; round < 8; round++) {
      const blocks: LabeledBlock[] = [];
      const pieces: string[] = [];
      let end = 0;
      for (const start of starts) {
        if (start < end) continue; // in the block before it
        if (!parsed.has(start)) parsed.set(start, this.parseBlock(source, start, true));
        const block = parsed.get(start);
        if (!block) continue;
        pieces.push(source.slice(end, start), maskOf(block));
        blocks.push(block);
        end = block.end;
      }
      const sf = this.parse(pieces.join("") + source.slice(end));
      let changed = false;
      for (const block of blocks) {
        const name = nameAt(sf, block.start);
        if (!name || !isValue(name, sf)) {
          parsed.set(block.start, undefined);
          changed = true;
          continue;
        }
        const statement = name.parent;
        const bareReturn = ts.isExpressionStatement(statement)
          ? bareReturnBefore(statement, sf)?.getStart(sf)
          : undefined;
        const endsLine = !isInBrackets(name) && startsStatementAfter(source, block);
        const whole =
          ts.isReturnStatement(name.parent) || bareReturn !== undefined
            ? (this.parseBlock(source, block.start, false) ?? block)
            : block;
        if (
          whole.end !== block.end ||
          endsLine !== block.endsLine ||
          bareReturn !== block.bareReturn
        ) {
          parsed.set(block.start, { ...whole, endsLine, bareReturn });
          changed = true;
        }
      }
      if (!changed) return { blocks, sf };
    }
    return { blocks: [], sf: this.parse(source) };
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
      const label = valuePositionOf(node, sf);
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
      if (!block) return undefined;
      const endsLine = startsStatementAfter(text, block);
      return { ...block, endsLine, bareReturn: bareReturnBefore(parent, sf)!.getStart(sf) };
    }
    const colon = tokenAt(text, label.end);
    if (colon.kind !== ts.SyntaxKind.ColonToken) return undefined;

    // The colons that conditionals and `case`s around it own. The recovered parse
    // of a real block gives one the label's colon too, but where a bracket is
    // still open there (`c ? (() => sum: {…})() : 3`), with an error at the colon.
    let conditional = false;
    const owned = new Set<number>();
    const openBracket = parseErrorsOf(sf).includes(colon.start);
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
    if (block && !isInBrackets(label)) block.endsLine = startsStatementAfter(text, block);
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
    const rest = text.slice(labelStart);
    let size = FIRST_WINDOW;
    let sf = this.parse(rest.slice(0, size));
    const inner: LabeledBlock[] = [];
    const enlarge = () => {
      sf = this.parse(sf.text + rest.slice(size, 2 * size));
      size *= 2;
    };
    while (true) {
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
      // Directly after it: the parser skips a stray `,` or `)`, and what comes
      // after that isn't the block's (`{ k: sum: { … }, scaled: { … } }`).
      const continuation =
        next &&
        ts.isLabeledStatement(next) &&
        continuations.has(next.label.text) &&
        tokenAt(sf.text, main.end).start === next.getStart(sf)
          ? next
          : undefined;
      const last = continuation ?? main;
      if (!fitsWindow(rest, size, last.end)) {
        enlarge();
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
      // `rest` for what follows a block near the end of the window; the blocks
      // masked so far are all before the one looked for.
      const found = this.firstBlock(sf.text + rest.slice(size), sf, inner.at(-1)?.start ?? 0, end);
      if (found) {
        // The recovered parse can close this block too early, with an inner one
        // that goes on past the window.
        if (found.end > sf.text.length) {
          enlarge();
          continue;
        }
        inner.push(found);
        sf = this.masked(sf, found);
        continue;
      }
      const effects: BlockEffects = {
        awaits: false,
        yields: false,
        returns: false,
        breaks: false,
        continues: false,
        labels: [],
      };
      for (const stmt of continuation ? [main, continuation] : [main]) {
        addEffects(stmt.statement, effects, inner, sf);
      }
      return {
        start: labelStart,
        end: labelStart + end,
        label: main.label.text,
        endsStatement: ts.isBlock(last.statement),
        endsLine: false,
        effects,
        inner: placeBlocks(inner, sf).map((b) => shifted(b, labelStart)),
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
    if (placement.kind === "block-return") {
      (moved as unknown as PlacedBlock).placement = { ...placement, start: placement.start + by };
    } else if (placement.kind === "hoist") {
      (moved as unknown as PlacedBlock).placement = {
        ...placement,
        start: placement.start + by,
        valueStart: placement.valueStart + by,
        ...(placement.comma !== undefined && { comma: placement.comma + by }),
      };
    }
  }
  moved.inner = block.inner.map((b) => shifted(b, by));
  return moved;
}

/** `block` and the blocks in it, which stay as they are when it does. */
function withInner(block: PlacedBlock): PlacedBlock[] {
  if (block.placement.kind === "unsupported") return [block];
  return [block, ...block.inner.flatMap(withInner)];
}

/**
 * The name that `node` has where a value is expected and `name: {` can't be
 * valid TypeScript, so that a colon and `{` after it make it a labeled block.
 * Decided from the recovered parse, where the block's label is such a name.
 */
function valuePositionOf(node: ts.Node, sf: ts.SourceFile): ts.Identifier | undefined {
  // `return` on the line before the block.
  if (ts.isLabeledStatement(node)) return bareReturnBefore(node, sf) ? node.label : undefined;
  if (ts.isArrowFunction(node)) {
    const name = node.parameters[0]?.name;
    if (name && ts.isIdentifier(name) && !isRealArrow(node, sf)) return name;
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
    case ts.SyntaxKind.ComputedPropertyName:
    case ts.SyntaxKind.TemplateSpan:
    case ts.SyntaxKind.JsxExpression:
    case ts.SyntaxKind.JsxSpreadAttribute:
      return node;
    default:
      return undefined;
  }
}

/**
 * Whether `arrow`, whose first parameter may be a block's label, is one the
 * user wrote. `(sum: { … })` parses as the parameters of an arrow function. Its
 * `=>` is then missing, or it is a later one, taken after an error in what
 * would be the parameter's type, or it leaves a conditional without its `:`
 * (`c ? (sum: { … }) : (x) => x`).
 */
function isRealArrow(arrow: ts.ArrowFunction, sf: ts.SourceFile): boolean {
  if (isMissing(arrow.equalsGreaterThanToken)) return false;
  const { parent } = arrow;
  if (ts.isConditionalExpression(parent) && parent.whenTrue === arrow) {
    if (isMissing(parent.colonToken)) return false;
  }
  const { type } = arrow.parameters[0];
  if (!type) return true;
  const after = tokenAt(sf.text, type.end).start;
  return !parseErrorsOf(sf).some((at) => at >= type.pos && at <= after);
}

/** Whether the parser made `token` up, for one that isn't there. */
const isMissing = (token: ts.Node) => token.pos === token.end;

/** The bare `return` (no `;`: its line ended there) that `stmt` directly follows. */
function bareReturnBefore(stmt: ts.Statement, sf: ts.SourceFile): ts.ReturnStatement | undefined {
  const { parent } = stmt;
  if (!isStatementList(parent)) return undefined;
  const previous = parent.statements[parent.statements.indexOf(stmt) - 1];
  return previous && ts.isReturnStatement(previous) && previous.getText(sf) === "return"
    ? previous
    : undefined;
}

/** Whether `node` is inside brackets that its statement opened, where a line's end ends nothing. */
function isInBrackets(node: ts.Node): boolean {
  for (let n = node; n.parent && !ts.isBlock(n.parent); n = n.parent) {
    const { parent } = n;
    if (ts.isExpressionStatement(parent) || ts.isVariableStatement(parent)) return false;
    if (ts.isReturnStatement(parent) || ts.isThrowStatement(parent)) return false;
    if (ts.isExportAssignment(parent) || ts.isPropertyDeclaration(parent)) return false;
    if (
      ts.isParameter(parent) ||
      ts.isParenthesizedExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isComputedPropertyName(parent) ||
      ts.isTemplateSpan(parent) ||
      ts.isJsxExpression(parent) ||
      ts.isJsxSpreadAttribute(parent) ||
      ts.isStatement(parent) ||
      ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression !== n) ||
      (ts.isElementAccessExpression(parent) && parent.expression !== n)
    ) {
      return true;
    }
  }
  return false;
}

/** Whether the line after `block` starts with something that could also go on with it. */
function startsStatementAfter(text: string, block: LabeledBlock): boolean {
  if (!block.endsStatement) return false;
  const next = tokenAt(text, block.end);
  return text.slice(block.end, next.start).includes("\n") && STARTS_STATEMENT.has(next.kind);
}

/** Where statements can be added next to one another (not a `case`: labels don't expand there). */
function isStatementList(
  node: ts.Node | undefined
): node is ts.Block | ts.SourceFile | ts.ModuleBlock {
  return !!node && (ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node));
}

/** What stands for a block in the text while the rest is parsed: a name of its length. */
function maskOf(block: LabeledBlock): string {
  const length = block.end - block.start;
  return block.endsLine ? "_".repeat(length - 1) + ";" : "_".repeat(length);
}

function maskBlock(text: string, block: LabeledBlock): string {
  return text.slice(0, block.start) + maskOf(block) + text.slice(block.end);
}

/**
 * Whether `mask`, which stands for a label and its block, is a value, and the
 * colon was the label's: without it, no conditional or `case` around it is
 * short of one (`c ? () => sum : { a: 1 }`).
 */
function isValue(mask: ts.Identifier, sf: ts.SourceFile): boolean {
  if (ts.isExpressionStatement(mask.parent)) return !!bareReturnBefore(mask.parent, sf);
  if (valuePositionOf(mask, sf) !== mask) return false;
  let conditional = false;
  for (let n: ts.Node = mask; n.parent; n = n.parent) {
    const { parent } = n;
    if (ts.isConditionalExpression(parent)) {
      if (isMissing(parent.colonToken)) return false;
      conditional = true;
    }
    if (ts.isCaseClause(parent) && parent.expression === n) {
      // With a conditional in it, a later label's colon can stand in for the
      // one masked: left to the search one block at a time.
      return !conditional && tokenAt(sf.text, n.end).kind === ts.SyntaxKind.ColonToken;
    }
  }
  return true;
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
 * Where each of `blocks` stands, read from `sf`: the parse with all of them
 * masked.
 */
function placeBlocks(blocks: readonly LabeledBlock[], sf: ts.SourceFile): PlacedBlock[] {
  return blocks.map((block) => ({ ...block, placement: placementOf(block, blocks, sf) }));
}

function placementOf(
  block: LabeledBlock,
  blocks: readonly LabeledBlock[],
  sf: ts.SourceFile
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
  // A directive before the block stays there, for the line below it. Another
  // comment goes with the text before it (`= /* #__PURE__ */ let: …`).
  const hasDirective =
    node && /@ts-(expect-error|ignore)/.test(sf.text.slice(node.pos, block.start));
  const valueStart = hasDirective ? node.pos : block.start;
  const gap = hasDirective ? " " : "";
  if (parent && ts.isExportAssignment(parent)) {
    return { kind: "hoist", start: parent.getStart(sf), valueStart, gap };
  }
  // A later declarator (`const a = f(), r = let: {...}`) splits the statement
  // there, so `f()` still runs first.
  const statement = parent && ts.isVariableDeclaration(parent) ? parent.parent.parent : undefined;
  if (statement && ts.isVariableStatement(statement) && isStatementList(statement.parent)) {
    const decls = statement.declarationList.declarations;
    const index = decls.indexOf(parent as ts.VariableDeclaration);
    const start = (index === 0 ? statement : decls[index]).getStart(sf);
    // Not when the text to move has a block itself (`const { a = () => sum: {…} } = sum: {…}`).
    if (!blocks.some((other) => other.start >= start && other.start < block.start)) {
      if (index === 0) return { kind: "hoist", start, valueStart, gap };
      const { kind, start: comma } = tokenAt(sf.text, decls[index - 1].end);
      if (kind === ts.SyntaxKind.CommaToken) {
        const keywords = wordsIn(sf.text.slice(statement.getStart(sf), decls[0].getStart(sf)));
        return { kind: "hoist", start, valueStart, gap, comma, keywords: `${keywords} ` };
      }
    }
  }
  if (block.effects.yields) {
    return { kind: "unsupported", why: "it contains a `yield`, which only its generator can run" };
  }
  const { returns, breaks, continues, labels } = block.effects;
  if (returns || breaks || continues || labels.length > 0) {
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
 * blocks masked in it; what they do counts too, where they do it.
 */
function addEffects(
  body: ts.Statement,
  effects: BlockEffects,
  inner: readonly LabeledBlock[],
  sf: ts.SourceFile
): void {
  interface Targets {
    break: boolean;
    continue: boolean;
    labels: readonly string[];
  }
  const jump = (kind: "break" | "continue", label: string | undefined, targets: Targets) => {
    if (label !== undefined) {
      if (!targets.labels.includes(label)) effects.labels.push(label);
    } else if (!targets[kind]) {
      effects[kind === "break" ? "breaks" : "continues"] = true;
    }
  };
  const visit = (node: ts.Node, targets: Targets): void => {
    if (isTypeNode(node)) return;
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) {
      // Runs later, but for what is evaluated with the definition.
      const now = ts.isClassLike(node)
        ? [...(node.heritageClauses ?? []), ...node.members.map((member) => member.name)]
        : [node.name];
      for (const n of now) {
        if (n && (ts.isHeritageClause(n) || ts.isComputedPropertyName(n))) visit(n, targets);
      }
      return;
    }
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
        const its = masked.effects;
        effects.awaits ||= its.awaits;
        effects.yields ||= its.yields;
        effects.returns ||= its.returns || masked.bareReturn !== undefined;
        if (its.breaks) jump("break", undefined, targets);
        if (its.continues) jump("continue", undefined, targets);
        for (const label of its.labels) jump("break", label, targets);
      }
    } else if (
      ts.isAwaitExpression(node) ||
      (ts.isForOfStatement(node) && node.awaitModifier) ||
      (ts.isVariableDeclarationList(node) &&
        (node.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing)
    ) {
      effects.awaits = true;
    } else if (ts.isYieldExpression(node)) {
      effects.yields = true;
    } else if (ts.isReturnStatement(node)) {
      effects.returns = true;
    } else if (ts.isBreakStatement(node)) {
      jump("break", node.label?.text, targets);
    } else if (ts.isContinueStatement(node)) {
      jump("continue", node.label?.text, targets);
    }
    const loop = ts.isIterationStatement(node, /*lookInLabeledStatements*/ false);
    const inside: Targets = {
      break: targets.break || loop || ts.isSwitchStatement(node),
      continue: targets.continue || loop,
      labels: ts.isLabeledStatement(node) ? [...targets.labels, node.label.text] : targets.labels,
    };
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(body, { break: false, continue: false, labels: [] });
}

/** Where the parser reported errors. */
function parseErrorsOf(sf: ts.SourceFile): number[] {
  // Internal to TypeScript, and there from the parse on.
  const { parseDiagnostics } = sf as unknown as {
    parseDiagnostics?: readonly { start?: number }[];
  };
  return parseDiagnostics?.flatMap((d) => (d.start === undefined ? [] : [d.start])) ?? [];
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

/** The tokens of `text` without the comments between them: `export const`. */
function wordsIn(text: string): string {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    /*skipTrivia*/ true,
    ts.LanguageVariant.Standard,
    text
  );
  const words: string[] = [];
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) words.push(scanner.getTokenText());
  return words.join(" ");
}

function isTypeNode(node: ts.Node): boolean {
  // Skip TypeNode subtrees — comprehensions don't appear in types, and scanning
  // inside type positions can mislead downstream logic.
  // `extends f(x)` counts as a type node, but holds an expression.
  if (ts.isExpressionWithTypeArguments(node)) return false;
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
