/**
 * Explicit conversions at the points where an expansion erases an `@opaque`
 * or `@adt` type (PEP-060 item 3, Q1 (b)).
 *
 * The expansion erases `Some(x)` to `x`, `None` to `null`, `m.value` to `m`,
 * and so on, so expanded code holds an underlying value where the
 * declarations say `interface Option<A>`. The expanded program is checked
 * against the declarations as written (the declared view), so each erasure
 * asserts its boundary:
 *
 *   `Some(x)`  →  `(x satisfies number | null) as unknown as Option<number>`
 *
 * `T` (`Option<number>`) is the type the replaced expression had in the
 * program the macros query, from its checker; `U` is the underlying type the
 * `@opaque` tag (or the `@adt`) declares, instantiated with `T`'s type
 * arguments, so the erased value is still checked against it. The assertions
 * are erased from the JavaScript.
 *
 * Where `T` can't be written at the site (a name not in scope there, a type
 * the file can't import), nothing is asserted and the expanded program
 * reports the error, so the gap is visible. Where only `U` can't be, the
 * conversion is written without its `satisfies`.
 */

import * as ts from "typescript";
import { cloneNodeDeep, isSyntheticNode } from "./ast-utils.js";
import { typeToPortableTypeNode } from "./portable-type-node.js";
import { getTypeRewriteForType, type TypeRewriteEntry } from "./type-rewrite-registry.js";
import { sharedAcrossBuilds } from "./shared-state.js";
import { canonicalSymbol, isTypeNodeNameableAt } from "./type-node-scope.js";

/** What an erasure site needs from the macro context. */
export interface ErasureSite {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  /** The file being expanded (the program's SourceFile). */
  readonly sourceFile: ts.SourceFile;
  readonly factory: ts.NodeFactory;
}

/** The type nodes an erasure at one site asserts with. */
export interface ErasureTypes {
  /** `T`: the declared (opaque) type, as the site can write it. */
  readonly declared: ts.TypeNode;
  /** `U`: the underlying type instantiated with `T`'s arguments, when the site can write it. */
  readonly underlying?: ts.TypeNode;
  /** `U` without its `null`/`undefined` members: the payload a null test narrows to. */
  readonly payload?: ts.TypeNode;
  /** The rewrite `T` resolves to. */
  readonly entry: TypeRewriteEntry;
}

/**
 * The type nodes for an erasure of a value of `type` at `site`, when `type`
 * is an `@opaque`/`@adt` type (by declaration identity) and the site can
 * write it. `site` must be a node of the program (the checker needs a real
 * location); checker failures propagate, so the caller reports them.
 */
export function erasureTypesAt(
  site: ErasureSite,
  type: ts.Type,
  location: ts.Node
): ErasureTypes | undefined {
  if (isSyntheticNode(location) || !location.parent) return undefined;
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
  const found = getTypeRewriteForType(site.program, type);
  if (!found) return undefined;
  const declared = declaredTypeNodeAt(site, type, location);
  if (!declared) return undefined;
  const underlying = underlyingTypeNode(site, found.entry, found.symbol, declared, location);
  return {
    declared,
    underlying,
    payload: underlying && withoutNullish(site.factory, underlying),
    entry: found.entry,
  };
}

/** `type` as a node the code at `location` can contain, or undefined. */
export function declaredTypeNodeAt(
  site: ErasureSite,
  type: ts.Type,
  location: ts.Node
): ts.TypeNode | undefined {
  if (isSyntheticNode(location) || !location.parent) return undefined;
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
  const node = typeToPortableTypeNode(site.program, site.checker, site.sourceFile, type, location);
  return node && isTypeNodeNameableAt(site.checker, node, location) ? node : undefined;
}

/**
 * Each assertion made here, with the value it wraps. Keyed by the generated
 * node (live, same-pass state: only the pass that made the assertion reads
 * it), shared by the package's CJS and ESM builds.
 */
const erasedValues = sharedAcrossBuilds(
  "erasedValues",
  () => new WeakMap<ts.Expression, ts.Expression>()
);

/**
 * `e` without its parentheses and erasure assertions: the value an analysis
 * of the generated code decides on (a literal, a name that can be read
 * twice), which the assertions don't change. A user's own `as` stays.
 */
export function skipErasureAssertions(e: ts.Expression): ts.Expression {
  for (;;) {
    const value =
      erasedValues.get(e) ?? (ts.isParenthesizedExpression(e) ? e.expression : undefined);
    if (!value) return e;
    e = value;
  }
}

/** The value inside an assertion made here, or `e` itself. */
export function erasedValueOf(e: ts.Expression): ts.Expression {
  return erasedValues.get(e) ?? e;
}

/**
 * `((erased satisfies U) as unknown as T)`, or `(erased as unknown as T)`
 * without `U`. The JavaScript is `erased`, in the parentheses `operandOf`
 * gives it, if any.
 */
export function assertErased(
  factory: ts.NodeFactory,
  erased: ts.Expression,
  declared: ts.TypeNode,
  underlying?: ts.TypeNode
): ts.Expression {
  const operand = operandOf(factory, erased);
  const checked = underlying
    ? factory.createParenthesizedExpression(factory.createSatisfiesExpression(operand, underlying))
    : operand;
  const out = factory.createParenthesizedExpression(
    factory.createAsExpression(
      factory.createAsExpression(
        checked,
        factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
      ),
      declared
    )
  );
  erasedValues.set(out, erased);
  return out;
}

/** `(value as unknown as T)` (an opaque value read as its underlying type). */
export function assertAs(
  factory: ts.NodeFactory,
  value: ts.Expression,
  type: ts.TypeNode
): ts.Expression {
  return assertErased(factory, value, type);
}

// ---------------------------------------------------------------------------
// The operand
// ---------------------------------------------------------------------------

/**
 * `e` as the operand of `satisfies`/`as`, parenthesized when the printed text
 * would otherwise parse as something else. `ts.factory` doesn't add these
 * parentheses (it does for `+`), and the text is parsed again by the bundler
 * plugin, the expanded check and `.d.ts` emit.
 */
function operandOf(factory: ts.NodeFactory, e: ts.Expression): ts.Expression {
  return bindsLooserThanAs(e) || isSigned(e) || endsWithComment(e)
    ? factory.createParenthesizedExpression(e)
    : e;
}

/** `x => y`, `a ? b : c`, `a || b`: `as` would apply to the last part only. */
function bindsLooserThanAs(e: ts.Expression): boolean {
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
      // Same precedence as `as`, and left-associative.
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
 * `-1`, `+x`, `--x`. TypeScript's emit drops the assertion's parentheses
 * without a space, so `-((-1) as T)` needs its own or becomes `--1`.
 */
function isSigned(e: ts.Expression): boolean {
  // Emit drops the parentheses around an assertion too.
  const inner = ts.isParenthesizedExpression(e) ? e.expression : e;
  if (
    ts.isAsExpression(inner) ||
    ts.isSatisfiesExpression(inner) ||
    ts.isTypeAssertionExpression(inner)
  ) {
    return isSigned(inner.expression);
  }
  if (ts.isNonNullExpression(e)) return isSigned(e.expression);
  if (ts.isBinaryExpression(e)) return isSigned(e.left);
  return (
    ts.isPrefixUnaryExpression(e) &&
    e.operator !== ts.SyntaxKind.ExclamationToken &&
    e.operator !== ts.SyntaxKind.TildeToken
  );
}

/**
 * Does the source have a comment right after `e`? It is printed with `e`, and
 * `satisfies`/`as` can't follow the line break a `//` comment ends with.
 */
function endsWithComment(e: ts.Expression): boolean {
  let n: ts.Node | undefined = e;
  while (n) {
    const parsed = ts.getParseTreeNode(n);
    if (parsed && !isSyntheticNode(parsed)) {
      const text = parsed.getSourceFile()?.text;
      if (text !== undefined && ts.getTrailingCommentRanges(text, parsed.end)?.length) return true;
    }
    // The last part, where nothing closes `n` after it.
    n = ts.isBinaryExpression(n)
      ? n.right
      : ts.isPropertyAccessExpression(n)
        ? n.name
        : ts.isPrefixUnaryExpression(n)
          ? n.operand
          : ts.isAwaitExpression(n) || ts.isTypeOfExpression(n) || ts.isVoidExpression(n)
            ? n.expression
            : undefined;
  }
  return false;
}

// ---------------------------------------------------------------------------
// The underlying type
// ---------------------------------------------------------------------------

/**
 * Per rewrite entry: its underlying type as a type node with no positions,
 * or null when the text isn't a single type. Entries are made per program
 * from their declaration (core's type-rewrite index), so this is a cache
 * keyed by declaration identity.
 */
const parsedUnderlying = new WeakMap<TypeRewriteEntry, ts.TypeNode | null>();

/**
 * The entry's underlying type as a type node. The `@opaque` tag (and an
 * `@adt`'s variant list) carries it only as text: there is no AST of it
 * anywhere to start from, so it is parsed once, as a type, here (CLAUDE.md,
 * exception list).
 */
function underlyingTypeOf(entry: TypeRewriteEntry): ts.TypeNode | undefined {
  let node = parsedUnderlying.get(entry);
  if (node === undefined) {
    node = parseTypeText(entry.underlyingTypeText) ?? null;
    parsedUnderlying.set(entry, node);
  }
  return node ?? undefined;
}

function parseTypeText(text: string): ts.TypeNode | undefined {
  const source = ts.createSourceFile(
    "underlying.ts",
    `type __U = ${text};`,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS
  );
  const diagnostics = (source as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
  if (diagnostics && diagnostics.length > 0) return undefined;
  const [statement] = source.statements;
  if (source.statements.length !== 1 || !statement || !ts.isTypeAliasDeclaration(statement)) {
    return undefined;
  }
  return statement.type;
}

/**
 * The entry's underlying type with the declaration's type parameters
 * replaced by `declared`'s type arguments, written as `location` can: every
 * other name in it must resolve at `location` to what it resolves to in the
 * declaration (compared by symbol), or there is no node.
 */
function underlyingTypeNode(
  site: ErasureSite,
  entry: TypeRewriteEntry,
  typeSymbol: ts.Symbol,
  declared: ts.TypeNode,
  location: ts.Node
): ts.TypeNode | undefined {
  const parsed = underlyingTypeOf(entry);
  if (!parsed) return undefined;
  const declaration = (typeSymbol.declarations ?? []).find(
    (d): d is ts.InterfaceDeclaration | ts.TypeAliasDeclaration =>
      ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)
  );
  if (!declaration) return undefined;
  const parameters = declaration.typeParameters ?? [];
  const args =
    ts.isTypeReferenceNode(declared) || ts.isImportTypeNode(declared)
      ? (declared.typeArguments ?? [])
      : [];
  if (args.length !== parameters.length) return undefined;
  const substitutions = new Map<string, ts.TypeNode>();
  parameters.forEach((p, i) => substitutions.set(p.name.text, args[i]));

  const checker = site.checker;
  const canonical = (symbol: ts.Symbol): ts.Symbol => canonicalSymbol(checker, symbol);
  let ok = true;
  const visit = (n: ts.Node): ts.Node => {
    if (!ok) return n;
    // `<A>(a: A) => A` rebinds `A`: not the declaration's parameter.
    if (ts.isTypeParameterDeclaration(n) && substitutions.has(n.name.text)) {
      ok = false;
      return n;
    }
    if (ts.isTypeReferenceNode(n) && ts.isIdentifier(n.typeName)) {
      // The declaration's own type parameter: the argument `declared` has.
      const replacement = !n.typeArguments ? substitutions.get(n.typeName.text) : undefined;
      if (replacement) return cloneNodeDeep(replacement);
    }
    if (ts.isTypeReferenceNode(n) || ts.isTypeQueryNode(n)) {
      const name = ts.isTypeReferenceNode(n) ? n.typeName : n.exprName;
      const first = leftmost(name);
      const meaning = ts.isTypeQueryNode(n)
        ? ts.SymbolFlags.Value
        : ts.isIdentifier(name)
          ? ts.SymbolFlags.Type
          : ts.SymbolFlags.Namespace;
      const inDeclaration = checker.resolveName(first.text, declaration, meaning, false);
      const atSite = checker.resolveName(first.text, location, meaning, false);
      if (!inDeclaration || !atSite || canonical(inDeclaration) !== canonical(atSite)) {
        ok = false;
        return n;
      }
    }
    if (ts.isImportTypeNode(n)) {
      ok = false;
      return n;
    }
    return ts.visitEachChild(n, visit, undefined);
  };
  // A copy with no positions: the parsed node belongs to no program.
  const result = ts.visitNode(cloneNodeDeep(parsed), visit) as ts.TypeNode;
  return ok ? result : undefined;
}

function leftmost(name: ts.EntityName): ts.Identifier {
  return ts.isIdentifier(name) ? name : leftmost(name.left);
}

/** `U` without its `null`/`undefined` union members (`A | null` → `A`). */
function withoutNullish(factory: ts.NodeFactory, node: ts.TypeNode): ts.TypeNode | undefined {
  const inner = ts.isParenthesizedTypeNode(node) ? node.type : node;
  if (!ts.isUnionTypeNode(inner)) return isNullishTypeNode(inner) ? undefined : node;
  const rest = inner.types.filter((t) => !isNullishTypeNode(t));
  if (rest.length === 0) return undefined;
  if (rest.length === 1) return rest[0];
  return factory.createUnionTypeNode(rest);
}

function isNullishTypeNode(n: ts.TypeNode): boolean {
  if (n.kind === ts.SyntaxKind.UndefinedKeyword || n.kind === ts.SyntaxKind.NullKeyword)
    return true;
  return ts.isLiteralTypeNode(n) && n.literal.kind === ts.SyntaxKind.NullKeyword;
}
