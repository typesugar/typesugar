/**
 * Shared AST utility functions for macro implementations.
 *
 * This module consolidates common AST manipulation helpers that were previously
 * duplicated across multiple macro files.
 */

import ts from "typescript";
import type { MacroContext } from "./types.js";
import { hasRestParameter } from "./checker-internals.js";
import { createCodePrinter } from "./code-printer.js";
import { evaluateConfigCondition } from "./config-condition.js";
import { copyErasure } from "./erasure-table.js";
import { getOrCreateWeak } from "./weak-cache.js";

// =============================================================================
// hasModifier — Check for a keyword like `export` or `static` on a node
// =============================================================================

/** Does `node` have the modifier `kind`? */
export function hasModifier(node: ts.Node, kind: ts.ModifierSyntaxKind): boolean {
  return ts.canHaveModifiers(node) && !!node.modifiers?.some((m) => m.kind === kind);
}

/** Does `node` have an `export` modifier? */
export function hasExportModifier(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.ExportKeyword);
}

// =============================================================================
// Namespaces
// =============================================================================

/** What is in a namespace: of `namespace A.B`, the `namespace B`. */
export function namespaceStatements({ body }: ts.ModuleDeclaration): readonly ts.Statement[] {
  if (!body) return [];
  return ts.isModuleBlock(body) ? body.statements : [body as ts.NamespaceDeclaration];
}

/**
 * Is `namespace` in the JavaScript? One of types only isn't, and one of `const enum`s only if they
 * are kept ({@link preservesConstEnums}).
 */
export function isInstantiatedModule(
  namespace: ts.ModuleDeclaration,
  preserveConstEnums: boolean
): boolean {
  // TypeScript's own answer, which its types don't have.
  const internal = ts as unknown as { isInstantiatedModule: typeof isInstantiatedModule };
  return internal.isInstantiatedModule(namespace, preserveConstEnums);
}

/** Does TypeScript write a `const enum` into the JavaScript under these options? */
export function preservesConstEnums(options: ts.CompilerOptions): boolean {
  const internal = ts as unknown as {
    shouldPreserveConstEnums(options: ts.CompilerOptions): boolean;
  };
  return internal.shouldPreserveConstEnums(options);
}

// =============================================================================
// stripDecorator — Remove a specific decorator from a declaration
// =============================================================================

/**
 * Strip a decorator from a declaration, preserving other decorators and modifiers.
 *
 * Handles: MethodDeclaration, PropertyDeclaration, ClassDeclaration,
 * FunctionDeclaration, VariableStatement.
 */
export function stripDecorator(
  ctx: MacroContext,
  target: ts.Declaration,
  decoratorToRemove: ts.Decorator
): ts.Node {
  if (!ts.canHaveDecorators(target)) return target;

  const existingDecorators = ts.getDecorators(target);
  if (!existingDecorators) return target;

  const remainingDecorators = existingDecorators.filter((d) => d !== decoratorToRemove);

  const existingModifiers = ts.canHaveModifiers(target) ? ts.getModifiers(target) : undefined;

  const newModifiers = [...remainingDecorators, ...(existingModifiers ?? [])];

  if (ts.isMethodDeclaration(target)) {
    return ctx.factory.updateMethodDeclaration(
      target,
      newModifiers.length > 0 ? newModifiers : undefined,
      target.asteriskToken,
      target.name,
      target.questionToken,
      target.typeParameters,
      target.parameters,
      target.type,
      target.body
    );
  }

  if (ts.isPropertyDeclaration(target)) {
    return ctx.factory.updatePropertyDeclaration(
      target,
      newModifiers.length > 0 ? newModifiers : undefined,
      target.name,
      target.questionToken ?? target.exclamationToken,
      target.type,
      target.initializer
    );
  }

  if (ts.isClassDeclaration(target)) {
    return ctx.factory.updateClassDeclaration(
      target,
      newModifiers.length > 0 ? newModifiers : undefined,
      target.name,
      target.typeParameters,
      target.heritageClauses,
      target.members
    );
  }

  // Cast to avoid TypeScript's overly-aggressive narrowing to `never`
  // (ts.Declaration includes more types than we explicitly handle above)
  const maybeNode = target as ts.Node;

  if (ts.isVariableStatement(maybeNode)) {
    return ctx.factory.updateVariableStatement(
      maybeNode,
      newModifiers.length > 0 ? newModifiers : undefined,
      maybeNode.declarationList
    );
  }

  const maybeFunc = maybeNode as ts.Declaration;
  if (ts.isFunctionDeclaration(maybeFunc)) {
    return ctx.factory.updateFunctionDeclaration(
      maybeFunc,
      newModifiers.length > 0 ? newModifiers : undefined,
      maybeFunc.asteriskToken,
      maybeFunc.name,
      maybeFunc.typeParameters,
      maybeFunc.parameters,
      maybeFunc.type,
      maybeFunc.body
    );
  }

  return target;
}

// =============================================================================
// isSyntheticNode — Detect synthetic (position-less) AST nodes
// =============================================================================

/**
 * Whether a node is synthetic — generated or cloned by the transformer rather
 * than parsed from source text. Synthetic nodes have no valid source
 * position (`pos`/`end` are `-1`, the convention `stripPositions` and
 * `ts.setTextRange`-based node construction both rely on), so operations that
 * need real source text or trivia (comment scanning, `getText()`,
 * position-based diagnostics) must skip them or fall back to the printer.
 */
export function isSyntheticNode(node: ts.Node): boolean {
  return node.pos < 0 || node.end < 0;
}

/**
 * Is `node` in a `.d.ts`, or in a `declare namespace`, `declare module` or `declare global`? No
 * JavaScript is written for those, so a macro can't add a value there.
 */
export function isInDeclaration(node: ts.Node): boolean {
  if (ts.isSourceFile(node)) return node.isDeclarationFile;
  const isDeclared =
    ts.isModuleDeclaration(node) && hasModifier(node, ts.SyntaxKind.DeclareKeyword);
  return isDeclared || (node.parent !== undefined && isInDeclaration(node.parent));
}

/**
 * The symbol of what `id` reads: in `{ Point }`, that of the variable, where the checker's
 * `getSymbolAtLocation` gives the property's. In `({ make = Point } = options)`, only `make` is the
 * name of a property.
 */
export function symbolReadBy(checker: ts.TypeChecker, id: ts.Identifier): ts.Symbol | undefined {
  const { parent } = id;
  return ts.isShorthandPropertyAssignment(parent) && parent.name === id
    ? checker.getShorthandAssignmentValueSymbol(parent)
    : checker.getSymbolAtLocation(id);
}

/**
 * Whether a node is backed by real source text, i.e. it was produced by the
 * parser (not the node factory) and has a valid position.
 *
 * Stricter than `!isSyntheticNode(node)`: a factory node that was given a real
 * text range with `ts.setTextRange` (JSDoc-derived decorators, every node
 * `visitEachChild`/`factory.update*` rebuilt) has real positions, so
 * `isSyntheticNode` is false, yet `node.getText()` throws on it because it has
 * no parent chain to a source file (deep review core #48). Use this before
 * `getText()`/`getStart()` without an explicit source file. `isSyntheticNode`
 * stays the positions-only check, because the transformer relies on a
 * range-carrying rebuilt node still being expandable, and the checker maps such
 * nodes back to their parse-tree original itself.
 */
export function hasSourceText(node: ts.Node): boolean {
  return !isSyntheticNode(node) && ts.isParseTreeNode(node);
}

/**
 * Whether `name` (`it`, `describe`) at `at` is a test runner's function that the
 * file imports or declares, so that generated code can use the name there. False
 * for a global. It is told by its type: a signature takes a string and then a
 * function, also through a rest parameter. One that takes its options in between
 * is not: called with a title and a function, it would run no test, and report
 * none. Nor is a wrapper typed `(...args: Parameters<typeof it>)` for vitest or
 * `node:test`: `Parameters` reads the last overload, which has the options there.
 * An import whose types are missing counts too.
 */
export function ownTestFunctionInScope(ctx: MacroContext, at: ts.Node, name: string): boolean {
  const parsed = ts.getParseTreeNode(at);
  const location = parsed && !isSyntheticNode(parsed) ? parsed : ctx.sourceFile;
  const checker = ctx.typeChecker;
  const meaning = ts.SymbolFlags.Value | ts.SymbolFlags.Alias;
  const symbol = checker.resolveName(name, location, meaning, /* excludeGlobals */ true);
  if (!symbol || symbol.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return false;
  const type = checker.getTypeOfSymbolAtLocation(symbol, location);
  if (type.flags & ts.TypeFlags.Any) return (symbol.flags & ts.SymbolFlags.Alias) !== 0;
  const global = checker.resolveName("Function", undefined, ts.SymbolFlags.Interface, false);
  const anyFunction = global && checker.getDeclaredTypeOfSymbol(global);
  const isText = (t: ts.Type | undefined) =>
    !!t &&
    checker.isTypeAssignableTo(
      checker.getStringType(),
      t.isTypeParameter() ? (checker.getBaseConstraintOfType(t) ?? t) : t
    );
  const isBody = (t: ts.Type) =>
    (t.isUnion() ? t.types : [t]).some(
      (part) =>
        !!(part.flags & ts.TypeFlags.Any) ||
        part === anyFunction ||
        part.getCallSignatures().length > 0
    );
  const isRunner = (t: ts.Type) =>
    t.getCallSignatures().some((signature) => {
      const body = argumentType(checker, signature, 1, location);
      return isText(argumentType(checker, signature, 0, location)) && !!body && isBody(body);
    });
  // Each one that a condition can pick: a union's own signature has their parameters merged.
  return (type.isUnion() ? type.types : [type]).every(isRunner);
}

/**
 * The type of the argument that `signature` takes at `index`. In a rest parameter
 * that is a tuple it is found by its place; in an array, or in a union of tuples
 * of which some are shorter (Deno's `it`), it is any of the elements' types.
 */
export function argumentType(
  checker: ts.TypeChecker,
  signature: ts.Signature,
  index: number,
  location?: ts.Node
): ts.Type | undefined {
  const typeOf = (symbol: ts.Symbol): ts.Type =>
    location
      ? checker.getTypeOfSymbolAtLocation(symbol, location)
      : checker.getTypeOfSymbol(symbol);
  const parameters = signature.getParameters();
  const last = parameters.at(-1);
  if (!last) return undefined;
  const isRest = hasRestParameter(signature);
  const rest = isRest ? parameters.length - 1 : parameters.length;
  if (index < rest) return typeOf(parameters[index]);
  if (!isRest) return undefined;
  const list = typeOf(last);
  const element = checker.getPropertyOfType(list, String(index - rest));
  return element ? typeOf(element) : checker.getIndexTypeOfType(list, ts.IndexKind.Number);
}

// =============================================================================
// Whole-tree walks without one stack frame per level
// =============================================================================

/**
 * Call `fn` on `root` and each of its descendants, in the order a recursive
 * `ts.forEachChild` walk visits them (pre-order, children in source order),
 * with an explicit stack instead of one recursion per level. A recursive walk
 * over a whole file overflows the call stack on a deep expression (a
 * 5,000-term `"a" + "b" + ...` chain is 5,000 levels deep), which tsc itself
 * handles. `fn` returning `false` skips that node's children.
 */
export function forEachDescendant(root: ts.Node, fn: (node: ts.Node) => boolean | void): void {
  const stack: ts.Node[] = [root];
  const children: ts.Node[] = [];
  const add = (child: ts.Node): void => {
    children.push(child);
  };
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (fn(node) === false || node.kind <= ts.SyntaxKind.LastToken) continue;
    children.length = 0;
    ts.forEachChild(node, add);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}

/**
 * The nodes under `root` that pass `test`, and every node around one: all that a copy of `root`
 * with those changed has to rebuild. A node that a macro used in two places counts in both.
 */
export function pathsTo(root: ts.Node, test: (node: ts.Node) => boolean): Set<ts.Node> {
  const around = new Map<ts.Node, ts.Node[]>();
  const found: ts.Node[] = [];
  const stack: ts.Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (test(node)) found.push(node);
    ts.forEachChild(node, (child) => {
      const parents = around.get(child);
      if (parents) return void parents.push(node);
      around.set(child, [node]);
      stack.push(child);
    });
  }
  const paths = new Set<ts.Node>();
  for (let node = found.pop(); node; node = found.pop()) {
    if (paths.has(node)) continue;
    paths.add(node);
    found.push(...(around.get(node) ?? []));
  }
  return paths;
}

// =============================================================================
// stripPositions — Mark AST nodes as synthetic
// =============================================================================

/**
 * Recursively mark AST nodes as synthetic by setting positions to -1.
 *
 * MUTATES `node` and its descendants in place. Only use it on nodes you own
 * (freshly parsed or built); for the user's real AST (e.g. call-site
 * arguments) use {@link cloneWithoutPositions}.
 *
 * Useful when creating or cloning nodes that should not be associated
 * with specific source positions.
 */
export function stripPositions<T extends ts.Node>(node: T): T {
  ts.setTextRange(node, { pos: -1, end: -1 });
  // forEachChild, not visitEachChild: it also reaches TOKEN children (`?`,
  // `:`, `=>`, operators), which visitEachChild without a tokenVisitor skips --
  // those kept their temp-file offsets, and the printer emitted the user's
  // comments found at the same offsets in the real file.
  // NodeArrays too: the printer places a list's closing token (and the
  // comments before it) by the ARRAY's `end`, so an empty argument list
  // (`v.slice()`) printed whatever comment the real file had at that offset.
  ts.forEachChild(
    node,
    (child) => {
      stripPositions(child);
    },
    (children) => {
      ts.setTextRange(children, { pos: -1, end: -1 });
      children.forEach((child) => stripPositions(child));
    }
  );
  return node;
}

/**
 * `ts.visitNodes`, but always returning a NEW NodeArray. `visitNodes` hands
 * back the input array when no element changed — always the case for an empty
 * list (`v.slice()`'s arguments) — so a "deep clone" would share it with the
 * original, and stripping the clone's positions (stripPositions resets
 * NodeArray ranges too) would reset the original's (audit F20 residual).
 */
const freshNodeArrays = ((
  nodes: ts.NodeArray<ts.Node> | undefined,
  visitor: ts.Visitor,
  test?: (node: ts.Node) => boolean,
  start?: number,
  count?: number
) => {
  const visited = ts.visitNodes(nodes, visitor, test, start, count);
  return visited === nodes && nodes
    ? ts.factory.createNodeArray([...nodes], nodes.hasTrailingComma)
    : visited;
}) as ts.NodesVisitor;

/**
 * The `=` of `({ b = 1 } = o)`: `visitEachChild` doesn't visit it, and hands the original's on to the
 * copy, where it would be stripped for both.
 */
function copyEqualsToken(clone: ts.Node, copy: <T extends ts.Node>(node: T) => T): void {
  if (!ts.isShorthandPropertyAssignment(clone) || !clone.equalsToken) return;
  (clone as { equalsToken?: ts.EqualsToken }).equalsToken = copy(clone.equalsToken);
}

/**
 * Deep-clone an AST subtree into fresh synthetic nodes (pos/end -1, comment
 * ranges cleared).
 *
 * stripPositions/stripCommentsDeep MUTATE the nodes they are given. That is
 * fine for nodes we own, but extraction may lift method bodies out of a
 * DIFFERENT source file (cross-module instance extraction); mutating those
 * would corrupt the other file's AST for its own emit. Clone first, then the
 * clone can be freely mutated downstream.
 */
export function cloneNodeDeep<T extends ts.Node>(node: T): T {
  // The tokenVisitor clones token children (`?`, `=>`, operators) too, so no
  // token keeps an offset into the file it came from (see stripPositions).
  let clone = ts.visitEachChild(
    node,
    (child) => cloneNodeDeep(child),
    undefined as unknown as ts.TransformationContext,
    freshNodeArrays,
    (token) => cloneNodeDeep(token)
  ) as T;
  if (clone === node) {
    // Leaf node (no children were replaced) — force a shallow clone.
    // factory.cloneNode exists at runtime but is missing from the public
    // NodeFactory typings.
    clone = (ts.factory as unknown as { cloneNode<U extends ts.Node>(n: U): U }).cloneNode(node);
  }
  copyEqualsToken(clone, cloneNodeDeep);
  ts.setTextRange(clone, { pos: -1, end: -1 });
  ts.setCommentRange(clone, { pos: -1, end: -1 });
  ts.setSyntheticLeadingComments(clone, undefined);
  ts.setSyntheticTrailingComments(clone, undefined);
  // factory.update* (used by visitEachChild) links clones back to their
  // originals; sever that so the printer never consults the foreign file.
  copyErasure(node, clone);
  ts.setOriginalNode(clone, undefined);
  return clone;
}

/**
 * Deep-clone `node` into fresh nodes, keeping each clone's `original` link to
 * the node it copies (unlike {@link cloneNodeDeep}, which severs it). Keeping
 * the link matters for nodes from the CURRENT file: TypeScript's emit
 * substitutions (CommonJS `exports.x`/`module_1.x` renaming, import elision)
 * find the declaration through `ts.getParseTreeNode(clone)`.
 */
function cloneKeepingOriginal<T extends ts.Node>(node: T): T {
  // Tokens and NodeArrays are copied too (as in cloneNodeDeep): the callers
  // strip the copy in place, and a token or list shared with the original
  // would be stripped on the user's real file (audit F20 residual).
  let clone = ts.visitEachChild(
    node,
    (child) => cloneKeepingOriginal(child),
    undefined as unknown as ts.TransformationContext,
    freshNodeArrays,
    (token) => cloneKeepingOriginal(token)
  ) as T;
  if (clone === node) {
    clone = (ts.factory as unknown as { cloneNode<U extends ts.Node>(n: U): U }).cloneNode(node);
  }
  copyEqualsToken(clone, cloneKeepingOriginal);
  ts.setOriginalNode(clone, node);
  return clone;
}

/**
 * Non-mutating {@link stripPositions}: returns a synthetic deep copy (pos/end
 * -1) and leaves `node` — typically the user's real argument node — untouched.
 * Each copy keeps an `original` link to its source node.
 */
export function cloneWithoutPositions<T extends ts.Node>(node: T): T {
  return stripPositions(cloneKeepingOriginal(node));
}

/**
 * Non-mutating {@link stripCommentsDeep}: returns a synthetic, comment-free deep
 * copy and leaves `node` untouched. Each copy keeps an `original` link to its
 * source node.
 */
export function cloneWithoutComments<T extends ts.Node>(node: T): T {
  return stripCommentsDeep(cloneKeepingOriginal(node));
}

/**
 * {@link cloneWithoutComments} for the user's own code that a rewrite moves, `a` in `V.Eq.equals(a, b)`:
 * each copy has the place in the source map of the node it copies. An error about it is reported there.
 */
export function cloneMoved<T extends ts.Node>(node: T): T {
  const clone = cloneWithoutComments(node);
  const keepPlaces = (copy: ts.Node, from: ts.Node): void => {
    ts.setSourceMapRange(copy, ts.getSourceMapRange(from));
    const parts: ts.Node[] = [];
    ts.forEachChild(from, (part) => void parts.push(part));
    let at = 0;
    ts.forEachChild(copy, (part) => keepPlaces(part, parts[at++]));
  };
  keepPlaces(clone, node);
  return clone;
}

/**
 * Recursively strip all comment and position information from an AST subtree.
 *
 * Goes further than stripPositions: also clears comment ranges and synthetic
 * comment arrays to prevent TypeScript's printer from emitting stray comments
 * when real-position nodes are mixed with synthetic ones (e.g. after inlining
 * a macro-generated template with call-site argument nodes).
 *
 * MUTATES `node` and its descendants in place. For the user's real AST use
 * {@link cloneWithoutComments}.
 */
export function stripCommentsDeep<T extends ts.Node>(node: T): T {
  ts.setTextRange(node, { pos: -1, end: -1 });
  ts.setCommentRange(node, { pos: -1, end: -1 });
  ts.setSyntheticLeadingComments(node, undefined);
  ts.setSyntheticTrailingComments(node, undefined);
  // forEachChild reaches token children too (see stripPositions).
  ts.forEachChild(node, (child) => {
    stripCommentsDeep(child);
  });
  return node;
}

// =============================================================================
// jsValueToExpression — Convert runtime JS values to AST expressions
// =============================================================================

/**
 * Context interface for jsValueToExpression (subset of MacroContext).
 */
export interface JsValueContext {
  factory: ts.NodeFactory;
  reportError(node: ts.Node, message: string): void;
}

/**
 * Build an expression for a number, including the values that are not numeric
 * literals: negatives (and `-0`) need a prefix minus, `NaN`/`Infinity` are
 * identifiers. `factory.createNumericLiteral(-1)` asserts (deep review core #31).
 */
export function numberToExpression(factory: ts.NodeFactory, value: number): ts.Expression {
  if (Number.isNaN(value)) return factory.createIdentifier("NaN");
  if (value < 0 || Object.is(value, -0)) {
    return factory.createPrefixUnaryExpression(
      ts.SyntaxKind.MinusToken,
      numberToExpression(factory, -value)
    );
  }
  if (value === Infinity) return factory.createIdentifier("Infinity");
  return factory.createNumericLiteral(value);
}

/**
 * Build an expression for a bigint. `createBigIntLiteral` wants the source text
 * INCLUDING the `n` suffix; `value.toString()` alone prints a plain number.
 */
export function bigintToExpression(factory: ts.NodeFactory, value: bigint): ts.Expression {
  if (value < 0n) {
    return factory.createPrefixUnaryExpression(
      ts.SyntaxKind.MinusToken,
      factory.createBigIntLiteral(`${-value}n`)
    );
  }
  return factory.createBigIntLiteral(`${value}n`);
}

/** `Object.prototype.toString` tag — works across realms (comptime runs in a vm context). */
function toStringTag(value: object): string {
  return Object.prototype.toString.call(value);
}

/**
 * Whether `value` is a plain object (`{}` literal or `Object.create(null)`) in
 * ANY realm — `instanceof`/prototype identity checks fail for values coming out
 * of comptime's `vm` context.
 */
function isPlainObject(value: object): boolean {
  if (toStringTag(value) !== "[object Object]") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/** A property name for an object literal in which the property is called `key`. */
export function propertyNameFor(f: ts.NodeFactory, key: string): ts.PropertyName {
  // `{ __proto__: x }` sets the prototype; a computed key makes an own property.
  if (key === "__proto__") return f.createComputedPropertyName(f.createStringLiteral(key));
  return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)
    ? f.createIdentifier(key)
    : f.createStringLiteral(key);
}

/**
 * Convert a JavaScript value to a TypeScript AST expression.
 *
 * Handles: null, undefined, numbers (including negative, `-0`, Infinity, NaN),
 * strings, booleans, bigint, arrays, RegExp, Date, Map, Set and plain objects —
 * including values created in another realm (comptime's `vm` context).
 *
 * Anything else (functions, symbols, class instances, typed arrays, circular
 * structures) is reported via `ctx.reportError` and emitted as `undefined`,
 * never silently turned into `{}` (deep review core #30).
 *
 * @param ctx - Context providing factory and error reporting
 * @param value - The JS value to convert
 * @param errorNode - Node to report errors against (for non-serializable values)
 */
export function jsValueToExpression(
  ctx: JsValueContext,
  value: unknown,
  errorNode: ts.Node
): ts.Expression {
  return valueToExpression(ctx, value, errorNode, new Set());
}

function valueToExpression(
  ctx: JsValueContext,
  value: unknown,
  errorNode: ts.Node,
  inProgress: Set<object>
): ts.Expression {
  const f = ctx.factory;
  const fail = (what: string): ts.Expression => {
    ctx.reportError(errorNode, `Cannot serialize ${what} to AST`);
    return f.createIdentifier("undefined");
  };

  if (value === null) return f.createNull();
  if (value === undefined) return f.createIdentifier("undefined");
  if (typeof value === "number") return numberToExpression(f, value);
  if (typeof value === "string") return f.createStringLiteral(value);
  if (typeof value === "boolean") return value ? f.createTrue() : f.createFalse();
  if (typeof value === "bigint") return bigintToExpression(f, value);
  if (typeof value !== "object") return fail(`value of type ${typeof value}`);

  if (inProgress.has(value)) return fail("a circular structure");
  inProgress.add(value);
  try {
    const recurse = (v: unknown) => valueToExpression(ctx, v, errorNode, inProgress);
    const tag = toStringTag(value);

    if (Array.isArray(value)) {
      return f.createArrayLiteralExpression(value.map(recurse));
    }

    if (tag === "[object RegExp]") {
      const re = value as RegExp;
      return f.createNewExpression(f.createIdentifier("RegExp"), undefined, [
        f.createStringLiteral(re.source),
        f.createStringLiteral(re.flags),
      ]);
    }

    if (tag === "[object Date]") {
      return f.createNewExpression(f.createIdentifier("Date"), undefined, [
        numberToExpression(f, (value as Date).getTime()),
      ]);
    }

    if (tag === "[object Map]") {
      const entries = [...(value as Map<unknown, unknown>)].map(([k, v]) =>
        f.createArrayLiteralExpression([recurse(k), recurse(v)])
      );
      return f.createNewExpression(f.createIdentifier("Map"), undefined, [
        f.createArrayLiteralExpression(entries),
      ]);
    }

    if (tag === "[object Set]") {
      return f.createNewExpression(f.createIdentifier("Set"), undefined, [
        f.createArrayLiteralExpression([...(value as Set<unknown>)].map(recurse)),
      ]);
    }

    if (!isPlainObject(value)) {
      const ctorName = (value as { constructor?: { name?: unknown } }).constructor?.name;
      return fail(
        `an instance of ${typeof ctorName === "string" && ctorName ? ctorName : tag.slice(8, -1)}`
      );
    }

    const properties: ts.PropertyAssignment[] = [];
    for (const [key, val] of Object.entries(value)) {
      properties.push(f.createPropertyAssignment(propertyNameFor(f, key), recurse(val)));
    }
    return f.createObjectLiteralExpression(properties, true);
  } finally {
    inProgress.delete(value);
  }
}

// =============================================================================
// Shared printer and dummy source file utilities
// =============================================================================

let sharedPrinter: ts.Printer | undefined;
let sharedDummySourceFile: ts.SourceFile | undefined;

/**
 * Get a shared printer instance for converting AST nodes to source text.
 */
export function getPrinter(): ts.Printer {
  return (sharedPrinter ??= createCodePrinter({
    newLine: ts.NewLineKind.LineFeed,
  }));
}

/**
 * Get a dummy source file for printing synthetic nodes.
 *
 * When printing nodes that were created synthetically (not parsed from a file),
 * a source file context is still required by the printer.
 */
export function getDummySourceFile(): ts.SourceFile {
  return (sharedDummySourceFile ??= ts.createSourceFile(
    "__ast_utils_temp__.ts",
    "",
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS
  ));
}

/**
 * Print a node to source text, handling synthetic nodes that lack source positions.
 *
 * @param node - The AST node to print
 * @param sourceFile - Optional source file context (uses dummy if not provided)
 */
export function printNode(node: ts.Node, sourceFile?: ts.SourceFile): string {
  const printer = getPrinter();
  const sf = sourceFile ?? getDummySourceFile();

  if (ts.isExpression(node)) {
    return printer.printNode(ts.EmitHint.Expression, node, sf);
  }
  return printer.printNode(ts.EmitHint.Unspecified, node, sf);
}

// =============================================================================
// Condition expression evaluation helpers
// =============================================================================

/**
 * Split an expression on a top-level operator (not inside parentheses).
 */
export function splitTopLevel(expr: string, op: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";

  for (let i = 0; i < expr.length; i++) {
    if (expr[i] === "(") depth++;
    else if (expr[i] === ")") depth--;

    if (depth === 0 && expr.slice(i, i + op.length) === op) {
      parts.push(current);
      current = "";
      i += op.length - 1;
    } else {
      current += expr[i];
    }
  }

  parts.push(current);
  return parts;
}

/**
 * Find the index of the matching closing parenthesis.
 */
export function findMatchingParen(expr: string, start: number): number {
  let depth = 0;
  for (let i = start; i < expr.length; i++) {
    if (expr[i] === "(") depth++;
    else if (expr[i] === ")") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Get a nested value from an object using dot notation.
 *
 * @example
 * getNestedValue({ a: { b: 1 } }, "a.b") // => 1
 */
export function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.trim().split(".");
  let current: unknown = obj;

  for (const part of parts) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

/**
 * Evaluate a condition expression against a configuration object.
 *
 * Delegates to the shared condition grammar in `config-condition.ts`
 * (`&&`, `||`, `!`, parentheses, `==`/`===`/`!=`/`!==` against quoted strings,
 * numbers and keywords, dotted-path truthiness). A condition outside the
 * grammar THROWS `ConfigConditionError` rather than silently evaluating to
 * false and stripping code (deep review core #16).
 *
 * @param expr - The condition expression (e.g., "debug && platform === 'node'")
 * @param config - Configuration object to evaluate against
 */
export function evaluateConditionExpr(expr: string, config: Record<string, unknown>): boolean {
  return evaluateConfigCondition(expr, (p) => getNestedValue(config, p));
}

// =============================================================================
// Remove Expression — sentinel for statement-level macro erasure
// =============================================================================

const REMOVE_BRAND = "__typesugar_remove__";
const REMOVE_COMMENT = "__typesugar_remove_comment__";

/**
 * Create a `void 0` expression branded as a removal sentinel.
 *
 * Expression macros that act as statements (staticAssert, compileError, etc.)
 * return this instead of `undefined`. The transformer recognises the brand and
 * replaces the enclosing ExpressionStatement with a comment (if provided)
 * or strips it entirely.
 *
 * @param comment — optional replacement comment (e.g. `staticAssert("msg") ✓`)
 */
export function createRemoveExpression(
  factory: ts.NodeFactory,
  comment?: string
): ts.VoidExpression {
  const node = factory.createVoidExpression(factory.createNumericLiteral(0));
  (node as any)[REMOVE_BRAND] = true;
  if (comment) {
    (node as any)[REMOVE_COMMENT] = comment;
  }
  return node;
}

/**
 * Check whether a node is a removal sentinel created by `createRemoveExpression`.
 */
export function isRemoveExpression(node: ts.Node): boolean {
  return (node as any)[REMOVE_BRAND] === true;
}

/**
 * Get the replacement comment from a removal sentinel, if any.
 */
export function getRemoveComment(node: ts.Node): string | undefined {
  return (node as any)[REMOVE_COMMENT];
}

// =============================================================================
// isJSDocTagAtLineStart — real JSDoc tags vs. prose and fenced examples
// =============================================================================

/**
 * Whether a JSDoc tag sits at a real tag position: the `@` starts its comment
 * line (only whitespace and the leading `*` before it, or only whitespace
 * after `/**` on the comment's first line), and the line is not inside a
 * ``` / ~~~ code fence within that comment. A line-start tag after an
 * `@example`'s unfenced lines is real: JSDoc ends the example there.
 *
 * TypeScript's JSDoc parser treats any whitespace-preceded `@word` as a tag,
 * so prose ("Parsed from @opaque tag."), nested example comments
 * (` * /** @hkt *\/`) and fenced examples (` * @derive(Read)` between ```)
 * all come back from `ts.getJSDocTags`. Those must not dispatch macros.
 *
 * A tag with no real source position (synthetic) is accepted, as before.
 */
export function isJSDocTagAtLineStart(tag: ts.JSDocTag): boolean {
  return jsDocTagPosition(tag) === "line start";
}

/** Asks about the text of a file, once for each `word`: programs share files, and all ask the same. */
function askingText(
  find: (text: string, word: string) => boolean
): (file: ts.SourceFile, word: string) => boolean {
  const byFile = new WeakMap<ts.SourceFile, Map<string, boolean>>();
  return (file, word) => {
    const known = getOrCreateWeak(byFile, file, () => new Map<string, boolean>());
    let answer = known.get(word);
    if (answer === undefined) known.set(word, (answer = find(file.text, word)));
    return answer;
  };
}

/**
 * Is `word` anywhere in the file's text? Ask it before `file.statements`, for which a declaration
 * file may have to be parsed (PEP-072).
 */
export const mentions = askingText((text, word) => text.includes(word));

/**
 * Can `file` have `tag` ("@opaque") at a real tag position ({@link isJSDocTagAtLineStart})? Only
 * its text is read, as for {@link mentions}. It can be true of a file without one: in a string, or in a fenced example.
 */
export const mayHaveTag: (file: ts.SourceFile, tag: `@${string}`) => boolean = askingText(findsTag);

function findsTag(text: string, tag: string): boolean {
  for (let at = text.indexOf(tag); at >= 0; at = text.indexOf(tag, at + 1)) {
    const before = text.slice(text.lastIndexOf("\n", at) + 1, at);
    if (/^[ \t]*\*?[ \t]*$/.test(before)) return true;
    // On the line that opens the comment, which isn't itself in one. (After a `*` that is a
    // product, TypeScript gives the comment to no declaration.)
    if (/\/\*\*[ \t]*$/.test(before) && !isInCommentLine(before)) return true;
  }
  return false;
}

/**
 * Is what comes after `before`, the start of its line, in a comment that the line starts in or goes
 * on with? Of a declaration file only: in other code, a `*` there can be a product. (That of
 * `import * as x` can start a line in both.)
 */
export function isInCommentLine(before: string): boolean {
  return /^\s*(\*(?!\s*as\b)|\/\/)/.test(before) && !/\*\/|[\r\u2028\u2029]/.test(before);
}

/** What follows a JSDoc tag's name on its line: `Eq<Point>` for `@impl Eq<Point>`. */
export function textBesideTag(tag: ts.JSDocTag): string {
  const text = tag.getSourceFile().text.slice(tag.tagName.end);
  return /^[^\r\n]*?(?=\s*(?:\*+\/|[\r\n]|$))/.exec(text)![0].trim();
}

/**
 * Where a tag stands: at the start of a comment line, after something else on
 * its line, or in an example (a fence, backticks, a comment in a comment, or the text
 * of an `@example` or `@see`). Only the first is a real tag
 * ({@link isJSDocTagAtLineStart}).
 */
export function jsDocTagPosition(tag: ts.JSDocTag): "line start" | "mid-line" | "example" {
  if (tag.pos < 0) return "line start";
  let jsDoc: ts.Node | undefined = tag.parent;
  while (jsDoc && jsDoc.kind !== ts.SyntaxKind.JSDoc) jsDoc = jsDoc.parent;
  let root: ts.Node | undefined = jsDoc;
  while (root && root.kind !== ts.SyntaxKind.SourceFile) root = root.parent;
  if (!jsDoc || !root || jsDoc.pos < 0) return "line start";
  const text = (root as ts.SourceFile).text;
  const commentStart = jsDoc.pos;
  const tagPos = tag.pos;
  if (text.charCodeAt(tagPos) !== 64 /* @ */) return "line start";

  // What is before a tag on its own line.
  const startOfLine = (pos: number) => text.lastIndexOf("\n", pos - 1) + 1;
  const before = (pos: number) =>
    startOfLine(pos) <= commentStart
      ? text.slice(commentStart, pos).replace(/^\/\*\*/, "")
      : text.slice(startOfLine(pos), pos).replace(/^[ \t]*\*/, "");
  const lineStart = startOfLine(tagPos);
  const prefix = before(tagPos);
  // Code-fence state over the comment lines BEFORE the tag's line.
  let inFence = false;
  for (const rawLine of text.slice(commentStart, lineStart).split("\n")) {
    const line = rawLine
      .replace(/^[ \t]*\/\*\*/, "")
      .replace(/^[ \t]*\*/, "")
      .trimStart();
    // Not a line such as "```x```", which is code of its own.
    if (/^(?:`{3,}[^`]*$|~{3,})/.test(line)) inFence = !inFence;
  }
  // Not inside a fence: a real tag, even after an `@example` tag. In JSDoc an
  // `@example`'s content ends at the next line-start tag (TypeScript parses
  // it that way and an IDE renders it as a tag), so only a fence makes a
  // line-start `@derive` example code. Treating every tag after `@example`
  // as code silently dropped a real `@derive`/`@impl`/`@typeclass` written
  // below an example.
  // A second `*` is of a quoted comment, if one was opened above; else it is a bullet.
  const quoted =
    /^[ \t]*\*/.test(prefix) && text.slice(commentStart + 3, lineStart).includes("/**");
  if (inFence || quoted || prefix.includes("/**")) return "example";
  if (/^[ \t]*$/.test(prefix)) return "line start";
  if (hasOpenBackticks(prefix)) return "example";
  // The text of a tag runs to the next one that starts a line.
  for (const other of [...((jsDoc as ts.JSDoc).tags ?? [])].reverse()) {
    if (other.pos >= tagPos) continue;
    if (other.tagName.text === "example" || other.tagName.text === "see") return "example";
    if (/^[ \t]*$/.test(before(other.pos))) break;
  }
  return "mid-line";
}

/** Does `text` end inside code in backticks? Two backticks are closed by two. */
function hasOpenBackticks(text: string): boolean {
  let open = "";
  for (const [run] of text.matchAll(/`+/g)) {
    if (!open) open = run;
    else if (run === open) open = "";
  }
  return open !== "";
}

/**
 * The tags of the comments before the last one above `node`. TypeScript reads
 * only the last, so `ts.getJSDocTags` leaves these out.
 */
export function tagsOfEarlierComments(node: ts.Node): ts.JSDocTag[] {
  const comments = (node as { jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? [];
  return comments.slice(0, -1).flatMap((comment) => [...(comment.tags ?? [])]);
}

/** What to say of a tag that {@link tagsAfterOtherCode} gives, after its name. */
export const IGNORED_AFTER_OTHER_CODE =
  "is ignored here: TypeScript doesn't read a comment that is on the same line as the code before " +
  "it. Put the comment on a line of its own.";

/**
 * The tags of a comment between `node` and what is before it on the same line, such as the `{` of
 * its namespace: `{ /** @impl *\/ export const x`. TypeScript gives such a comment to nothing, so
 * `ts.getJSDocTags` leaves these out. They are of a file of their own, where they have the places
 * that they have in the source.
 */
export function tagsAfterOtherCode(node: ts.Node): readonly ts.JSDocTag[] {
  // One that a macro has made anew is in no file. It was asked about as it was written.
  const file = node.getSourceFile() as ts.SourceFile | undefined;
  if (!file || node.pos <= 0 || isSyntheticNode(node)) return [];
  const { text } = file;
  const comment = ts.getTrailingCommentRanges(text, node.pos)?.at(-1);
  if (!comment) return [];
  const start = node.getStart(file);
  // `x = 1; /** … */` at the end of a line is about the `x`.
  const isOfNode = text[node.pos - 1] === "{" || !/[\r\n]/.test(text.slice(comment.end, start));
  if (!isOfNode) return [];
  // The comment is the first thing of this text, so it does belong to a statement here.
  const blank = text.slice(0, node.pos).replace(/[^\r\n]/g, " ");
  const probe = ts.createSourceFile(
    file.fileName,
    `${blank}${text.slice(node.pos, start)}let x;`,
    file.languageVersion,
    true
  );
  return ts.getJSDocTags(probe.statements[0]);
}

// =============================================================================
// deriveTagNames — the derive list of a @derive JSDoc tag
// =============================================================================

/**
 * The names a `@derive` JSDoc tag lists: `@derive(Eq, Clone)` or
 * `@derive Eq, Clone`. A tag's comment runs to the
 * next tag, so only the leading list is the derive list: the parenthesized
 * part, or the comma-separated names that start the comment. Prose after it
 * ("@derive(Meta)" then a description line that mentions "Show") is
 * documentation, not more derives. The one parser for this syntax: the
 * derive macro's JSDoc arguments, instance scanning and method sugar all
 * read a tag through it, so they agree on what a type derives. This reads
 * the tag's syntax (which names the annotation lists), not what any type is.
 * Whether the tag is at a real tag position is the caller's check
 * ({@link isJSDocTagAtLineStart}).
 */
export function deriveTagNames(tag: ts.JSDocTag): string[] {
  const comment =
    typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
  return parseDeriveList(comment ?? "");
}

/** {@link deriveTagNames} over a tag's comment text. */
export function parseDeriveList(comment: string): string[] {
  const trimmed = comment.trim();
  if (!trimmed) return [];
  const list = /^\(([^)]*)\)|^([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*)/.exec(trimmed);
  const inner = list ? (list[1] ?? list[2]) : trimmed;
  return inner
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
