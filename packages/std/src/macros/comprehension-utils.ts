/**
 * Comprehension Utilities
 *
 * Shared types and helper functions for the `seq:/yield:` and `par:/yield:`
 * labeled block macros.
 */

import * as ts from "typescript";
import {
  isJavaScript,
  isSyntheticNode,
  isTypeNodeNameableAt,
  packageNameOfSourceFile,
  recordUndo,
  TS9225,
  TS9234,
  TS9235,
  typeclassModuleOf,
  typeToPortableTypeNode,
  type MacroContext,
} from "@typesugar/core";
import {
  BindingTypes,
  buildDottedReference,
  comprehensionBindSource,
  getDoInstanceModule,
  namesBoundAround,
  parCombinePassedOver,
  partsNotTaken,
  resolveDoNotationInstance,
  STD_FLATMAP,
  STD_PAR_COMBINE,
  untaggedDoText,
  type DoNotationMeta,
  type ResolvedDoNotationInstance,
} from "@typesugar/macros";

// ============================================================================
// Comprehension Step Types
// ============================================================================

/**
 * A monadic bind step: `name << expr` or `name << expr || fallback`
 *
 * Binds the result of a monadic expression to a name. For intermediate steps,
 * generates `.flatMap(name => ...)`. For the final step, generates `.map(name => ...)`.
 *
 * If `orElse` is present, wraps the expression with `.orElse(() => fallback)`.
 */
export interface BindStep {
  kind: "bind";
  /** The variable name to bind (or "_" for discarded results) */
  name: string;
  /** The monadic expression to bind */
  effect: ts.Expression;
  /** Optional fallback expression (from `<< expr || alt` or `<< expr ?? alt`) */
  orElse?: ts.Expression;
  /** Original AST node for error reporting */
  node: ts.Node;
}

/**
 * A pure map step: `name = expr`
 *
 * Computes a pure value from previous bindings without unwrapping a monadic type.
 * Generated as an IIFE: `((name) => continuation)(expr)`
 */
export interface MapStep {
  kind: "map";
  /** The variable name to bind */
  name: string;
  /** The pure expression to compute */
  expression: ts.Expression;
  /** Original AST node for error reporting */
  node: ts.Node;
}

/**
 * A guard/filter step: `if (cond) {}`
 *
 * Short-circuits the comprehension if the condition is false.
 * Generated as a ternary: `cond ? continuation : undefined`
 *
 * Note: Guards are only supported in monadic `seq:` blocks, not applicative `par:` blocks.
 */
export interface GuardStep {
  kind: "guard";
  /** The condition to check */
  condition: ts.Expression;
  /** Original AST node for error reporting */
  node: ts.Node;
}

/**
 * A group of parallel bindings nested inside a sequential comprehension.
 *
 * When `par: { ... }` appears inside a `seq:` block,
 * the steps are grouped together and executed in parallel (Promise.all or map/ap).
 */
export interface ParallelGroupStep {
  kind: "parallel-group";
  /** The bind/map steps to execute in parallel */
  steps: (BindStep | MapStep)[];
  /** The label used (for error messages) */
  label: string;
  /** Original AST node for error reporting */
  node: ts.Node;
}

/**
 * A step in a comprehension (seq: or par: block).
 */
export type ComprehensionStep = BindStep | MapStep | GuardStep | ParallelGroupStep;

// ============================================================================
// Yield Expression Extraction
// ============================================================================

/**
 * Check if an expression is a comma expression (e.g., `a, b, c`).
 * Comma expressions evaluate all operands but return only the last value.
 */
function isCommaExpression(expr: ts.Expression): boolean {
  return ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.CommaToken;
}

/**
 * Check if an expression looks like it was intended to be an object literal
 * but was parsed as a comma expression due to missing parentheses.
 *
 * Common mistake: `yield: { user, posts }` parses as `{ user, posts }` where
 * `user, posts` is a comma expression returning just `posts`, NOT an object literal.
 */
function looksLikeIntendedObjectLiteral(expr: ts.Expression): boolean {
  if (!isCommaExpression(expr)) return false;

  // Check if all parts of the comma expression are simple identifiers
  // This pattern strongly suggests the user meant to write an object literal shorthand
  const parts: ts.Expression[] = [];
  let current: ts.Expression = expr;

  while (
    ts.isBinaryExpression(current) &&
    current.operatorToken.kind === ts.SyntaxKind.CommaToken
  ) {
    parts.push(current.right);
    current = current.left;
  }
  parts.push(current);

  // If all parts are identifiers, this is almost certainly meant to be { a, b, c }
  return parts.every((p) => ts.isIdentifier(p));
}

/**
 * Extract the yield/return expression from a continuation block.
 *
 * Handles:
 * - Block with single expression statement: `yield: { expr }`
 * - Block with return statement: `yield: { return expr; }`
 * - Expression statement: `yield: expr`
 *
 * Detects common mistakes:
 * - Comma expressions that should be object literals: `yield: { a, b }`
 * - Nested blocks: `yield: { { a, b } }`
 */
export function extractReturnExpr(
  ctx: MacroContext,
  stmt: ts.Statement
): ts.Expression | undefined {
  if (ts.isBlock(stmt)) {
    const lastStmt = stmt.statements[stmt.statements.length - 1];
    if (stmt.statements.length > 1) {
      ctx.reportWarning(
        stmt,
        "yield: block has multiple statements; only the last expression is used. " +
          "Preceding statements will be discarded."
      );
    }
    if (lastStmt && ts.isExpressionStatement(lastStmt)) {
      const expr = lastStmt.expression;

      // Detect common mistake: `yield: { user, posts }` where user meant object literal
      if (looksLikeIntendedObjectLiteral(expr)) {
        ctx.reportError(
          lastStmt,
          "yield: block contains a comma expression, not an object literal. " +
            "Did you mean `yield: ({ user, posts })`? Use parentheses to create an object literal."
        );
        // Still return the expression so compilation can continue with a warning
        return expr;
      }

      return expr;
    }
    if (lastStmt && ts.isReturnStatement(lastStmt) && lastStmt.expression) {
      return lastStmt.expression;
    }

    // Detect nested block - user might have tried `yield: { { user, posts } }`
    // thinking double braces would create an object literal
    if (lastStmt && ts.isBlock(lastStmt)) {
      ctx.reportError(
        lastStmt,
        "yield: contains a nested block, not an object literal. " +
          "To return an object, use `yield: ({ user, posts })` with parentheses."
      );
      return undefined;
    }

    if (stmt.statements.length === 0) {
      ctx.reportError(stmt, "yield: block is empty. It must contain an expression.");
      return undefined;
    }

    ctx.reportError(stmt, "yield: block should contain a single expression or object literal");
    return undefined;
  }

  // `yield: <expr>` (e.g. `yield: ({ a, b })`) is the same as `yield: { <expr> }`.
  if (ts.isExpressionStatement(stmt)) {
    return stmt.expression;
  }

  ctx.reportError(
    stmt,
    "yield: must be followed by an expression (e.g. `yield: ({ a, b })`) or a block " +
      "containing one (`yield: { a + b }`)"
  );
  return undefined;
}

// ============================================================================
// Type Inference
// ============================================================================

/**
 * Infer the type constructor name from an expression's type.
 *
 * Used to determine which FlatMap instance to use and whether to emit
 * `.then()` for Promises, `Effect.flatMap()` for Effect, etc.
 *
 * @returns The type constructor name (e.g., "Array", "Promise", "Option", "Effect")
 */
/**
 * AST-only fallback for inferring the type constructor.
 *
 * Used when the TypeChecker fails or returns an uninformative `any` type.
 * Handles common patterns:
 *   - `Effect.succeed(...)` → "Effect"
 *   - `Promise.resolve(...)` → "Promise"
 *   - `Option.some(...)` → "Option"
 *   - `[1, 2, 3]` → "Array"
 *   - `new Promise(...)` → "Promise"
 */
function inferTypeConstructorFromAST(expr: ts.Expression): string | undefined {
  // `Effect.succeed(...)`, `Promise.resolve(...)`, etc. — use the receiver name
  if (ts.isCallExpression(expr)) {
    const callee = expr.expression;
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      return callee.expression.text;
    }
  }
  if (ts.isArrayLiteralExpression(expr)) return "Array";
  if (ts.isNewExpression(expr) && ts.isIdentifier(expr.expression)) {
    return expr.expression.text;
  }
  return undefined;
}

// ============================================================================
// Same-pass synthesized bindings
// ============================================================================

/**
 * Value bindings that a macro synthesizes in the CURRENT pass and whose type
 * constructor do-notation needs before the checker can see them — e.g.
 * `@service interface Database` generates `class DatabaseTag`, an Effect, so
 * `db << DatabaseTag` in the same file must infer "Effect" although the
 * checker (built from the pre-transform source) types `DatabaseTag` as `any`.
 *
 * SHAPE (per CLAUDE.md "Resolving things a macro just generated"): a LIVE
 * KEYED REGISTRY, written by the synthesizing macro as it expands and read by
 * `inferTypeConstructor` later in the same top-down pass — not a scan of the
 * pre-transform statements, which can never contain the synthesized name.
 * Only the ordinary declare-before-use constraint applies. It is consulted
 * only when the checker gives up (`any`) on a bare identifier, so a real
 * declaration always wins. Keyed by file, re-written on every expansion.
 *
 * Stored on `globalThis` so the writer (another package's macro, which may
 * load a different copy of this module — ESM vs CJS dist) and the reader
 * share one table.
 */
const SYNTHESIZED_KEY = Symbol.for("@typesugar/std.synthesizedTypeConstructors");
function synthesizedTable(): Map<string, Map<string, string>> {
  const g = globalThis as unknown as Record<symbol, Map<string, Map<string, string>> | undefined>;
  return (g[SYNTHESIZED_KEY] ??= new Map());
}

/** Record that `name` in `fileName` is a value of type constructor `brand`. */
export function registerSynthesizedTypeConstructor(
  fileName: string,
  name: string,
  brand: string
): void {
  const table = synthesizedTable();
  const before = table.get(fileName);
  table.set(fileName, new Map(before).set(name, brand));
  recordUndo(() => table.set(fileName, before ?? new Map()));
}

/** Look up a same-pass synthesized binding (see registerSynthesizedTypeConstructor). */
export function getSynthesizedTypeConstructor(fileName: string, name: string): string | undefined {
  return synthesizedTable().get(fileName)?.get(name);
}

/** What kind of value a comprehension is of: see {@link kindOfBind}. */
export interface BindKind {
  brand: string;
  type: ts.Type | undefined;
}

/**
 * What kind of value a comprehension is of, by its first bind: the brand
 * (`Array`, `Option`), and the type, for instance resolution by type
 * (`resolveDoNotationInstance`'s `valueType`). Undefined, and reported, when
 * neither can be told. Without a type (a synthetic node, a call that the
 * checker can't resolve), resolution goes by the brand alone.
 */
export function kindOfBind(ctx: MacroContext, bind: BindStep): BindKind | undefined {
  // A bind of a stored comprehension is typed as that comprehension's own bind.
  const { source, problem } = comprehensionBindSource(bind.effect, ctx.program);
  const bindings = new BindingTypes(ctx.program, { constructorOnly: true });
  let type: ts.Type | undefined;
  let hiding: ts.Identifier | undefined;
  let brand: string | undefined;
  try {
    type = bindings.typeOfBind(source);
    if (!type) {
      const outer = bindings.asOuter(source);
      hiding = outer?.name;
      if (outer && !(outer.type.flags & ts.TypeFlags.Any)) type = outer.type;
    }
    brand =
      (type && brandOfType(type, ctx.typeChecker)) ??
      inferTypeConstructor(source, ctx.typeChecker, ctx.sourceFile, ctx) ??
      type?.aliasSymbol?.name;
  } catch (error) {
    brand = brandWithoutChecker(source, error, ctx);
  }
  if (problem && (!type || hiding)) {
    ctx.reportError(bind.effect, problem);
    return undefined;
  }
  if (hiding) {
    ctx.reportWarning(
      bind.effect,
      `The type of this bind is not known: it is taken to be what it would be with the outer '${hiding.text}', ` +
        `which an enclosing comprehension hides. Rename one of the two.`
    );
  }
  if (!brand) {
    ctx.reportError(
      bind.effect,
      "Could not infer type constructor from expression. " +
        "Make sure the expression has a known type (Array, Promise, Option, etc.)"
    );
    return undefined;
  }
  return (type && arrayInsteadOf(ctx, type, brand)) ?? { brand, type };
}

/**
 * `Array`, where `type` is a `ReadonlyArray` that no instance in scope is for: it then gets the instance
 * that a mutable array gets. Either typeclass counts, so that a file's own instance for readonly arrays
 * is never mixed with one for `Array`.
 */
function arrayInsteadOf(ctx: MacroContext, type: ts.Type, brand: string): BindKind | undefined {
  const checker = ctx.typeChecker;
  // The checker's own test, of the declarations: it is true for `Array` and `ReadonlyArray` alone.
  if (brand === "Array" || !checker.isArrayType(type)) return undefined;
  const hasInstance = [STD_FLATMAP, STD_PAR_COMBINE].some((typeclass) =>
    resolveDoNotationInstance(ctx, typeclass, brand, undefined, undefined, type)
  );
  if (hasInstance) return undefined;
  // The global one, by its declaration: a file may have a class `Array`, with an instance.
  const array = builtinCalled(ctx, "Array");
  return { brand: "Array", type: array && checker.getDeclaredTypeOfSymbol(array) };
}

/** The type constructor that the syntax of `expr` shows, and a warning, when the checker threw `error`. */
function brandWithoutChecker(
  expr: ts.Expression,
  error: unknown,
  ctx?: Pick<MacroContext, "reportWarning">
): string | undefined {
  const fromAst = inferTypeConstructorFromAST(expr);
  // Degrading is fine, silently degrading is not (deep review #32).
  ctx?.reportWarning(
    expr,
    `do-notation: the type checker failed on this expression (${error instanceof Error ? error.message : String(error)}); ` +
      (fromAst
        ? `inferred '${fromAst}' from its syntax instead.`
        : `its type constructor could not be inferred.`)
  );
  return fromAst;
}

/**
 * The name of the type constructor of `type`: `Option` for an `Option<number>`. An object type has the
 * name of its alias, and a union the one it prints before a `<`: its alias's, or its first member's.
 * None for a union whose alias has no type parameters: what the bind calls, `Task` in `Task.load()`, may
 * say more ({@link kindOfBind}).
 *
 * An instance serves `type` by its declaration (`resolveDoNotationInstance`). The name says which one
 * is tried first, serves the types that can't be compared, and is what a message calls the type.
 */
function brandOfType(type: ts.Type, checker: ts.TypeChecker): string | undefined {
  const { symbol, aliasSymbol } = type;
  const { TypeLiteral, ObjectLiteral } = ts.SymbolFlags;
  if (aliasSymbol && symbol && symbol.flags & (TypeLiteral | ObjectLiteral))
    return aliasSymbol.name;
  return symbol?.name || checker.typeToString(type).match(/^(\w+)</)?.[1];
}

/**
 * Is `type` one that is only called like `brand`, a built-in type that std has instances for, such as a
 * file's own class `Array`? A part is enough to be the built-in one: `Promise<A> & { cancel(): void }`
 * is a promise. Without a type, or the library's types, the name decides.
 */
export function isNamesake(ctx: MacroContext, brand: string, type: ts.Type | undefined): boolean {
  if (!type || !(brand in STD_BRANDS)) return false;
  const builtin = builtinCalled(ctx, brand);
  const parts = type.isUnionOrIntersection() ? type.types : [type];
  return builtin !== undefined && !parts.some((part) => part.symbol === builtin);
}

/** The global interface of that name, whatever the name means in the file. */
function builtinCalled(ctx: MacroContext, name: string): ts.Symbol | undefined {
  return ctx.typeChecker.resolveName(name, undefined, ts.SymbolFlags.Interface, false);
}

export function inferTypeConstructor(
  expr: ts.Expression,
  typeChecker: ts.TypeChecker,
  sourceFile?: ts.SourceFile,
  ctx?: Pick<MacroContext, "reportWarning">
): string | undefined {
  // CLAUDE.md rule 3: a macro-generated node is outside the checker's
  // contract — use the AST-only inference for it instead of asking.
  if (isSyntheticNode(expr)) return inferTypeConstructorFromAST(expr);

  // TypeScript's checker can throw an internal TypeError when it encounters
  // unresolvable call expressions with object-literal arguments (e.g. when the
  // imported module can't be resolved — the call becomes an error call, and
  // contextual typing of the object literal trips a null-ref in
  // getContextualTypeForObjectLiteralElement).
  // Fall back to AST-based detection if the checker fails.
  let type: ts.Type;
  let brand: string | undefined;
  try {
    type = typeChecker.getTypeAtLocation(expr);
    brand = brandOfType(type, typeChecker);
  } catch (e) {
    return brandWithoutChecker(expr, e, ctx);
  }

  if (brand) return brand;

  // When the type is `any`, the expression might call a method on a macro-generated
  // namespace (e.g., Greeter.greet() from @service). The @service macro generates the
  // namespace in the same transform pass, so the type checker doesn't know about it yet.
  //
  // Fallback: scan the source file for an interface named X that has a method matching
  // the call. Extract the return type's type constructor from the type annotation.
  // This is generic — works for any type constructor (Effect, IO, Task, etc.), not
  // just Effect.
  const isAny = (type.flags & ts.TypeFlags.Any) !== 0;
  if (isAny && ts.isCallExpression(expr)) {
    const callee = expr.expression;
    if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
      const interfaceName = callee.expression.text;
      const methodName = callee.name.text;
      const sf = sourceFile ?? expr.getSourceFile?.();
      if (sf) {
        for (const stmt of sf.statements) {
          if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === interfaceName) {
            for (const member of stmt.members) {
              if (
                (ts.isMethodSignature(member) || ts.isPropertySignature(member)) &&
                ts.isIdentifier(member.name) &&
                member.name.text === methodName &&
                member.type
              ) {
                // Extract the type constructor from the return type annotation.
                // For `Effect.Effect<A>`, the type reference is a qualified name.
                // For `IO<A>`, it's a simple identifier.
                const returnType = member.type;
                if (ts.isTypeReferenceNode(returnType)) {
                  if (ts.isQualifiedName(returnType.typeName)) {
                    // Effect.Effect<A> → "Effect"
                    return returnType.typeName.left.getText(sf);
                  }
                  if (ts.isIdentifier(returnType.typeName)) {
                    // IO<A> → "IO"
                    return returnType.typeName.text;
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // A bare identifier the checker cannot type may be a binding a macro just
  // synthesized in this pass (`DatabaseTag` from `@service`): consult the
  // live same-pass registry (docs review r3 guides-a #6).
  if (isAny && ts.isIdentifier(expr)) {
    const sf = sourceFile ?? expr.getSourceFile?.();
    const synthesized = sf && getSynthesizedTypeConstructor(sf.fileName, expr.text);
    if (synthesized) return synthesized;
  }

  // Last resort: pure AST-based detection.
  // Useful when:
  //   - The TypeChecker returned `any` but the expression has a clear form like
  //     `Effect.succeed(...)` or `Promise.resolve(...)` (unresolvable imports,
  //     isolated test files without the module's declaration, etc.)
  //   - The type string doesn't match any known generic pattern
  return inferTypeConstructorFromAST(expr);
}

// ============================================================================
// Independence Validation (for par:)
// ============================================================================

/**
 * Collect all identifiers referenced in an expression (deep scan).
 * Used to validate that par: bindings are independent.
 */
export function collectReferencedIdentifiers(expr: ts.Expression): Set<string> {
  const refs = new Set<string>();

  // Names that are NOT value references (deep review #12): property names
  // after `.`, object-literal keys, and names bound by nested functions
  // (parameters shadow outer bindings within that function). Type positions
  // are skipped entirely.
  function bindingNames(name: ts.BindingName, out: Set<string>): void {
    if (ts.isIdentifier(name)) out.add(name.text);
    else
      for (const el of name.elements) {
        if (ts.isBindingElement(el)) bindingNames(el.name, out);
      }
  }

  function walk(node: ts.Node, shadowed: ReadonlySet<string>): void {
    if (ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node)) {
      if (!shadowed.has(node.text)) refs.add(node.text);
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      walk(node.expression, shadowed);
      return;
    }
    if (ts.isQualifiedName(node)) {
      walk(node.left, shadowed);
      return;
    }
    if (ts.isPropertyAssignment(node)) {
      if (ts.isComputedPropertyName(node.name)) walk(node.name.expression, shadowed);
      walk(node.initializer, shadowed);
      return;
    }
    if (ts.isShorthandPropertyAssignment(node)) {
      walk(node.name, shadowed);
      if (node.objectAssignmentInitializer) walk(node.objectAssignmentInitializer, shadowed);
      return;
    }
    if (ts.isFunctionLike(node)) {
      const inner = new Set(shadowed);
      for (const p of node.parameters) bindingNames(p.name, inner);
      if ((ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && node.name) {
        inner.add(node.name.text);
      }
      for (const p of node.parameters) if (p.initializer) walk(p.initializer, inner);
      if (ts.isMethodDeclaration(node) && ts.isComputedPropertyName(node.name)) {
        walk(node.name.expression, shadowed);
      }
      const body = (node as { body?: ts.Node }).body;
      if (body) walk(body, inner);
      return;
    }
    ts.forEachChild(node, (child) => walk(child, shadowed));
  }

  walk(expr, new Set());
  return refs;
}

// ============================================================================
// Code Generation Helpers
// ============================================================================

/**
 * Create an arrow function: `(param) => body`
 */
export function createArrowFn(
  factory: ts.NodeFactory,
  paramName: string,
  body: ts.Expression,
  paramType?: ts.TypeNode
): ts.ArrowFunction {
  const name = factory.createIdentifier(paramName);
  return factory.createArrowFunction(
    undefined,
    undefined,
    [factory.createParameterDeclaration(undefined, undefined, name, undefined, paramType)],
    undefined,
    factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    body
  );
}

/**
 * Array binding pattern for a destructured tuple of bind results:
 * `[a, b]`, with `_` discards emitted as holes (`[, b]`) — two `_` binders
 * would otherwise be a duplicate-parameter SyntaxError (deep review #11).
 */
export function createTupleBindingPattern(
  factory: ts.NodeFactory,
  names: readonly string[]
): ts.ArrayBindingPattern {
  return factory.createArrayBindingPattern(
    names.map((name) =>
      name === "_"
        ? factory.createOmittedExpression()
        : factory.createBindingElement(undefined, undefined, factory.createIdentifier(name))
    )
  );
}

/**
 * Create a method call: `expr.method(arg)`
 */
export function createMethodCall(
  factory: ts.NodeFactory,
  expr: ts.Expression,
  method: string,
  arg: ts.Expression
): ts.CallExpression {
  return factory.createCallExpression(
    factory.createPropertyAccessExpression(expr, factory.createIdentifier(method)),
    undefined,
    [arg]
  );
}

// ============================================================================
// In-memory-host instance fallback (PEP-052 Wave 3)
// ============================================================================

/**
 * Resolution-free fallback for the std builtin do-notation instances,
 * mirroring Wave 2's `syntaxModule` text fallback for labels: hosts that
 * cannot resolve modules (the playground package's in-memory host, virtual
 * file names) resolve nothing by scope, so when the file TEXTUALLY imports a
 * do marker, serve the builtin instance metadata directly. Covers only the
 * four std brands — anything else in a non-resolving host gets the TS9225
 * "no instance in scope" diagnostic (the docs playground compiles server-side
 * with real module resolution, so this is a robustness net, not the primary
 * path).
 */
type DoFallbackEntry = { exportName: string; doMeta?: DoNotationMeta };
type DoFallback = DoFallbackEntry & Pick<ResolvedDoNotationInstance, "specifier">;
type DoFallbackTable = Record<string, Partial<Record<"FlatMap" | "ParCombine", DoFallbackEntry>>>;

// The doMeta literals restate the `@do-methods` JSDoc tags on the instance
// declarations (flatmap-instances.ts / par-combine-instances.ts /
// effect's instances.ts) — a consistency test in pep052-do-scope.test.ts binds
// each entry to the parsed tag of its source declaration so they cannot
// drift silently.
const STD_BRANDS: DoFallbackTable = {
  Array: {
    FlatMap: { exportName: "flatMapArray" },
    ParCombine: { exportName: "parCombineArray" },
  },
  Promise: {
    FlatMap: {
      exportName: "flatMapPromise",
      doMeta: { bind: "then", map: "then", orElse: "catch", style: "method" },
    },
    ParCombine: {
      exportName: "parCombinePromise",
      doMeta: { bind: "flatMap", map: "then", all: "all", receiver: "Promise", style: "method" },
    },
  },
  Iterable: {
    FlatMap: {
      exportName: "flatMapIterable",
      doMeta: {
        bind: "flatMap",
        map: "map",
        style: "static",
        receiver: "flatMapIterable",
      },
    },
    ParCombine: { exportName: "parCombineIterable" },
  },
  AsyncIterable: {
    FlatMap: {
      exportName: "flatMapAsyncIterable",
      doMeta: {
        bind: "flatMap",
        map: "map",
        style: "static",
        receiver: "flatMapAsyncIterable",
      },
    },
    ParCombine: { exportName: "parCombineAsyncIterable" },
  },
};

const EFFECT_BRANDS: DoFallbackTable = {
  Effect: {
    FlatMap: {
      exportName: "flatMapEffect",
      doMeta: {
        bind: "flatMap",
        map: "map",
        orElse: "catchAll",
        style: "static",
        receiver: "Effect",
      },
    },
    ParCombine: {
      exportName: "parCombineEffect",
      doMeta: { bind: "flatMap", map: "map", all: "all", style: "static", receiver: "Effect" },
    },
  },
};

// Brands served per marker specifier: a file importing only the std marker
// must not receive the Effect instance (that would re-create the ambient
// leak this wave removes) — the effect marker serves both, mirroring its
// re-export list.
const DO_FALLBACK_BY_SPECIFIER: ReadonlyMap<string, DoFallbackTable[]> = new Map([
  ["@typesugar/std/syntax/do", [STD_BRANDS]],
  ["@typesugar/effect/syntax/do", [STD_BRANDS, EFFECT_BRANDS]],
]);

/**
 * The builtin instance a do marker import serves for `type`, whose name is `brand`, read from the
 * tables above, for imports the checker could not resolve only: where the
 * marker module is in the program, its instances are found by scope and by
 * typeclass identity, and this table is not consulted (PEP-060 item 13).
 */
export function resolveStdDoFallback(
  ctx: MacroContext,
  tcName: "FlatMap" | "ParCombine",
  brand: string,
  type: ts.Type | undefined
): DoFallback | undefined {
  if (isNamesake(ctx, brand, type)) return undefined;
  for (const stmt of ctx.sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (moduleResolves(ctx, stmt.moduleSpecifier)) continue;
    const tables = DO_FALLBACK_BY_SPECIFIER.get(stmt.moduleSpecifier.text);
    if (!tables) continue;
    for (const table of tables) {
      const entry = table[brand]?.[tcName];
      if (entry) return { ...entry, specifier: stmt.moduleSpecifier.text };
    }
  }
  return undefined;
}

/** Whether the checker resolves an import's module (a synthetic import: no). */
function moduleResolves(ctx: MacroContext, specifier: ts.StringLiteral): boolean {
  if (isSyntheticNode(specifier)) return false;
  try {
    return ctx.typeChecker.getSymbolAtLocation(specifier) !== undefined;
  } catch {
    return false; // the fallback serves what the checker can't answer for
  }
}

/**
 * The module with the do-notation instances for a package's types, for the
 * TS9225 help text. `@do-instance-module` tags say it too, but only when the
 * instances' declaration files are in the program: `effect`'s types come
 * without those of `@typesugar/effect`, and so do fp's from `@typesugar/fp/data`.
 *
 * Keyed by the package that declares the type: `effect` and `@typesugar/fp`
 * both have an `Option`. `types` are the ones that the module has an instance
 * for: for another, such as Effect's `Chunk`, the import would fix nothing.
 */
const DO_INSTANCE_MODULES: Record<string, { module: string; types: readonly string[] }> = {
  effect: {
    module: "@typesugar/effect/syntax/do",
    types: ["Effect", "Option", "Some", "None", "Either", "Left", "Right", "Stream", "STM"],
  },
  "@typesugar/fp": {
    module: "@typesugar/fp",
    types: ["Option", "Either", "Left", "Right", "List", "Cons", "Nil", "IO"],
  },
};

/** The module to import for a do-notation instance for a bind of `type`. */
function doInstanceModuleFor(
  ctx: MacroContext,
  brand: string,
  type: ts.Type | undefined
): string | undefined {
  const symbol = type && (type.aliasSymbol ?? type.getSymbol());
  const home = symbol && typeclassModuleOf(symbol);
  const known = home ? DO_INSTANCE_MODULES[home] : undefined;
  if (symbol && known) return known.types.includes(symbol.name) ? known.module : undefined;
  return getDoInstanceModule(ctx.program, brand, type);
}

/**
 * What a message calls `type`: its alias, or the type that it is made with. Undefined for a type
 * without one name, such as `{ a: number }` and `Ok<number> | Err<string>`.
 */
function nameOfType(type: ts.Type): string | undefined {
  if (type.aliasSymbol) return type.aliasSymbol.name;
  const [symbol, ...others] = new Set((type.isUnion() ? type.types : [type]).map((t) => t.symbol));
  // TypeScript's own names for what has none: `__type`, `__object`. A `__Task` of the user is `___Task`.
  return others.length > 0 || /^__(?!_)/.test(String(symbol?.escapedName))
    ? undefined
    : symbol?.name;
}

/** Are the instance's functions called with the values, not as the values' own methods? */
export function isStaticStyle(
  doMeta: DoNotationMeta | undefined
): doMeta is DoNotationMeta & { readonly receiver: string } {
  return doMeta?.style === "static" && !!doMeta.receiver;
}

/**
 * Report that nothing in scope says how to combine binds of `type` (TS9225), with the values that
 * would if they had an `@impl` tag. `par:` can go by a static `FlatMap` too.
 */
export function reportNoInstance(
  ctx: MacroContext,
  typeclass: "FlatMap" | "ParCombine",
  brand: string,
  bind: ts.Node,
  type: ts.Type | undefined
): void {
  const module = doInstanceModuleFor(ctx, brand, type);
  const { typeChecker: checker } = ctx;
  const name = type ? nameOfType(type) : brand;
  const isPrimitive = type && [type, ...(type.isUnion() ? type.types : [])].every((t) => !t.symbol);
  const isSeq = typeclass === "FlatMap";
  const own = untaggedDoText(ctx, isSeq ? STD_FLATMAP : STD_PAR_COMBINE, brand, type);
  const untagged =
    isSeq || own.notes.length > 0
      ? own
      : untaggedDoText(ctx, STD_FLATMAP, brand, type, isStaticStyle);
  const builder = ctx
    .diagnostic(TS9225)
    .at(bind)
    .withArgs({
      typeclass,
      brand: name ?? checker.typeToString(checker.getBaseTypeOfLiteralType(type!)),
    });
  if (isNamesake(ctx, brand, type)) {
    builder.note(`This '${brand}' isn't the built-in type of that name.`);
  }
  for (const note of untagged.notes) builder.note(note);
  builder
    .fix(untagged.fix)
    .help(
      untagged.help ??
        (module
          ? `Add \`import "${module}";\` to bring the ${brand} instance into scope.`
          : name
            ? `Import a module exporting an @impl ${typeclass}<${name}> instance, or declare one in this file.`
            : isPrimitive
              ? "No instance can be for it. `name = value`, with `=` for `<<`, binds a plain value."
              : `Give the type a name, \`type Name = …\`, and declare an @impl ${typeclass}<Name> instance for it.`)
    )
    .emit();
}

/** One bind alone has nothing to combine, so no `ParCombine` is missed (TS9234). */
const combines = (steps: readonly (BindStep | MapStep)[]) =>
  steps.filter((step) => step.kind === "bind").length > 1;

/**
 * Warn when `par:` found no `ParCombine` for its binds, of `kind`, and one in scope may be meant for
 * them (TS9234).
 */
export function warnParCombinePassedOver(
  ctx: MacroContext,
  at: ts.Node,
  steps: readonly (BindStep | MapStep)[],
  { brand, type }: BindKind
): void {
  if (!type || !combines(steps)) return;
  const found = parCombinePassedOver(ctx, brand, type);
  if (!found) return;
  const { instance, namedType } = found;
  ctx
    .diagnostic(TS9234)
    .at(at)
    .withArgs({ instance })
    .help(
      `To combine the binds with '${instance}', declare it for their type: ` +
        `\`@impl ParCombine<${type.aliasSymbol?.name ?? namedType ?? brand}>\`. To run them one after another, write them in \`seq:\`, not in \`par:\`.`
    )
    .emit();
}

/**
 * Warn when `par:` found an instance for a built-in type that isn't std's, and has no `all=`: std's
 * output for that type is used, and no function of the instance (TS9234).
 */
export function warnParCombineWithoutAll(
  ctx: MacroContext,
  at: ts.Node,
  steps: readonly (BindStep | MapStep)[],
  { exportName, resolved }: ResolvedDoNotationInstance
): void {
  const declaredIn = resolved.origin?.getSourceFile();
  if (!combines(steps) || !declaredIn) return;
  // The user's own, also in a file of std's package, such as its tests.
  const isLocal = declaredIn === ctx.sourceFile;
  if (!isLocal && packageNameOfSourceFile(declaredIn) === STD_PAR_COMBINE.module) return;
  ctx
    .diagnostic(TS9234)
    .at(at)
    .withArgs({ instance: exportName })
    .help(
      `Say what combines the binds with \`all=\` and \`receiver=\` in the instance's @do-methods tag, ` +
        `such as \`@do-methods all=all map=map style=static receiver=${exportName}\`, or remove the instance.`
    )
    .emit();
}

/**
 * Report the binds in `steps` that can hold a value that `instance` doesn't take (TS9235). For the
 * output that passes them to its functions: a method is called on the value, where TypeScript sees it.
 */
export function reportBindsNotTaken(
  ctx: MacroContext,
  typeclass: "FlatMap" | "ParCombine",
  instance: Pick<ResolvedDoNotationInstance, "exportName" | "takes">,
  steps: readonly ComprehensionStep[]
): void {
  if (!instance.takes) return;
  const bindings = new BindingTypes(ctx.program, { constructorOnly: true, withoutGuesses: true });
  for (const step of steps) {
    if (step.kind !== "bind") continue;
    const { effect } = step;
    let type: ts.Type | undefined;
    try {
      type = bindings.typeOfBind(comprehensionBindSource(effect, ctx.program).source);
    } catch (error) {
      ctx.reportWarning(
        effect,
        `The type checker failed on this bind (${error instanceof Error ? error.message : String(error)}), ` +
          `so whether '${instance.exportName}' takes its values isn't checked.`
      );
    }
    const parts = type ? partsNotTaken(instance, type) : [];
    if (parts.length === 0) continue;
    // `boolean` is a union of two: `true` and `false`.
    const { typeChecker: checker } = ctx;
    const types = parts.map((p) => checker.typeToString(checker.getBaseTypeOfLiteralType(p)));
    ctx
      .diagnostic(TS9235)
      .at(effect)
      .withArgs({
        typeclass,
        instance: instance.exportName,
        types: [...new Set(types)].map((name) => `'${name}'`).join(", "),
      })
      .emit();
  }
}

/**
 * Build the applicative combination for types with `.map` and `.ap` methods.
 *
 * Given binds [a << fa, b << fb, c << fc] and yield expr:
 *   fa.map(a => b => c => expr).ap(fb).ap(fc)
 *
 * Map steps are pure and don't depend on the binds (validated before), so
 * they are IIFEs around the yield expression.
 *
 * `b` and `c` are typed (`b: string`): `.map` types only `a`, and `.ap` comes
 * too late for TypeScript to infer the others from it.
 */
export function buildApplicativeChain(
  ctx: MacroContext,
  steps: readonly (BindStep | MapStep)[],
  returnExpr: ts.Expression
): ts.Expression {
  const { factory } = ctx;
  const [first, ...others] = steps.filter((s): s is BindStep => s.kind === "bind");
  const names = new Set(steps.map(({ name }) => name));
  let body = wrapInMapSteps(factory, steps, returnExpr);
  for (const bind of [...others].reverse()) {
    body = createArrowFn(factory, bind.name, body, mappedTypeNode(ctx, bind.effect, names));
  }
  body = createArrowFn(factory, first.name, body);

  return others.reduce<ts.Expression>(
    (chain, bind) => createMethodCall(factory, chain, "ap", bind.effect),
    createMethodCall(factory, first.effect, "map", body)
  );
}

/**
 * The type of what `value.map(…)` passes to its callback, or undefined when it
 * can't be told or written here. `names` are those the block binds, which
 * `typeof x` would mean in the block's output.
 */
function mappedTypeNode(
  ctx: MacroContext,
  value: ts.Expression,
  names: ReadonlySet<string>
): ts.TypeNode | undefined {
  const { program, sourceFile, typeChecker } = ctx;
  if (isJavaScript(sourceFile)) return undefined;
  const type = new BindingTypes(program).mappedFrom(value);
  const node = type && typeToPortableTypeNode(program, typeChecker, sourceFile, type, value);
  const hiddenValues = new Set([...names, ...namesBoundAround(value, program)]);
  return node && isTypeNodeNameableAt(typeChecker, node, value, { hiddenValues })
    ? node
    : undefined;
}

/**
 * An instance whose `@do-methods` names ITSELF (by its declared name) as the static receiver
 * (`style=static receiver=flatMapOption`: std's Iterable instances, fp's
 * Option/Either/IO/List instances) is called by name in the emitted chain,
 * but the user's file usually only imports the type/constructors (or a side-
 * effect marker), not the instance. Import it (aliased if the name is taken)
 * from the module it was resolved through when that module exports it: this
 * file's own import of it (`scoped.specifier`, set only for an exported hit),
 * so a user instance in `./instances` comes from `./instances` whatever its
 * brand. Otherwise (a non-exported local of the imported module, which the
 * resolver also accepts) from the module its `@do-instance-module` tag names,
 * and without one it is an error. An instance declared in this file (no
 * `modulePath` and no `specifier`) is already in scope and is left alone.
 */
export function importSelfReceiver(
  ctx: MacroContext,
  scoped: Omit<ResolvedDoNotationInstance, "doMeta" | "brand" | "resolved">,
  doMeta: DoNotationMeta,
  brand: string,
  bind: ts.Node
): DoNotationMeta {
  const ownName = scoped.declaredName ?? scoped.exportName;
  if (doMeta.style !== "static" || doMeta.receiver !== ownName) return doMeta;
  if (!scoped.modulePath && !scoped.specifier) return doMeta;
  const from = scoped.specifier ?? scoped.homeModule;
  if (!from) {
    ctx.reportError(
      bind,
      `The instance for '${brand}', '${scoped.exportName}', isn't exported by its module, so this file ` +
        `can't call it. Export it, or name the module that does with @do-instance-module.`
    );
    return doMeta;
  }
  // `Boxes.box`, of an exported namespace, is read from the import of `Boxes`.
  const [imported, ...members] = scoped.exportName.split(".");
  const receiver = [ctx.ensureImport(imported, from).text, ...members].join(".");
  return { ...doMeta, receiver };
}

/**
 * Create a static call: `Receiver.method(fa, arg)`
 *
 * The `@do-methods style=static receiver=X` emission form (PEP-052 Wave 3) —
 * used by instances like Effect whose combinators are static functions taking
 * the container first (preserving E/R type inference), not receiver methods.
 */
export function createStaticCall(
  factory: ts.NodeFactory,
  receiver: string,
  method: string,
  fa: ts.Expression,
  arg: ts.Expression
): ts.CallExpression {
  return factory.createCallExpression(
    factory.createPropertyAccessExpression(
      buildDottedReference(factory, receiver),
      factory.createIdentifier(method)
    ),
    undefined,
    [fa, arg]
  );
}

/**
 * Style-aware call from `@do-methods` metadata: `Receiver.method(fa, arg)`
 * when the instance declares `style=static receiver=R`, `fa.method(arg)`
 * otherwise. The single dispatch point for do-notation emission style —
 * every emitter (bind/map chains, orElse wraps, parallel joins) goes through
 * here so the static-call contract lives in one place.
 */
export function createStyleAwareCall(
  factory: ts.NodeFactory,
  doMeta: DoNotationMeta,
  method: string,
  fa: ts.Expression,
  arg: ts.Expression
): ts.CallExpression {
  if (isStaticStyle(doMeta)) {
    return createStaticCall(factory, doMeta.receiver, method, fa, arg);
  }
  return createMethodCall(factory, fa, method, arg);
}

/**
 * Metadata-driven parallel join from `@do-methods all=… receiver=…`:
 * `Receiver.all([e1, e2, …])` followed by a style-aware mapping continuation
 * over the destructured results:
 *
 * - Promise (`map=then all=all receiver=Promise`, method style):
 *   `Promise.all([a, b]).then(([a, b]) => body)`
 * - Effect (`map=map all=all receiver=Effect`, static style):
 *   `Effect.map(Effect.all([a, b]), ([a, b]) => body)`
 *
 * Shared by top-level `par:` emission and nested parallel groups inside
 * `seq:` chains. Callers must ensure `doMeta.all` and
 * `doMeta.receiver` are set.
 */
export function createMetadataJoin(
  factory: ts.NodeFactory,
  doMeta: DoNotationMeta,
  binds: Array<{ name: string; effect: ts.Expression }>,
  body: ts.Expression,
  /**
   * How to continue from the joined effect. Defaults to the ParCombine
   * instance's own `map`. A nested `par:` inside `seq:` whose body is itself
   * an effect passes the FlatMap instance's bind method/style instead, so the
   * result is flattened rather than nested (deep review #9).
   */
  continuation?: { meta: DoNotationMeta; method: string }
): ts.Expression {
  const join = factory.createCallExpression(
    factory.createPropertyAccessExpression(
      buildDottedReference(factory, doMeta.receiver!),
      factory.createIdentifier(doMeta.all!)
    ),
    undefined,
    [factory.createArrayLiteralExpression(binds.map((b) => b.effect))]
  );
  const destructuredParam = factory.createParameterDeclaration(
    undefined,
    undefined,
    createTupleBindingPattern(
      factory,
      binds.map((b) => b.name)
    )
  );
  const arrow = factory.createArrowFunction(
    undefined,
    undefined,
    [destructuredParam],
    undefined,
    factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    body
  );
  if (continuation) {
    return createStyleAwareCall(factory, continuation.meta, continuation.method, join, arrow);
  }
  return createStyleAwareCall(factory, doMeta, doMeta.map, join, arrow);
}

/**
 * Combine INDEPENDENT binds through a FlatMap instance, one after another:
 * `F.flatMap(fa, a => F.flatMap(fb, b => F.map(fc, c => body)))` (style-aware).
 *
 * The `par:` fallback for brands that have a static-style FlatMap instance
 * but no ParCombine (fp's Option/Either/IO/List): their values carry no
 * `.map`/`.ap` methods (`Some(1)` erases to `1`), so the generic
 * `fa.map(...).ap(fb)` chain throws at runtime. For independent binds a
 * monadic chain computes the same result as the applicative one for these
 * brands (none of them accumulates errors); the independence check has
 * already run. `bodyIsEffect` says whether `body` is already an `F<_>` (a
 * nested `par:` group continuing a `seq:` chain), so the innermost call uses
 * the bind method instead of `map`.
 */
export function createSequentialBinds(
  factory: ts.NodeFactory,
  doMeta: DoNotationMeta,
  binds: Array<{ name: string; effect: ts.Expression }>,
  body: ts.Expression,
  bodyIsEffect = false
): ts.Expression {
  let inner = body;
  let innerIsEffect = bodyIsEffect;
  for (let i = binds.length - 1; i >= 0; i--) {
    inner = createStyleAwareCall(
      factory,
      doMeta,
      innerIsEffect ? doMeta.bind : doMeta.map,
      binds[i].effect,
      createArrowFn(factory, binds[i].name, inner)
    );
    innerIsEffect = true;
  }
  return inner;
}

/**
 * Create an IIFE: `((param) => body)(arg)`
 *
 * Used for pure map steps to inline computations.
 */
export function createIIFE(
  factory: ts.NodeFactory,
  paramName: string,
  body: ts.Expression,
  arg: ts.Expression
): ts.CallExpression {
  return factory.createCallExpression(
    factory.createParenthesizedExpression(createArrowFn(factory, paramName, body)),
    undefined,
    [arg]
  );
}

/** `body` with the pure map steps (`name = expr`) of `steps` around it, the first one outermost. */
export function wrapInMapSteps(
  factory: ts.NodeFactory,
  steps: readonly (BindStep | MapStep)[],
  body: ts.Expression
): ts.Expression {
  return steps.reduceRight(
    (inner, step) =>
      step.kind === "map" ? createIIFE(factory, step.name, inner, step.expression) : inner,
    body
  );
}
