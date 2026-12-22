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

import * as ts from "typescript";
import MagicString from "magic-string";
import { labelValueTag, type RawSourceMap } from "@typesugar/core";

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

  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    /*setParentNodes*/ true
  );

  const rewrites: Rewrite[] = [];
  let tagCounter = 0;
  const nextTag = () => labelValueTag(tagCounter++);
  const isBrokenLabel = (node: ts.Node | undefined): node is ts.Identifier =>
    !!node && ts.isIdentifier(node) && syntax.has(node.text);
  // `yield:` can't be a label in a generator; the other continuations can,
  // except `return`, which is a reserved word everywhere.
  const continuations = new Set([...syntax.values()].flatMap((labels) => [...labels]));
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

    // TS9223: `yield:` inside a generator function collides with the `yield`
    // keyword, so it won't parse as a continuation label. Detect it here so
    // the user gets a targeted message pointing at `pure:` / `return:` — by
    // the time the macro runs, the `yield:` has already been dropped from
    // the AST (parsed as a bare `yield` expression).
    if (
      usesYield &&
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isMethodDeclaration(node)) &&
      node.asteriskToken !== undefined &&
      node.body
    ) {
      // The parsed body can end early when the comprehension's stray `}`
      // gets consumed as the generator's closing brace, so we scan from the
      // function's start to the real textual end of its body (via brace
      // balancing on the source), not `node.body.end`.
      for (const span of findYieldLabelsIn(source, node.body.getStart(sourceFile))) {
        // In a nested function `yield` is a label again.
        if (functionAround(sourceFile, span.start) === node) {
          diagnostics.push({
            code: 9223,
            start: span.start,
            length: span.length,
            message:
              "`yield:` cannot be used as a continuation label inside a generator function." +
              yieldHint,
            severity: "error",
          });
        }
      }
    }

    // Pattern A: arrow body is a bare label Identifier.
    //   (x) => let: {...} yield: {...}
    //   → (x) => { let: {...} yield: {...}; return __tag; }
    if (ts.isArrowFunction(node) && isBrokenLabel(node.body)) {
      const labelStart = node.body.getStart(sourceFile);
      const comp = parseLabeledBlockAt(source, labelStart, fileName, syntax, /*endAtComma*/ true);
      if (comp) {
        rewrites.push({
          kind: "block-return",
          start: labelStart,
          labelStart,
          comp,
          tag: nextTag(),
        });
      }
    }

    // Pattern C: `export default <Identifier LABEL>`
    //   → let: {...} yield: {...}; export default __tag;
    if (ts.isExportAssignment(node) && !node.isExportEquals && isBrokenLabel(node.expression)) {
      const labelStart = node.expression.getStart(sourceFile);
      const comp = parseLabeledBlockAt(source, labelStart, fileName, syntax, /*endAtComma*/ true);
      if (comp) {
        rewrites.push({
          kind: "hoist",
          start: node.getStart(sourceFile),
          labelStart,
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
    if (ts.isReturnStatement(node) && isBrokenLabel(node.expression)) {
      const labelStart = node.expression.getStart(sourceFile);
      const comp = parseLabeledBlockAt(source, labelStart, fileName, syntax);
      if (comp) {
        rewrites.push({
          kind: "block-return",
          start: node.getStart(sourceFile),
          labelStart,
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
    if (ts.isVariableStatement(node)) {
      const decls = node.declarationList.declarations;
      const index = decls.findIndex((d) => isBrokenLabel(d.initializer));
      const labelStart = index < 0 ? -1 : decls[index].initializer!.getStart(sourceFile);
      const comp =
        index < 0
          ? undefined
          : parseLabeledBlockAt(source, labelStart, fileName, syntax, /*endAtComma*/ true);
      if (comp) {
        const start = node.getStart(sourceFile);
        const declStart = decls[index].getStart(sourceFile);
        rewrites.push({
          kind: "hoist",
          start: index === 0 ? start : decls[index - 1].end,
          lead: index === 0 ? "" : "; ",
          labelStart,
          comp,
          tag: nextTag(),
          prefix:
            source.slice(start, decls[0].getStart(sourceFile)) +
            source.slice(declStart, labelStart),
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
              rewrites.push({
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

  const sites = rewrites.map((rw) => {
    const label = /^[A-Za-z_$][\w$]*/.exec(source.slice(rw.labelStart))?.[0] ?? "";
    return { label, start: rw.labelStart, length: label.length };
  });

  if (rewrites.length === 0) {
    return { source, changed: false, diagnostics, sites };
  }

  const s = new MagicString(source);

  // Every rewrite leaves the user's comprehension text untouched, in
  // STATEMENT position (where it parses cleanly), and follows it with a
  // statement that reads its value through the synthetic tag. The transformer
  // binds the macro's value to the tag (`const __tag = <value>;`) and collapses
  // `{ const __tag = E; return __tag; }` back into `=> E` / `return E`.
  for (const rw of rewrites) {
    const end = rw.comp.end;
    // A separator before the follow-up statement unless the comprehension
    // already ends a statement (`}` of a block, or `;`).
    const last = source[end - 1];
    const sep = last === "}" || last === ";" ? "" : ";";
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
        const after = source.slice(end).match(/^[ \t]*([;,])?/)?.[1];
        s.appendRight(end, `${sep} ${rw.prefix}${rw.tag}${after ? "" : ";"}`);
        break;
      }
    }
  }

  const rawMap = s.generateMap({ hires: true, source: fileName, includeContent: true });

  return {
    source: s.toString(),
    sourceMap: {
      version: 3,
      sources: rawMap.sources as string[],
      names: rawMap.names as string[],
      mappings: rawMap.mappings as string,
      sourcesContent: rawMap.sourcesContent as string[],
      file: rawMap.file as string | undefined,
    },
    changed: true,
    diagnostics,
    sites,
  };
}

/**
 * The `yield:` labels on a block in the braced body that opens at `openBrace`:
 * a `yield` that starts a statement (after `}` or `;`),
 * followed by `: {`. Tokens, not text, so a comment or string does not count,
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
    const [before, label, colon, brace] = recent;
    if (
      brace?.kind === ts.SyntaxKind.OpenBraceToken &&
      colon.kind === ts.SyntaxKind.ColonToken &&
      label.kind === ts.SyntaxKind.YieldKeyword &&
      (before.kind === ts.SyntaxKind.CloseBraceToken ||
        before.kind === ts.SyntaxKind.SemicolonToken)
    ) {
      hits.push({ start: label.start, length: "yield".length });
    }
  });
  return complete === -1 ? [] : hits;
}

/** The innermost function around `position`. */
function functionAround(sourceFile: ts.SourceFile, position: number): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    if (position < node.pos || position >= node.end) return;
    if (ts.isFunctionLike(node)) found = node;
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
  /** End offset (in the original source) of the last labeled block / continuation. */
  end: number;
  main: ts.LabeledStatement;
  continuation?: ts.LabeledStatement;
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

/**
 * Parse the labeled block that starts at `labelStart` the way it parses in
 * STATEMENT position — i.e. parse `source.slice(labelStart)` on its own, where
 * `let: { … }` is a real LabeledStatement and the continuation
 * (`yield: { … }` or `yield: <expr>`) is its sibling. Returns the span and the
 * clean AST, or undefined when the text there is not a block of `syntax` (e.g. a
 * genuine variable named `par`).
 *
 * `endAtComma`: the block stands where a comma ends the expression (an arrow's
 * body, an initializer), so `yield: <expr>` stops at its first top-level
 * comma: in `later(() => let: {…} yield: f(x), 1000)`, `1000` is `later`'s.
 */
function parseLabeledBlockAt(
  source: string,
  labelStart: number,
  fileName: string,
  syntax: LabelExpressionSyntax,
  endAtComma = false
): ParsedLabeledBlock | undefined {
  const sf = ts.createSourceFile(
    fileName,
    source.slice(labelStart),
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
  let end = (continuation ?? main).end;
  if (endAtComma && continuation && ts.isExpressionStatement(continuation.statement)) {
    let value = continuation.statement.expression;
    while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      value = value.left;
      end = value.end;
    }
  }
  return { end: labelStart + end, main, continuation };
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
