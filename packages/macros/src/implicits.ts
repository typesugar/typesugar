/**
 * Implicit Parameters — `= implicit()` default parameter pattern
 *
 * Provides automatic typeclass instance resolution at call sites.
 * Functions declare implicit parameters using `= implicit()` as a default value.
 * The transformer detects these at call sites by inspecting the callee's
 * declaration through TypeScript's type checker, then fills in the missing
 * arguments with resolved instances.
 *
 * No decorator. No global function registry. The type checker does the work.
 *
 * ## Example
 *
 * ```typescript
 * // Declare a function with implicit parameters:
 * function show<A>(a: A, S: Show<A> = implicit()): string {
 *   return S.show(a);
 * }
 *
 * // Call site — implicit param is filled in automatically:
 * show(42);
 * // Expands to: show(42, showNumber)   (the Show<number> instance in scope)
 *
 * // Explicit override still works:
 * show(42, customShow);
 * ```
 *
 * ## Automatic Propagation
 *
 * When inside a function with `= implicit()` params, those params become
 * available to nested calls (enclosing scope propagation):
 *
 * ```typescript
 * function outer<A>(a: A, S: Show<A> = implicit()): void {
 *   inner(a);  // S is automatically propagated to inner!
 * }
 *
 * function inner<A>(a: A, S: Show<A> = implicit()): void {
 *   console.log(S.show(a));
 * }
 *
 * // With custom instance — flows through:
 * outer(42, customShow);
 * // → inner gets customShow, not the global instance
 * ```
 *
 * @packageDocumentation
 */

import * as ts from "typescript";
import {
  defineExpressionMacro,
  globalRegistry,
  hasSourceText,
  isSyntheticNode,
} from "@typesugar/core";
import { MacroContext } from "@typesugar/core";
import { TS9001 } from "@typesugar/core";
import { getSuggestionsForTypeclass } from "@typesugar/core";
import {
  resolveInstance,
  resolveFromTypeclassHome,
  typeclassRefFromTypeName,
  sameTypeclassRef,
  type TypeclassRef,
  buildInstanceReferenceAt,
  findInstanceForArguments,
  restArgumentsFit,
} from "./instance-resolver.js";
import {
  isTypeReference,
  matchTypeParameters,
  mentions,
  mentionsTypeParameter,
  sameTypeArgument,
  servesFor,
  typeclassArguments,
  typeParameterUses,
  type WantedArgument,
} from "./type-arguments.js";
import type { ScannedInstance } from "./instance-scanner.js";
import { tryDeriveForFix, tryDeriveViaGeneric } from "./auto-derive.js";
import { declareInstanceFix, instanceTypeNodeAt, missingInstancesFix } from "./instance-fixes.js";
import {
  calledName,
  filledArguments,
  implicitCallTarget,
  isImplicitDefault,
  spreadWrittenOut,
  unfilledDefault,
  valueParameters,
} from "./implicit-params.js";
import { warnDerivedInPlace, notOwnedTypeHelp, primitiveInstanceHelp } from "./derived-in-place.js";
import {
  formatResolutionTrace,
  generateHelpFromTrace,
  type ResolutionAttempt,
  type ResolutionTrace,
} from "@typesugar/core";

export { isImplicitDefault, valueParameters };

// ============================================================================
// Types
// ============================================================================

/**
 * An `= implicit()` parameter of an enclosing function, which nested calls
 * receive instead of resolving their own instance (propagation).
 */
export interface ImplicitScopeEntry {
  /** The typeclass the parameter's type names, by declaration when the checker resolved it. */
  readonly typeclass: TypeclassRef;
  /** The parameter's typeclass argument (`A` in `S: Show<A>`), when the checker gave one. */
  readonly type?: ts.Type;
  /** The typeclass's other arguments (`B` in `Conv<A, B>`), when the checker gave them. */
  readonly rest?: readonly ts.Type[];
  /** That argument as written: compared only when the checker gave no `type`. */
  readonly typeText: string;
  /** The parameter: a fill-in names it, and records it ({@link implicitFillInTarget}). */
  readonly param: ts.ParameterDeclaration;
  readonly name: string;
}

/**
 * Implicit scope: the implicit parameters in scope at the current point in
 * the code, innermost last (for propagation through nested calls). Matched by
 * the typeclass's identity and the type through the checker, not by the text
 * `"Show<A>"` (PEP-060 item 13 wave 1).
 */
export interface ImplicitScope {
  readonly entries: readonly ImplicitScopeEntry[];
}

/**
 * The declaration each propagated `= implicit()` fill-in names: the fill-in
 * is a synthetic identifier, so specialization reads its target here rather
 * than resolving the name at the call (PEP-060 item 13, leftover c). Keyed by
 * the node (weakly), so it never outlives the expansion.
 */
const fillInTargets = new WeakMap<ts.Node, ts.Symbol>();

/** The declaration a propagated `= implicit()` fill-in names, if `node` is one. */
export function implicitFillInTarget(node: ts.Node): ts.Symbol | undefined {
  return fillInTargets.get(node);
}

// ============================================================================
// Detection Helpers
// ============================================================================

/**
 * Check if a function-like declaration has any `= implicit()` parameters.
 * Without a checker, whether it may have: any default that is a call counts,
 * since `implicit` can have another name (`export { implicit as auto }`).
 */
export function hasImplicitParams(
  decl: ts.SignatureDeclaration,
  checker?: ts.TypeChecker
): boolean {
  return decl.parameters.some(({ initializer }) =>
    checker
      ? isImplicitDefault(initializer, checker)
      : initializer !== undefined && calledName(initializer) !== undefined
  );
}

/**
 * Return the argument positions of parameters with `= implicit()` defaults
 * (a `this` parameter takes no position).
 */
export function getImplicitParamIndices(decl: ts.SignatureDeclaration): number[] {
  const indices: number[] = [];
  const params = valueParameters(decl);
  for (let i = 0; i < params.length; i++) {
    if (isImplicitDefault(params[i].initializer)) {
      indices.push(i);
    }
  }
  return indices;
}

// ============================================================================
// Scope Building
// ============================================================================

/**
 * Build an ImplicitScope from a function's `= implicit()` parameters.
 *
 * Used for propagation: when inside a function with implicit params,
 * those params become available to nested calls so that caller-provided
 * instances flow through without re-resolution. With a checker, each entry
 * records the typeclass by declaration and its argument as a type; without
 * one (or on synthetic nodes), the names as written.
 */
export function buildImplicitScopeFromDecl(
  decl: ts.SignatureDeclaration,
  checker?: ts.TypeChecker
): ImplicitScope {
  const entries: ImplicitScopeEntry[] = [];

  for (const param of decl.parameters) {
    if (!isImplicitDefault(param.initializer, checker)) continue;
    if (!param.type || !ts.isTypeReferenceNode(param.type)) continue;
    if (!ts.isIdentifier(param.name)) continue;

    // A parameter another macro rebuilt is asked about as it was written.
    const written = ts.getParseTreeNode(param.type, ts.isTypeReferenceNode);
    if (checker && written) {
      const typeclass = typeclassRefFromTypeName(checker, written.typeName);
      const [type, ...rest] = declaredArguments(checker, written, typeclass);
      if (!type) continue;
      entries.push({
        typeclass,
        type,
        rest,
        typeText: checker.typeToString(type),
        param,
        name: param.name.text,
      });
      continue;
    }

    const arg = param.type.typeArguments?.[0];
    if (!arg) continue;
    const { typeName } = param.type;
    entries.push({
      typeclass: { name: ts.isIdentifier(typeName) ? typeName.text : typeName.right.text },
      typeText: hasSourceText(arg) ? arg.getText() : "",
      param,
      name: param.name.text,
    });
  }

  return { entries };
}

/**
 * The type `node` denotes. A generic type named without its arguments, which
 * TypeScript has no type for, is its declared type: `Box` in `Functor<Box>`
 * stands for the constructor, as in an `@impl Functor<Box>` tag.
 */
function typeOfArgument(checker: ts.TypeChecker, node: ts.TypeNode): ts.Type {
  const type = checker.getTypeFromTypeNode(node);
  if (!(type.flags & ts.TypeFlags.Any) || !ts.isTypeReferenceNode(node)) return type;
  let symbol = checker.getSymbolAtLocation(node.typeName);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return symbol && symbol.flags & ts.SymbolFlags.Type && symbol.declarations?.length
    ? checker.getDeclaredTypeOfSymbol(symbol)
    : type;
}

/** {@link typeclassArguments} of a parameter's annotation as it is declared. */
function declaredArguments(
  checker: ts.TypeChecker,
  node: ts.TypeReferenceNode,
  typeclass: TypeclassRef
): ts.Type[] {
  const types = typeclassArguments(checker, checker.getTypeFromTypeNode(node), typeclass);
  const written = node.typeArguments ?? [];
  return Array.from({ length: Math.max(types.length, written.length) }, (_, i) => {
    const type = types[i];
    return written[i] && (!type || type.flags & ts.TypeFlags.Any)
      ? typeOfArgument(checker, written[i])
      : type;
  });
}

/**
 * The enclosing implicit parameters that provide what a call asks for: one, or
 * several that fit equally well (none is meant more than the other). `assumed`
 * when that rests on a type with `any` in it, which could be of any other type.
 *
 * The innermost one for the same typeclass and types, by identity, comes first.
 * Otherwise one whose type the call's was narrowed from ({@link isNarrowed}).
 * Text is compared only when the checker gave no type for the parameter; the
 * two are then written in one function.
 */
function findInImplicitScope(
  checker: ts.TypeChecker,
  scope: ImplicitScope,
  { typeclass, type, rest, readsAny }: ImplicitRequest
): { readonly entries: readonly ImplicitScopeEntry[]; readonly assumed: boolean } {
  const entries = [...scope.entries]
    .reverse()
    .filter((entry) => sameTypeclassRef(entry.typeclass, typeclass));
  const same = (own: ts.Type, wanted: ts.Type | undefined) =>
    wanted !== undefined && sameTypeArgument(checker, own, wanted);
  const exact = entries.find(
    (entry) =>
      (entry.type ? same(entry.type, type) : entry.typeText === checker.typeToString(type)) &&
      (entry.rest ?? []).every((own, n) => same(own, rest[n]?.type))
  );
  if (exact) return { entries: [exact], assumed: false };
  const uses = rest.length > 0 ? typeParameterUses(checker, typeclass).slice(1) : [];
  const fits = (own: ts.Type, wanted: ts.Type) =>
    same(own, wanted) || isNarrowed(checker, own, wanted, readsAny);
  const found: ImplicitScopeEntry[] = [];
  for (const entry of entries) {
    if (!entry.type || !fits(entry.type, type)) continue;
    const serves = (entry.rest ?? []).every((own, n) => {
      const wanted = rest[n];
      return !wanted?.type || fits(own, wanted.type) || servesFor(checker, own, wanted, uses[n]);
    });
    // An outer parameter for the same types is the same instance to the call.
    const inner = found.some(
      (f) =>
        same(entry.type!, f.type) && (entry.rest ?? []).every((own, n) => same(own, f.rest?.[n]))
    );
    if (serves && !inner) found.push(entry);
  }
  const unknown = unknownFlags(readsAny);
  const assumed = [type, ...rest.map((t) => t.type)].some(
    (t) => t && mentions(checker, t, unknown)
  );
  if (type.flags & unknown) return { entries: found, assumed };
  // A narrowed `B` of `B extends A` is an `A` too: the nearer type is meant.
  const nearer = (a: ImplicitScopeEntry, b: ImplicitScopeEntry) =>
    checker.isTypeAssignableTo(a.type!, b.type!) && !checker.isTypeAssignableTo(b.type!, a.type!);
  const nearest = found.filter((entry) => !found.some((other) => nearer(other, entry)));
  return { entries: nearest, assumed };
}

/**
 * The types that say nothing about a value: `any`, and `unknown` in a call
 * that `readsAny`, which has nothing to infer `A` from (`all(x)` for `all<A>(xs: A[])`).
 */
function unknownFlags(readsAny: boolean): ts.TypeFlags {
  return ts.TypeFlags.Any | (readsAny ? ts.TypeFlags.Unknown : 0);
}

/**
 * Is `type` what the checker says of a value of type `own` that was narrowed
 * (`A & string` after a `typeof` check, `NonNullable<A>`), awaited, or read
 * through `any`? Only for a type with a type parameter in it, which no other
 * instance can be for: a value of a concrete type may have an instance of its own.
 */
function isNarrowed(
  checker: ts.TypeChecker,
  own: ts.Type,
  type: ts.Type,
  readsAny: boolean
): boolean {
  if (!mentionsTypeParameter(checker, own)) return false;
  if (mentions(checker, type, unknownFlags(readsAny))) {
    return (
      checker.isTypeAssignableTo(type, own) || (readsAny && checker.isTypeAssignableTo(own, type))
    );
  }
  if (!mentionsTypeParameter(checker, type)) return false;
  const awaited = checker.getAwaitedType(own);
  return (
    checker.isTypeAssignableTo(type, own) ||
    (awaited !== undefined && checker.isTypeAssignableTo(type, awaited))
  );
}

/**
 * Does a value in `node` get its type `any` from a name that nothing declares
 * yet? A `let:` block's bindings are such names until the block is expanded;
 * what it expands to is checked again with their real types.
 */
function hasUnboundName(checker: ts.TypeChecker, node: ts.Node, depth = 0): boolean {
  if (isSyntheticNode(node)) return true;
  if (depth > 5 || ts.isTypeNode(node)) return false;
  if (!ts.isIdentifier(node)) {
    const member = ts.isPropertyAccessExpression(node) || ts.isPropertyAssignment(node);
    return (
      ts.forEachChild(node, (child) => {
        // The name of a member of an `any` has no symbol either.
        if (member && child === node.name && ts.isIdentifier(child)) return undefined;
        return hasUnboundName(checker, child, depth) || undefined;
      }) === true
    );
  }
  const symbol = ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);
  if (!symbol) return true;
  const { valueDeclaration } = symbol;
  if (!valueDeclaration || valueDeclaration.getSourceFile() !== node.getSourceFile()) return false;
  const decl = ts.isBindingElement(valueDeclaration)
    ? ts.walkUpBindingElementsAndPatterns(valueDeclaration)
    : valueDeclaration;
  if (ts.isVariableDeclaration(decl) && !decl.type) {
    const from = decl.initializer ?? forOfExpression(decl);
    return from !== undefined && hasUnboundName(checker, from, depth + 1);
  }
  // `x` in `xs.map((x) => f(x))`: its type comes from the call the function is passed to.
  const call = ts.isParameter(decl) && !decl.type && decl.parent.parent;
  return (
    !!call &&
    ts.isCallExpression(call) &&
    [call.expression, ...call.arguments].some(
      (part) => part !== decl.parent && hasUnboundName(checker, part, depth + 1)
    )
  );
}

function forOfExpression({ parent }: ts.VariableDeclaration): ts.Expression | undefined {
  return ts.isVariableDeclarationList(parent) && ts.isForOfStatement(parent.parent)
    ? parent.parent.expression
    : undefined;
}

// ============================================================================
// What a call asks for
// ============================================================================

/** What an `= implicit()` parameter asks for at a call: an instance of `typeclass` for `type`. */
interface ImplicitRequest {
  readonly typeclass: TypeclassRef;
  readonly type: ts.Type;
  /** The typeclass's other arguments (`string` in `Conv<number, string>`). */
  readonly rest: readonly WantedArgument[];
  /** An argument of the call is an `any`. */
  readonly readsAny: boolean;
}

/**
 * Reads what each `= implicit()` parameter of `decl` asks for at a call.
 *
 * `signature` is the call's own: the checker has put the call's type arguments
 * into it, so `S: Show<A>` reads `Show<number>` there, however `A` was found
 * (an argument, a callback's return type, the type the result is assigned to).
 * Without one (`f.call(self, x)` resolves to `call`), or for a typeclass the
 * host can't resolve, the type parameters are bound from the explicit type
 * arguments, and from the parameters' and arguments' types.
 */
function implicitRequests(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  decl: ts.SignatureDeclaration,
  args: readonly ts.Expression[],
  signature: ts.Signature | undefined
): (index: number) => ImplicitRequest | undefined {
  const checker = ctx.typeChecker;
  const params = valueParameters(decl);
  const typeAt = (symbol: ts.Symbol) => checker.getTypeOfSymbolAtLocation(symbol, callExpr);
  const own = (decl.typeParameters ?? []).map((p) => checker.getTypeAtLocation(p));
  const explicit = (parameter: ts.Type): ts.Type | undefined => {
    const arg = signature && callExpr.typeArguments?.[own.indexOf(parameter)];
    return arg && !isSyntheticNode(arg) ? typeOfArgument(checker, arg) : undefined;
  };
  const readsAny = args.some(
    (arg) => !isSyntheticNode(arg) && checker.getTypeAtLocation(arg).flags & ts.TypeFlags.Any
  );
  let passed: Map<ts.Type, ts.Type> | undefined;
  /** The type parameters that the call's arguments fix. */
  const byArguments = (): Map<ts.Type, ts.Type> => {
    if (passed) return passed;
    passed = new Map();
    const resolved = signature?.getParameters();
    params.forEach((param, i) => {
      if (!param.type || isImplicitDefault(param.initializer, checker)) return;
      const actual = resolved
        ? resolved[i] && typeAt(resolved[i])
        : args[i] && checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(args[i]));
      // What a callback takes is up to the call; what it gives fixes the type.
      const bind = (parameter: ts.Type, own: ts.Type | undefined, taken: boolean): void => {
        if (own && !taken && !passed!.has(parameter)) passed!.set(parameter, own);
      };
      if (actual)
        matchTypeParameters(checker, checker.getTypeFromTypeNode(param.type), actual, bind);
    });
    return passed;
  };
  /**
   * Does an argument of the call fix `parameter`, given that the call has
   * `type` for it? When its name is in an argument's declared type, however
   * deep (`Record<string, B>`): what matters is not what it matched there. Of
   * a callback that only takes one (`(b: B) => void`), a parameter without an
   * annotation says nothing, and `B` is `unknown`.
   */
  const isFixed = (parameter: ts.Type, type: ts.Type): boolean => {
    if (!own.includes(parameter)) return false;
    if (byArguments().has(parameter)) return true;
    const named = (node: ts.Node, taken: boolean): boolean => {
      if (ts.isIdentifier(node)) {
        return (
          checker.getSymbolAtLocation(node) === parameter.symbol &&
          !(taken && type.flags & ts.TypeFlags.Unknown)
        );
      }
      const inwards = taken || (ts.isParameter(node) && ts.isFunctionTypeNode(node.parent));
      return ts.forEachChild(node, (child) => named(child, inwards) || undefined) === true;
    };
    return params.some((param) => {
      if (!param.type || isImplicitDefault(param.initializer, checker)) return false;
      const written = ts.getParseTreeNode(param.type);
      return written !== undefined && named(written, false);
    });
  };
  return (index) => {
    const node = params[index].type;
    if (!node || !ts.isTypeReferenceNode(node)) return undefined;
    // The typeclass by identity, not by its local spelling: a renamed import
    // (`Eq as Equal`) or a re-exported alias (`typesugar`'s `Eq`, which is
    // `@typesugar/std`'s) is the same typeclass (CLAUDE.md "by identity").
    const typeclass = typeclassRefFromTypeName(checker, node.typeName);
    const inSignature = signature?.getParameters()[index];
    const atCall = inSignature ? typeclassArguments(checker, typeAt(inSignature), typeclass) : [];
    const declared = declaredArguments(checker, node, typeclass);
    const [type, ...rest] = declared.map((parameter, n) => {
      const actual = atCall[n];
      if (actual && !(actual.flags & ts.TypeFlags.Any)) return actual;
      const given = explicit(parameter) ?? byArguments().get(parameter);
      return given ?? (actual && isFixed(parameter, actual) ? actual : parameter);
    });
    if (!type) return undefined;
    return {
      typeclass,
      type,
      readsAny,
      rest: rest.map((actual, n) => {
        const parameter = declared[n + 1];
        return {
          type: actual === parameter && own.includes(parameter) ? undefined : actual,
          open: !callExpr.typeArguments && own.includes(parameter) && !isFixed(parameter, actual),
        };
      }),
    };
  };
}

// ============================================================================
// Call Site Transformation
// ============================================================================

/** {@link implicitCallTarget}, or undefined with a warning when the checker fails. */
export function functionCallTarget(
  ctx: MacroContext,
  callExpr: ts.CallExpression
): ts.SignatureDeclaration | undefined {
  try {
    return implicitCallTarget(ctx, callExpr);
  } catch (e) {
    ctx.reportWarning(
      callExpr,
      `implicit(): couldn't resolve the function called through .call() ` +
        `(${e instanceof Error ? e.message : String(e)}); its implicit parameters are not filled.`
    );
    return undefined;
  }
}

/**
 * The parameter `entry` names, when its name means that parameter at the
 * call (by symbol); `"shadowed"` when the name means another binding there;
 * undefined when the checker cannot say (a synthetic call or parameter).
 */
function implicitParamSymbol(
  ctx: MacroContext,
  entry: ImplicitScopeEntry,
  at: ts.Node
): ts.Symbol | "shadowed" | undefined {
  if (isSyntheticNode(at) || isSyntheticNode(entry.param)) return undefined;
  try {
    const own = ctx.typeChecker.getSymbolAtLocation(entry.param.name);
    const here = ctx.typeChecker.resolveName(entry.name, at, ts.SymbolFlags.Value, false);
    if (!own) return undefined;
    return here === own ? own : "shadowed";
  } catch (e) {
    ctx.reportWarning(
      at,
      `implicit(): couldn't check that '${entry.name}' means the enclosing implicit parameter ` +
        `here (${e instanceof Error ? e.message : String(e)}); passing it by name.`
    );
    return undefined;
  }
}

/** The name of an instance in scope for exactly the `wanted` types, if there is one. */
function instanceNameInScope(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  wanted: readonly WantedArgument[],
  at: ts.CallExpression
): string | undefined {
  const [{ type }] = wanted;
  const own = type && wanted.length === 1 ? resolveInstance(ctx, typeclass, type) : undefined;
  if (own?.kind === "resolved") return own.localName ?? own.exportName;
  const [candidate] = own?.candidates ?? [];
  if (candidate) return candidate.localName ?? candidate.exportName;
  return findInstanceForArguments(ctx, typeclass, wanted, at).found?.name;
}

/** A parameter's name for a message (a pattern as written). */
function parameterName(param: ts.ParameterDeclaration): string {
  return ts.isIdentifier(param.name) ? param.name.text : param.name.getText();
}

/**
 * The symbol of a type that is declared under a name and has no type
 * arguments, for deriving an instance from its declaration. An instantiation
 * (`Box<number>`) has none: its declared fields are type parameters.
 */
function declaredTypeSymbol(checker: ts.TypeChecker, type: ts.Type): ts.Symbol | undefined {
  if (type.aliasSymbol) return type.aliasTypeArguments ? undefined : type.aliasSymbol;
  if (isTypeReference(type) && checker.getTypeArguments(type).length > 0) return undefined;
  const named = ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.Enum;
  return type.symbol && type.symbol.flags & named ? type.symbol : undefined;
}

/**
 * Report each parameter the call leaves to a default that would run
 * typesugar's `implicit()`, or may, and that is not filled in
 * ({@link unfilledDefault}).
 */
function reportUnfilledDefaults(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  decl: ts.SignatureDeclaration
): void {
  valueParameters(decl).forEach((param, i) => {
    if (!ts.isIdentifier(param.name)) reportUnfilledElements(ctx, callExpr, param, i);
    const problem = unfilledDefault(param.initializer, ctx.typeChecker);
    if (!problem || i < filledArguments(ctx.typeChecker, callExpr.arguments).count) return;
    const what = `implicit(): '${parameterName(param)}' is not filled in here. Its default `;
    if (problem === "throws") {
      ctx.reportError(
        callExpr,
        `${what}does more than call typesugar's implicit(), so it would throw when it runs. ` +
          `Write '= implicit()' as the default, or pass the instance explicitly.`
      );
    } else {
      ctx.reportWarning(
        callExpr,
        `${what}calls a function named 'implicit' that isn't known to be typesugar's. If it is, ` +
          `re-export it instead: export { implicit } from "typesugar".`
      );
    }
  });
}

/**
 * Report each `S` of a parameter like `{ S = implicit() }` that the call's
 * argument doesn't have for sure: only whole parameters are filled in.
 */
function reportUnfilledElements(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  param: ts.ParameterDeclaration,
  index: number
): void {
  const checker = ctx.typeChecker;
  const { arguments: args } = callExpr;
  if (ts.isIdentifier(param.name) || args.slice(0, index + 1).some(ts.isSpreadElement)) return;
  const value = args[index] ?? param.initializer;
  if (!value || isSyntheticNode(value)) return;
  param.name.elements.forEach((element, i) => {
    if (ts.isOmittedExpression(element)) return;
    const { initializer: init, propertyName, name } = element;
    if (!isImplicitDefault(init, checker) && unfilledDefault(init, checker) !== "throws") return;
    const key = ts.isArrayBindingPattern(param.name) ? undefined : (propertyName ?? name);
    const given = checker
      .getTypeAtLocation(value)
      .getProperty(key ? (ts.isIdentifier(key) ? key.text : "") : String(i));
    if (given && !(given.flags & ts.SymbolFlags.Optional)) return;
    ctx.reportError(
      callExpr,
      `implicit(): '${name.getText()}' is not filled in here, because it is part of a ` +
        `destructured parameter, so its default would throw when it runs. Pass it explicitly, ` +
        `or make it a parameter of its own.`
    );
  });
}

/**
 * Transform a call expression by filling in missing `= implicit()` arguments.
 *
 * Resolution order for each implicit parameter:
 *   1. Enclosing scope (propagation from caller's own implicit params)
 *   2. Scope-based instance resolution (local, imported, or imported-module `@impl`)
 *   3. Generic auto-derivation
 *
 * Returns the rewritten call expression, or `undefined` if no transformation
 * is needed (callee has no implicit params, or all args already provided).
 */
export function transformImplicitsCall(
  ctx: MacroContext,
  callExpr: ts.CallExpression,
  enclosingScope?: ImplicitScope
): ts.Expression | undefined {
  let decl: ts.SignatureDeclaration | undefined;
  let resolvedSig: ts.Signature | undefined;
  try {
    resolvedSig = ctx.typeChecker.getResolvedSignature(callExpr);
    if (!resolvedSig) return undefined;
    decl = resolvedSig.getDeclaration() as ts.SignatureDeclaration | undefined;
  } catch {
    return undefined;
  }

  if (!decl || !decl.parameters) return undefined;

  reportUnfilledDefaults(ctx, callExpr, decl);

  const factory = ctx.factory;
  let newArgs: ts.Expression[] = [...callExpr.arguments];
  // The arguments that line up with `params`: all of them, except through
  // `f.call(thisArg, ...args)`, where `thisArg` is `f`'s `this`.
  let args: readonly ts.Expression[] = callExpr.arguments;
  if (!hasImplicitParams(decl, ctx.typeChecker)) {
    const target = functionCallTarget(ctx, callExpr);
    if (!target) return undefined;
    decl = target;
    // The resolved signature is `Function.prototype.call`'s: it says nothing
    // about `f`'s parameters, so type arguments are inferred from the
    // arguments themselves ({@link implicitRequests}).
    resolvedSig = undefined;
    args = callExpr.arguments.slice(1);
    if (callExpr.arguments.length === 0) newArgs.push(factory.createIdentifier("undefined"));
  }
  const params = valueParameters(decl);

  const filled = filledArguments(ctx.typeChecker, args);
  let providedArgs = filled.count;

  // Quick check: any unprovided params with = implicit()?
  const missing = params
    .slice(providedArgs)
    .find((p) => isImplicitDefault(p.initializer, ctx.typeChecker));
  if (!missing) return undefined;
  // `f(...args, S)`: when `args` turns out longer, it passes the last
  // parameter itself and the added argument is one too many, which is ignored.
  if (!filled.exact && params.length - providedArgs > 1) {
    const written = spreadWrittenOut(ctx, args);
    if (!written || params.indexOf(missing) < written.length) {
      ctx.reportError(
        callExpr,
        `implicit(): how many parameters the spread argument fills isn't known here, so the ` +
          `implicit parameter '${parameterName(missing)}' can't be filled. Pass the arguments one ` +
          `by one, or pass the instance explicitly.`
      );
      return undefined;
    }
    newArgs = written;
    providedArgs = written.length;
  }

  const requestFor = implicitRequests(ctx, callExpr, decl, args, resolvedSig);

  // Fill in missing implicit parameters
  for (let i = providedArgs; i < params.length; i++) {
    const param = params[i];
    if (!isImplicitDefault(param.initializer, ctx.typeChecker)) {
      // Non-implicit default — leave it alone but keep scanning; implicit
      // params may appear later (e.g. `f(a, n = 0, eq = implicit())`).
      newArgs.push(factory.createIdentifier("undefined"));
      continue;
    }

    let request: ImplicitRequest | undefined;
    try {
      request = requestFor(i);
    } catch (e) {
      ctx.reportError(
        callExpr,
        `implicit(): the type checker failed on what '${parameterName(param)}' needs here ` +
          `(${e instanceof Error ? e.message : String(e)}). Pass the instance explicitly.`
      );
      return undefined;
    }
    if (!request) {
      ctx.reportError(
        callExpr,
        `implicit(): the parameter '${parameterName(param)}' can't be filled: its type must be ` +
          `a typeclass applied to a type, such as Show<A>. Pass the argument explicitly.`
      );
      return undefined;
    }
    const { typeclass, type: concreteTsType, rest } = request;
    const typeclassSymbol = typeclass.symbol;
    const typeclassName = typeclass.name;
    const concreteType = ctx.typeChecker.typeToString(concreteTsType);
    // All the arguments, for a message: `string, string[]` in `Conv<string, string[]>`.
    const askedType = [
      concreteType,
      ...rest.map((t) => (t.type ? ctx.typeChecker.typeToString(t.type) : "unknown")),
    ].join(", ");
    const asked = `${typeclassName}<${askedType}>`;

    // 1. Check enclosing scope (propagation): the enclosing function's own
    //    implicit parameter for this typeclass and type, named where the
    //    call is. A local that shadows the parameter's name there would
    //    capture the bare name, so then it is resolved as if not in scope.
    const { entries, assumed } = enclosingScope
      ? findInImplicitScope(ctx.typeChecker, enclosingScope, request)
      : { entries: [], assumed: false };
    const [provided] = entries;
    const wanted = [{ type: concreteTsType, open: false }, ...rest];
    // An `any` is taken for the enclosing function's type. A `let:` block's
    // binding is checked once the block is expanded; anything else never is.
    const unsure = provided && assumed && !hasUnboundName(ctx.typeChecker, callExpr);
    const other =
      entries[1]?.name ??
      (unsure ? instanceNameInScope(ctx, typeclass, wanted, callExpr) : undefined);
    if (other) {
      ctx.reportError(
        callExpr,
        `implicit(): '${provided.name}' and '${other}' could both be the ${typeclassName} ` +
          `that '${parameterName(param)}' needs, because the type here is '${askedType}'. ` +
          `Pass the instance explicitly.`
      );
      return undefined;
    }
    if (unsure) {
      ctx.reportWarning(
        callExpr,
        `implicit(): the type here is '${askedType}', so '${provided.name}' (${typeclassName}<` +
          `${provided.typeText}>) is passed for '${parameterName(param)}' without knowing that ` +
          `it is the right one. Give the value a type, or pass the instance explicitly.`
      );
    }
    if (provided) {
      const paramSymbol = implicitParamSymbol(ctx, provided, callExpr);
      if (paramSymbol === "shadowed") {
        ctx.reportWarning(
          callExpr,
          `implicit(): the enclosing implicit parameter '${provided.name}' ` +
            `(${asked}) is shadowed here, so it is not passed on; ` +
            `the instance is resolved from scope instead. Rename the shadowing binding to pass it.`
        );
      } else {
        const ref = factory.createIdentifier(provided.name);
        if (paramSymbol) fillInTargets.set(ref, paramSymbol);
        newArgs.push(ref);
        continue;
      }
    }

    // 2. Resolve the instance from scope (PEP-052): an imported/local `@impl`/
    //    `@instance` value for this typeclass + concrete type. Recursive and
    //    registry-free — the file brings the instance into scope by importing it.
    //    Registry shape (CLAUDE.md): resolveInstance reads the live same-pass
    //    `getSynthesized` table alongside the pass-start scan.
    let instanceExpr: ts.Expression | undefined;
    let unread: readonly ScannedInstance[] = [];
    try {
      const lookUp = (t: ts.Type) => {
        let found = resolveInstance(ctx, typeclass, t, undefined, undefined, callExpr);
        // Then the typeclass's own package (see resolveFromTypeclassHome).
        if (!found && typeclassSymbol) {
          found = resolveFromTypeclassHome(ctx, typeclassSymbol, typeclass, t).result;
        }
        if (rest.length === 0 || !found) return found;
        // It compared the first type argument only.
        return found.kind === "resolved" && restArgumentsFit(ctx, typeclass, found, rest)
          ? found
          : undefined;
      };
      const findForArguments = (): boolean => {
        const result = findInstanceForArguments(ctx, typeclass, wanted, callExpr);
        if (result.ambiguous) return false;
        instanceExpr = result.found?.reference();
        unread = result.unread;
        return true;
      };
      // The whole of `Conv<number, string>` comes before a match by its first type.
      if (rest.length > 0 && !findForArguments()) return undefined;
      let r = instanceExpr ? undefined : lookUp(concreteTsType);
      // Literal arguments infer a literal type (`max(3, 7)`: `A` is `3 | 7`),
      // which no instance is declared for: retry with its base type
      // (`number`), widened by the checker (by the type's flags, not its
      // text), as method syntax widens a literal receiver.
      if (!r && !instanceExpr) {
        const widened = ctx.typeChecker.getBaseTypeOfLiteralType(concreteTsType);
        if (widened !== concreteTsType) r = lookUp(widened);
      }
      // Hygienic at the call: a parameter or local named like the instance
      // must not capture the fill-in (PR #119 review).
      if (r && r.kind === "resolved") instanceExpr = buildInstanceReferenceAt(ctx, r, callExpr);
      if (r && r.kind === "ambiguous") {
        ctx.reportError(
          callExpr,
          `Ambiguous ${typeclassName} instance for '${concreteType}' (implicit parameter ` +
            `${parameterName(param)}): ` +
            `${r.candidates.map((c) => c.localName ?? c.exportName).join(", ")}. ` +
            `Keep exactly one in scope, or pass the instance explicitly.`
        );
        return undefined;
      }
      if (!instanceExpr && rest.length === 0 && !findForArguments()) return undefined;
    } catch (e) {
      ctx.reportWarning(
        callExpr,
        `implicit(): looking up ${typeclassName}<${concreteType}> failed ` +
          `(${e instanceof Error ? e.message : String(e)}); trying to derive it.`
      );
    }
    if (instanceExpr) {
      newArgs.push(instanceExpr);
      continue;
    }

    // 3. Try auto-derivation via Generic (Scala 3-style)
    // Deprecated (TS9009): implicit() will find instances only.
    const derivationResult = tryDeriveViaGeneric(
      ctx,
      typeclass,
      concreteType,
      undefined,
      undefined,
      declaredTypeSymbol(ctx.typeChecker, concreteTsType)
    );
    if (derivationResult.expression) {
      const derived = derivationResult.expression;
      warnDerivedInPlace(ctx, callExpr, typeclassName, concreteType, false, () => {
        const instance = instanceTypeNodeAt(ctx, callExpr, typeclass, concreteTsType);
        return (
          instance &&
          declareInstanceFix(
            ctx,
            callExpr,
            instance,
            typeclass,
            concreteTsType,
            concreteType,
            derived
          )
        );
      });
      newArgs.push(derived);
      continue;
    }

    // 4. No instance found — compile error with resolution trace
    {
      const attempts: ResolutionAttempt[] = [
        {
          step: "enclosing-scope",
          target: asked,
          result: "not-found",
          reason: "not available in current implicit scope",
        },
        {
          step: "explicit-instance",
          target: asked,
          result: "not-found",
          reason: "no @impl/@instance value for this type in scope",
        },
      ];

      const trace: ResolutionTrace = {
        sought: asked,
        attempts,
        finalResult: "failed",
      };

      const traceNotes = formatResolutionTrace(trace);
      const missing = derivationResult.failedFieldTypes ?? [];
      const remedy = missingInstancesFix(ctx, typeclass, missing, tryDeriveForFix(ctx, typeclass));
      const helpMessage = remedy.help ?? generateHelpFromTrace(trace, typeclassName, concreteType);

      const builder = ctx
        .diagnostic(TS9001)
        .at(callExpr)
        .withArgs({ typeclass: typeclassName, type: askedType });

      for (const traceNote of traceNotes) {
        builder.note(traceNote);
      }
      builder.note(`implicit parameter: ${parameterName(param)}`);
      for (const { exportName, forTypeString } of unread) {
        const type = `${typeclassName}<${forTypeString}>`;
        builder.note(
          `'${exportName}' (@impl ${type}) could not be compared with this type: a tag's type ` +
            `arguments are read only when they are names or literals. Annotate it: ` +
            `const ${exportName}: ${type}`
        );
      }

      const tcSuggestions = getSuggestionsForTypeclass(typeclassName);
      const notOwned = notOwnedTypeHelp(ctx, concreteTsType, typeclassName, concreteType);
      const help =
        primitiveInstanceHelp(concreteTsType, typeclassName, concreteType, ctx.program) ??
        (notOwned ? `${helpMessage}\n    ${notOwned}` : helpMessage);
      if (tcSuggestions.length > 0 && !typeclassSymbol) {
        // Only when the typeclass itself isn't in scope (the instance is what's missing).
        builder.help(`${help}\n    Add: ${tcSuggestions[0].importStatement}`);
      } else {
        builder.help(help);
      }

      builder.fix(remedy.fix).emit();
      return undefined;
    }
  }

  return factory.updateCallExpression(
    callExpr,
    callExpr.expression,
    callExpr.typeArguments,
    newArgs
  );
}

// ============================================================================
// summonAll — Summon multiple instances at once
// ============================================================================

export const summonAllMacro = defineExpressionMacro({
  name: "summonAll",
  module: "typesugar",
  optOutFeature: "typeclasses",
  description: "Summon multiple typeclass instances as a tuple",
  // Resolves instances from THIS file's scope — never reuse another file's expansion.
  cacheable: false,

  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    _args: readonly ts.Expression[]
  ): ts.Expression {
    const typeArgs = callExpr.typeArguments;
    if (!typeArgs || typeArgs.length === 0) {
      ctx.reportError(
        callExpr,
        "summonAll requires type arguments, e.g., summonAll<[Show<Point>, Eq<Point>]>()"
      );
      return callExpr;
    }

    // Two spellings: the documented tuple form `summonAll<[Show<P>, Eq<P>]>()`
    // and the variadic form `summonAll<Show<P>, Eq<P>>()`. Each element is
    // resolved exactly like `summon<...>()` (scope instance, imported on
    // demand, else auto-derivation, else a diagnostic).
    const elements: readonly ts.TypeNode[] =
      typeArgs.length === 1 && ts.isTupleTypeNode(typeArgs[0])
        ? typeArgs[0].elements.map((e) => (ts.isNamedTupleMember(e) ? e.type : e))
        : typeArgs;

    const { summonInstanceExpression } =
      require("./typeclass.js") as typeof import("./typeclass.js");

    const summonedExprs: ts.Expression[] = [];
    let failed = false;
    for (const element of elements) {
      if (!ts.isTypeReferenceNode(element)) {
        ctx.reportError(
          element,
          "summonAll type arguments must be typeclass applications like Show<Point>"
        );
        failed = true;
        continue;
      }
      const expr = summonInstanceExpression(ctx, element, element);
      if (!expr) {
        failed = true;
        continue;
      }
      summonedExprs.push(expr);
    }

    if (failed) return callExpr;
    return ctx.factory.createArrayLiteralExpression(summonedExprs);
  },
});

// ============================================================================
// Register macros
// ============================================================================

globalRegistry.register(summonAllMacro);
