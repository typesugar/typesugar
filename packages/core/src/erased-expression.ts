/**
 * Erased expressions (PEP-060 item 3 W2).
 *
 * The expansion erases `Some(x)` to `x`, `None` to `null` and `m.value` to
 * `m`. The JavaScript is made from that. The type check and the `.d.ts` files
 * are made from a text where the erased code is still there as written, so
 * TypeScript infers, narrows and contextually types it, and no type is written
 * here.
 *
 * One tree serves both. An erased expression is a `PartiallyEmittedExpression`
 * (what TypeScript's own emit leaves in place of `x as T`: it prints as its
 * content) around the value, and a side table (erasure-table.ts) says what it
 * stood for. The tree as it is prints as the erased code; `withKeptForms`
 * makes the one the check is printed from.
 *
 * The table is live, same-pass state (CLAUDE.md): written by the erasure and
 * read by the pass that made the node, never across files. Its keys are nodes
 * made here, never one the program owns, which outlives the pass.
 */

import * as ts from "typescript";
import { cloneNodeDeep, isSyntheticNode } from "./ast-utils.js";
import {
  type Erasure,
  erasureOf,
  type KeptImport,
  ownErasureOf,
  recordErasure,
} from "./erasure-table.js";

export type { KeptImport } from "./erasure-table.js";

/**
 * `value`, which is what an expression is at run time once erased. `keep`
 * makes that expression around the value as it is when the tree is printed (a
 * macro may have changed it since): `(x) => Some(x)`.
 */
export function eraseTo(
  factory: ts.NodeFactory,
  value: ts.Expression,
  keep: Erasure["keep"],
  options?: Pick<Erasure, "isRead" | "imports" | "valueImport">
): ts.PartiallyEmittedExpression {
  const { operand, parenthesized } = operandOf(factory, value);
  const erased = around(factory, operand);
  recordErasure(erased, { ...options, keep, parenthesized });
  return erased;
}

/** The node around an erased value. Comments print as if it weren't there; TypeScript repeats them. */
function around(factory: ts.NodeFactory, value: ts.Expression): ts.PartiallyEmittedExpression {
  const node = factory.createPartiallyEmittedExpression(value);
  ts.setEmitFlags(node, ts.EmitFlags.NoLeadingComments | ts.EmitFlags.NoTrailingComments);
  return ts.setCommentRange(node, ts.getCommentRange(value));
}

/**
 * {@link eraseTo} for the name of a JSX tag (`<o.b.value/>` → `<o.b/>`), where
 * the grammar has no place for another node around it: a copy of the name
 * stands for the tag as written, `kept`.
 */
export function eraseTagName<T extends ts.JsxTagNameExpression>(name: T, kept: ts.Expression): T {
  const copy = (ts.factory as unknown as { cloneNode<U extends ts.Node>(n: U): U }).cloneNode(name);
  recordErasure(copy, { keep: () => kept, isRead: true });
  return copy;
}

/** `e`, if it was made by {@link eraseTo} or {@link eraseTagName}. */
function asErased(e: ts.Node): { value: ts.Expression; erasure: Erasure } | undefined {
  if (!ts.isPartiallyEmittedExpression(e)) {
    const erasure =
      ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) ? ownErasureOf(e) : undefined;
    return erasure && { value: e as ts.Expression, erasure };
  }
  const erasure = erasureOf(e);
  if (!erasure) return undefined;
  const { expression } = e;
  return {
    erasure,
    value:
      erasure.parenthesized && ts.isParenthesizedExpression(expression)
        ? expression.expression
        : expression,
  };
}

/** Is `e` an erased expression? */
export function isErased(e: ts.Node): boolean {
  return asErased(e) !== undefined;
}

/** What the erased expression `e` stands for, around the value it has now. */
export function writtenFormOf(e: ts.Expression): ts.Expression | undefined {
  const erased = asErased(e);
  return erased?.erasure.keep(erased.value);
}

/** The value of an erased expression, or `e` itself. */
export function erasedValueOf(e: ts.Expression): ts.Expression {
  return asErased(e)?.value ?? e;
}

/**
 * `e` without its parentheses and what was erased around it: the value an
 * analysis of the generated code decides on (a literal, a name that can be
 * read twice). A user's own `as` stays.
 */
export function skipErasures(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isPartiallyEmittedExpression(e)) e = e.expression;
  return e;
}

/**
 * The source's own parentheses `node`, whose content became `inner`: `(Some(a
 * || b))` is `(a || b)`, with one pair.
 */
export function parenthesizedErasure(
  factory: ts.NodeFactory,
  node: ts.ParenthesizedExpression,
  inner: ts.Expression
): ts.ParenthesizedExpression | undefined {
  const erased = asErased(inner);
  if (!erased?.erasure.parenthesized) return undefined;
  const bare = around(factory, erased.value);
  recordErasure(bare, { ...erased.erasure, parenthesized: false });
  return factory.updateParenthesizedExpression(node, bare);
}

// ---------------------------------------------------------------------------
// The checked text
// ---------------------------------------------------------------------------

/** What the type check and the declarations are made from. */
export interface CheckedTree {
  readonly file: ts.SourceFile;
  /** Which of its member reads the JavaScript doesn't have. */
  readonly erasedReads: () => ErasedReads;
}

/**
 * `file` with every erased expression as it was written, for the text the
 * check and the declarations are made from. Undefined when nothing in it was
 * erased: its own text is that one.
 */
export function withKeptForms(file: ts.SourceFile): CheckedTree | undefined {
  const { kept, above, imports, valueImports } = findKept(file);
  if (kept.size === 0) return undefined;
  // Local to this call: a kept node can be one the program owns.
  const reads = new Set<ts.Node>();
  // Only the way down to an erased expression is rebuilt, and from the bottom
  // up: a generated `Box(0).value + Box(1).value + …` can be thousands of levels
  // deep, too many for a function that calls itself.
  const made = new Map<ts.Node, ts.Node>();
  const madeOf = (node: ts.Node): ts.Node => made.get(node) ?? node;
  const stack: Array<{ node: ts.Node; entered: boolean }> = [{ node: file, entered: false }];
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    const { node } = top;
    const found = kept.get(node);
    if (!top.entered) {
      top.entered = true;
      if (made.has(node)) stack.pop();
      else if (found) stack.push({ node: found.form, entered: false });
      else if (above.has(node)) {
        ts.forEachChild(node, (c) => {
          if (kept.has(c) || above.has(c)) stack.push({ node: c, entered: false });
        });
      } else stack.pop();
      continue;
    }
    stack.pop();
    if (made.has(node)) continue;
    if (!found) {
      made.set(node, ts.visitEachChild(node, madeOf, undefined));
      continue;
    }
    const form = madeOf(found.form) as ts.Expression;
    if (found.isRead) reads.add(ts.isCallExpression(form) ? form.expression : form);
    made.set(node, form);
  }
  let out = madeOf(file) as ts.SourceFile;
  if (imports.length > 0) out = withImports(out, imports);
  if (valueImports.size > 0) out = withoutUnusedImports(out, valueImports);
  let erasedReads: ErasedReads | undefined;
  return { file: out, erasedReads: () => (erasedReads ??= erasedReadsIn(out, reads)) };
}

/**
 * The erased expressions in `file`, each with what it stood for; every node
 * with one below it; and what those need imported.
 */
function findKept(file: ts.SourceFile): {
  kept: ReadonlyMap<ts.Node, { form: ts.Expression; isRead: boolean }>;
  above: ReadonlySet<ts.Node>;
  imports: readonly KeptImport[];
  valueImports: ReadonlySet<string>;
} {
  const kept = new Map<ts.Node, { form: ts.Expression; isRead: boolean }>();
  const imports = new Map<string, KeptImport>();
  const valueImports = new Set<string>();
  // A macro can use one node in two places.
  const parents = new Map<ts.Node, ts.Node[]>();
  const stack: ts.Node[] = [file];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const push = (child: ts.Node): void => {
      const around = parents.get(child);
      if (around) around.push(node);
      else {
        parents.set(child, [node]);
        stack.push(child);
      }
    };
    const erased = asErased(node);
    if (!erased) {
      ts.forEachChild(node, push);
      continue;
    }
    const { value, erasure } = erased;
    const form = erasure.keep(value);
    const placed = erasure.detached ? cloneNodeDeep(form) : form;
    kept.set(node, { form: placed, isRead: erasure.isRead === true });
    for (const i of erasure.imports ?? []) imports.set(i.as, i);
    if (erasure.valueImport !== undefined) valueImports.add(erasure.valueImport);
    push(placed);
  }
  const above = new Set<ts.Node>();
  const up = [...kept.keys()];
  while (up.length > 0) {
    for (const parent of parents.get(up.pop()!) ?? []) {
      if (above.has(parent)) continue;
      above.add(parent);
      up.push(parent);
    }
  }
  return { kept, above, imports: [...imports.values()], valueImports };
}

/** `file` with `imports` added after its own (or at its start, after its directives). */
function withImports(file: ts.SourceFile, imports: readonly KeptImport[]): ts.SourceFile {
  const f = ts.factory;
  const added = imports.map((i) =>
    f.createImportDeclaration(
      undefined,
      f.createImportClause(
        undefined,
        undefined,
        f.createNamedImports([
          f.createImportSpecifier(false, f.createIdentifier(i.name), f.createIdentifier(i.as)),
        ])
      ),
      f.createStringLiteral(i.module)
    )
  );
  const { statements } = file;
  let at = 0;
  statements.forEach((s, i) => {
    if (ts.isImportDeclaration(s)) at = i + 1;
  });
  while (
    at < statements.length &&
    ts.isExpressionStatement(statements[at]) &&
    ts.isStringLiteral((statements[at] as ts.ExpressionStatement).expression)
  ) {
    at++;
  }
  return f.updateSourceFile(file, [...statements.slice(0, at), ...added, ...statements.slice(at)]);
}

/** The child of `n` that names a member or an export and so refers to nothing in scope: `o.map`, `{ map: m }`. */
function keyIn(n: ts.Node): ts.Node | undefined {
  if (ts.isBindingElement(n)) return n.propertyName;
  if (ts.isQualifiedName(n)) return n.right;
  // `export { a as b }` refers to `a`, and nothing with a `from`.
  if (ts.isExportSpecifier(n)) return n.propertyName && n.name;
  const isMember =
    ts.isPropertyAccessExpression(n) ||
    ts.isPropertyAssignment(n) ||
    ts.isJsxAttribute(n) ||
    ts.isEnumMember(n) ||
    ts.isClassElement(n) ||
    ts.isTypeElement(n);
  return isMember ? n.name : undefined;
}

/**
 * `file` without the imports of `names` that the expansion added and nothing
 * in it refers to: `noUnusedLocals` would report a name the source doesn't
 * have. One the source wrote stays, and is reported as in the source.
 */
function withoutUnusedImports(file: ts.SourceFile, names: ReadonlySet<string>): ts.SourceFile {
  const unused = new Set(names);
  const stack: ts.Node[] = file.statements.filter(
    (s) => !ts.isImportDeclaration(s) && !(ts.isExportDeclaration(s) && s.moduleSpecifier)
  );
  while (stack.length > 0 && unused.size > 0) {
    const n = stack.pop()!;
    if (ts.isIdentifier(n)) unused.delete(n.text);
    const key = keyIn(n);
    ts.forEachChild(n, (c) => {
      if (c !== key || !ts.isIdentifier(c)) stack.push(c);
    });
  }
  if (unused.size === 0) return file;
  const f = ts.factory;
  const isUnused = (e: ts.ImportSpecifier): boolean =>
    unused.has(e.name.text) && ts.getParseTreeNode(e) === undefined;
  const statements = file.statements.flatMap((s) => {
    const clause = ts.isImportDeclaration(s) ? s.importClause : undefined;
    const bindings = clause?.namedBindings;
    if (!ts.isImportDeclaration(s) || !clause || !bindings || !ts.isNamedImports(bindings))
      return s;
    const left = bindings.elements.filter((e) => !isUnused(e));
    if (left.length === bindings.elements.length) return s;
    if (left.length === 0 && !clause.name) return [];
    const kept = left.length > 0 ? f.updateNamedImports(bindings, left) : undefined;
    return f.updateImportDeclaration(
      s,
      s.modifiers,
      f.updateImportClause(clause, clause.isTypeOnly, clause.name, kept),
      s.moduleSpecifier,
      s.attributes
    );
  });
  return f.updateSourceFile(file, statements);
}

// ---------------------------------------------------------------------------
// Which erased member reads the checked text has
// ---------------------------------------------------------------------------

/**
 * For each member name, which of a file's reads of it (`x.name`, counted in
 * document order) the JavaScript doesn't have. The checked text has them all,
 * so a check of it can't tell them from the ones no erasure was made for
 * (TS9228). Plain data: it is cached with the text.
 */
export type ErasedReads = Readonly<Record<string, { readonly of: number; readonly at: number[] }>>;

/** Every `x.name` in `file`, in document order. Iterative: a chain can be thousands of levels deep. */
function forEachMemberRead(
  file: ts.SourceFile,
  visit: (node: ts.PropertyAccessExpression) => void
): void {
  const stack: ts.Node[] = [file];
  const children: ts.Node[] = [];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (ts.isPropertyAccessExpression(n)) visit(n);
    children.length = 0;
    ts.forEachChild(n, (c) => void children.push(c));
    while (children.length > 0) stack.push(children.pop()!);
  }
}

function erasedReadsIn(file: ts.SourceFile, erased: ReadonlySet<ts.Node>): ErasedReads {
  const names = new Set<string>();
  for (const n of erased) if (ts.isPropertyAccessExpression(n)) names.add(n.name.text);
  const reads: Record<string, { of: number; at: number[] }> = Object.create(null);
  if (names.size === 0) return reads;
  forEachMemberRead(file, (n) => {
    const name = n.name.text;
    if (!names.has(name)) return;
    const entry = (reads[name] ??= { of: 0, at: [] });
    if (erased.has(n)) entry.at.push(entry.of);
    entry.of++;
  });
  return reads;
}

/**
 * The nodes of `file`, a parse of the text those `reads` are for, that the
 * JavaScript doesn't have. `unknown`: the names whose reads don't match up, of
 * which nothing can be said.
 */
export function findErasedReads(
  file: ts.SourceFile,
  reads: ErasedReads
): { nodes: ReadonlySet<ts.Node>; unknown: ReadonlySet<string> } {
  const seen = new Map<string, ts.Node[]>();
  for (const name of Object.keys(reads)) seen.set(name, []);
  if (seen.size > 0) forEachMemberRead(file, (n) => void seen.get(n.name.text)?.push(n));
  const nodes = new Set<ts.Node>();
  const unknown = new Set<string>();
  for (const [name, all] of seen) {
    if (all.length !== reads[name].of) unknown.add(name);
    else for (const i of reads[name].at) nodes.add(all[i]);
  }
  return { nodes, unknown };
}

// ---------------------------------------------------------------------------
// Parentheses in the JavaScript
// ---------------------------------------------------------------------------

/**
 * `left` as the left operand of `**`. An erasure can put a unary operator
 * there (`Box(await p).value ** 2`), which the grammar doesn't allow without
 * parentheses. Anything the source wrote itself is returned as it is.
 */
export function exponentBase(factory: ts.NodeFactory, left: ts.Expression): ts.Expression {
  const unary = (e: ts.Expression): boolean =>
    ts.isPrefixUnaryExpression(e) ||
    ts.isAwaitExpression(e) ||
    ts.isTypeOfExpression(e) ||
    ts.isVoidExpression(e) ||
    ts.isDeleteExpression(e);
  return bareAngleCast(
    factory,
    parenthesizeValue(factory, left, (e, erased) => erased && unary(e)) ?? left
  );
}

/** `<T>v` that an erasure left there needs a pair around it too: it is a unary operator in TypeScript. */
function bareAngleCast(factory: ts.NodeFactory, e: ts.Expression): ts.Expression {
  if (!ts.isPartiallyEmittedExpression(e)) return e;
  const inner = ts.isTypeAssertionExpression(e.expression)
    ? factory.createParenthesizedExpression(e.expression)
    : bareAngleCast(factory, e.expression);
  return factory.updatePartiallyEmittedExpression(e, inner);
}

/**
 * `value` with the parentheses the JavaScript needs around it where the call
 * that held it was. Decided here and not where the parent is made: the printer
 * adds none, and the factory knows nothing of a comment or a `for` around it.
 *
 * Around the user's own assertion they go inside it (`Box(match(n)… as
 * Level)`, once `match` is a `? :`): TypeScript's emit drops an assertion's
 * parentheses with it. `parenthesized`: a pair was added around `value`.
 */
function operandOf(
  factory: ts.NodeFactory,
  value: ts.Expression
): { operand: ts.Expression; parenthesized: boolean } {
  const leads = startsWithLineBreak(value);
  const needs = (v: ts.Expression): boolean => leads || bindsLoosely(v) || usesIn(v) || isSigned(v);
  if (ts.isPartiallyEmittedExpression(value) || isAssertionNode(skipErasures(value))) {
    return { operand: parenthesizeValue(factory, value, needs) ?? value, parenthesized: false };
  }
  return needs(value)
    ? { operand: factory.createParenthesizedExpression(value), parenthesized: true }
    : { operand: value, parenthesized: false };
}

/**
 * `e` with the value inside its assertions and erasures parenthesized, when
 * `needs` it. `erased`: the value is inside an erased expression.
 */
function parenthesizeValue(
  factory: ts.NodeFactory,
  e: ts.Expression,
  needs: (value: ts.Expression, erased: boolean) => boolean,
  erased = false
): ts.Expression | undefined {
  if (ts.isPartiallyEmittedExpression(e)) {
    const inner = parenthesizeValue(factory, e.expression, needs, true);
    return inner && factory.updatePartiallyEmittedExpression(e, inner);
  }
  if (ts.isParenthesizedExpression(e)) {
    // `(x as T)`: TypeScript's emit drops these with the assertion.
    if (!isAssertionNode(skipErasures(e))) {
      // A pair the source didn't have was added here, for the same reasons.
      if (!ts.getParseTreeNode(e)) return undefined;
      return needs(e, erased) ? factory.createParenthesizedExpression(e) : undefined;
    }
    const inner = parenthesizeValue(factory, e.expression, needs, erased);
    return inner && withoutLeadingComment(factory.updateParenthesizedExpression(e, inner));
  }
  if (isAssertionNode(e)) {
    const inner = parenthesizeValue(factory, e.expression, needs, erased);
    if (!inner) return undefined;
    return withoutLeadingComment(
      ts.isAsExpression(e)
        ? factory.updateAsExpression(e, inner, e.type)
        : ts.isSatisfiesExpression(e)
          ? factory.updateSatisfiesExpression(e, inner, e.type)
          : ts.isNonNullExpression(e)
            ? factory.updateNonNullExpression(e, inner)
            : factory.updateTypeAssertion(e, e.type, inner)
    );
  }
  return needs(e, erased) ? factory.createParenthesizedExpression(e) : undefined;
}

/**
 * `e` starting at its first token. The comment before `x as T` is before `x`
 * too, and is printed once, with the outer of the two: outside the
 * parentheses `x` was given. TypeScript's emit takes it from the range of the
 * `as` it removes, so a comment range isn't enough.
 */
function withoutLeadingComment<T extends ts.Expression>(e: T): T {
  const parsed = ts.getParseTreeNode(e);
  const source = parsed?.getSourceFile();
  if (!parsed || !source || parsed.pos !== e.pos) return e;
  return ts.setTextRange(e, { pos: parsed.getStart(source), end: e.end });
}

function isAssertionNode(
  e: ts.Expression
): e is ts.AsExpression | ts.SatisfiesExpression | ts.NonNullExpression | ts.TypeAssertion {
  return (
    ts.isAsExpression(e) ||
    ts.isSatisfiesExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isTypeAssertionExpression(e)
  );
}

/**
 * Is there a comment before `e`, and a line break between them or in it:
 * `return Some(/* why … *\/ row.id)`? With the call gone, the line break would end the `return`, `throw` or `yield`.
 */
function startsWithLineBreak(e: ts.Expression): boolean {
  let n: ts.Expression | undefined = e;
  while (n) {
    const parsed = ts.getParseTreeNode(n);
    if (parsed && !isSyntheticNode(parsed)) {
      const source = parsed.getSourceFile();
      if (source) {
        const start = parsed.getStart(source);
        const before = source.text.slice(parsed.pos, start);
        const comment = start - before.trimStart().length;
        const lineOf = (at: number): number => source.getLineAndCharacterOfPosition(at).line;
        if (lineOf(comment) < lineOf(start)) return true;
      }
    }
    // The first part, where nothing opens `n` before it.
    if (ts.isParenthesizedExpression(n))
      n = isAssertionNode(skipErasures(n)) ? n.expression : undefined;
    else if (ts.isBinaryExpression(n)) n = n.left;
    else if (ts.isConditionalExpression(n)) n = n.condition;
    else if (ts.isPostfixUnaryExpression(n)) n = n.operand;
    else if (ts.isTaggedTemplateExpression(n)) n = n.tag;
    else if (
      ts.isPropertyAccessExpression(n) ||
      ts.isElementAccessExpression(n) ||
      ts.isCallExpression(n) ||
      ts.isPartiallyEmittedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isNonNullExpression(n) ||
      // Not its first part, but its type isn't printed.
      ts.isTypeAssertionExpression(n)
    ) {
      n = n.expression;
    } else n = undefined;
  }
  return false;
}

/**
 * `x => y`, `a ? b : c`, `a || b`, `a = b`: the arguments that need their
 * parentheses in most of the places the call can be in.
 */
function bindsLoosely(e: ts.Expression): boolean {
  if (ts.isBinaryExpression(e)) {
    switch (e.operatorToken.kind) {
      case ts.SyntaxKind.AsteriskAsteriskToken:
      case ts.SyntaxKind.AsteriskToken:
      case ts.SyntaxKind.SlashToken:
      case ts.SyntaxKind.PercentToken:
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.MinusToken:
      case ts.SyntaxKind.LessThanLessThanToken:
      case ts.SyntaxKind.GreaterThanGreaterThanToken:
      case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken:
      case ts.SyntaxKind.LessThanToken:
      case ts.SyntaxKind.GreaterThanToken:
      case ts.SyntaxKind.LessThanEqualsToken:
      case ts.SyntaxKind.GreaterThanEqualsToken:
      case ts.SyntaxKind.InstanceOfKeyword:
      case ts.SyntaxKind.InKeyword:
        return false;
      default:
        return true;
    }
  }
  return (
    ts.isArrowFunction(e) ||
    ts.isConditionalExpression(e) ||
    ts.isYieldExpression(e) ||
    ts.isSpreadElement(e) ||
    ts.isCommaListExpression(e)
  );
}

/**
 * `"k" in o`: in `for (let i = Box("k" in o).value ? …; …)` the grammar
 * doesn't allow it without parentheses.
 */
function usesIn(e: ts.Expression): boolean {
  return (
    ts.isBinaryExpression(e) &&
    (e.operatorToken.kind === ts.SyntaxKind.InKeyword || usesIn(e.left) || usesIn(e.right))
  );
}

/**
 * `-1`, `+x`, `--x`, `-a * b`. TypeScript's printer puts no space between `-`
 * and an erased `-1`, which would be `--1`.
 */
function isSigned(e: ts.Expression): boolean {
  if (ts.isBinaryExpression(e)) return isSigned(e.left);
  return (
    ts.isPrefixUnaryExpression(e) &&
    e.operator !== ts.SyntaxKind.ExclamationToken &&
    e.operator !== ts.SyntaxKind.TildeToken
  );
}
