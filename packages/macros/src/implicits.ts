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
import { defineExpressionMacro, globalRegistry, isSyntheticNode } from "@typesugar/core";
import { MacroContext } from "@typesugar/core";
import { TS9001 } from "@typesugar/core";
import { getSuggestionsForTypeclass } from "@typesugar/core";
import {
  resolveInstance,
  resolveFromTypeclassHome,
  typeclassRefFromTypeName,
  sameTypeclassRef,
  type TypeclassRef,
  findEmittableInstanceByName,
  buildInstanceReferenceAt,
  buildModuleReferenceAt,
  buildImportedReference,
} from "./instance-resolver.js";
import { tryDeriveForFix, tryDeriveViaGeneric } from "./auto-derive.js";
import { declareInstanceFix, instanceTypeNodeAt, missingInstancesFix } from "./instance-fixes.js";
import { warnDerivedInPlace, notOwnedTypeHelp, primitiveInstanceHelp } from "./derived-in-place.js";
import {
  formatResolutionTrace,
  generateHelpFromTrace,
  type ResolutionAttempt,
  type ResolutionTrace,
} from "@typesugar/core";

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
  /** That argument as written: compared only when either side has no `type`. */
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
 * Check if an initializer expression is a call to `implicit()`.
 */
export function isImplicitDefault(init: ts.Expression | undefined): boolean {
  if (!init || !ts.isCallExpression(init)) return false;
  const expr = init.expression;
  return ts.isIdentifier(expr) && expr.text === "implicit";
}

/**
 * Check if a function-like declaration has any `= implicit()` parameters.
 */
export function hasImplicitParams(decl: ts.SignatureDeclaration): boolean {
  return decl.parameters.some((p) => isImplicitDefault(p.initializer));
}

/**
 * The parameters a call's arguments line up with: the declared parameters
 * without a leading `this` parameter, which is a type annotation and takes no
 * argument (`function f(this: T, x: A)` is called as `f(x)`).
 */
export function valueParameters(decl: ts.SignatureDeclaration): readonly ts.ParameterDeclaration[] {
  const first = decl.parameters[0];
  return first && ts.isIdentifier(first.name) && first.name.escapedText === "this"
    ? decl.parameters.slice(1)
    : decl.parameters;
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
    if (!isImplicitDefault(param.initializer)) continue;
    if (!param.type || !ts.isTypeReferenceNode(param.type)) continue;
    if (!ts.isIdentifier(param.name)) continue;

    const typeArgs = param.type.typeArguments;
    if (!typeArgs || typeArgs.length === 0) continue;

    let typeclass: TypeclassRef = {
      name: ts.isIdentifier(param.type.typeName)
        ? param.type.typeName.text
        : param.type.typeName.right.text,
    };
    let type: ts.Type | undefined;
    if (checker && !isSyntheticNode(param.type)) {
      typeclass = typeclassRefFromTypeName(checker, param.type.typeName);
      type = checker.getTypeFromTypeNode(typeArgs[0]);
    }
    entries.push({
      typeclass,
      type,
      typeText: typeArgs[0].getText(),
      param,
      name: param.name.text,
    });
  }

  return { entries };
}

/**
 * The enclosing implicit parameter that provides `typeclass` for `type`
 * (innermost first): the same typeclass by declaration, and the same type by
 * identity ({@link sameImplicitType}). Text is compared only when the checker
 * gave no type for a side.
 */
function findInImplicitScope(
  checker: ts.TypeChecker,
  scope: ImplicitScope,
  typeclass: TypeclassRef,
  type: ts.Type | undefined,
  typeText: string
): ImplicitScopeEntry | undefined {
  for (let i = scope.entries.length - 1; i >= 0; i--) {
    const entry = scope.entries[i];
    if (!sameTypeclassRef(entry.typeclass, typeclass)) continue;
    if (entry.type && type) {
      if (sameImplicitType(checker, entry.type, type)) return entry;
    } else if (entry.typeText === typeText) {
      return entry;
    }
  }
  return undefined;
}

/**
 * Whether an enclosing parameter's type is the type a nested call asks for.
 * By identity, not assignability: the checker interns primitives, unions and
 * instantiations of one generic, so the same type is the same object. Type
 * references (`Array<T>`) and unions are compared member by member, in case
 * the checker built an equal one twice. Assignability both ways would equate
 * an enum with `number` and two interfaces of one shape (`Point`, `Vec2`),
 * passing one type's instance where another's was asked for.
 */
function sameImplicitType(checker: ts.TypeChecker, a: ts.Type, b: ts.Type, depth = 0): boolean {
  if (a === b) return true;
  if (depth > 8) return false;
  if (a.isUnion() && b.isUnion()) {
    return (
      a.types.length === b.types.length &&
      a.types.every((m) => b.types.some((n) => sameImplicitType(checker, m, n, depth + 1)))
    );
  }
  const ref = ts.ObjectFlags.Reference;
  if (
    a.flags & ts.TypeFlags.Object &&
    b.flags & ts.TypeFlags.Object &&
    (a as ts.ObjectType).objectFlags & ref &&
    (b as ts.ObjectType).objectFlags & ref
  ) {
    const ra = a as ts.TypeReference;
    const rb = b as ts.TypeReference;
    if (ra.target !== rb.target) return false;
    const xa = checker.getTypeArguments(ra);
    const xb = checker.getTypeArguments(rb);
    return (
      xa.length === xb.length && xa.every((t, i) => sameImplicitType(checker, t, xb[i], depth + 1))
    );
  }
  return false;
}

// ============================================================================
// Instance Resolution
// ============================================================================

// ============================================================================
// AST Helpers
// ============================================================================

/**
 * Extract the concrete type argument from a parameter type based on a type parameter.
 *
 * For example:
 *   - declType: `T[]`, typeParam: `T`, resolvedType: `number[]` → `number`
 *   - declType: `Map<K, V>`, typeParam: `K`, resolvedType: `Map<string, number>` → `string`
 *   - declType: `T`, typeParam: `T`, resolvedType: `number` → `number`
 */
function extractTypeArgFromParam(
  declType: ts.TypeNode,
  typeParam: string,
  resolvedType: string
): string | undefined {
  // Simple type reference (e.g., T)
  if (ts.isTypeReferenceNode(declType)) {
    const name = ts.isIdentifier(declType.typeName) ? declType.typeName.text : undefined;
    if (name === typeParam) {
      return resolvedType;
    }
  }

  // Array type (e.g., T[])
  if (ts.isArrayTypeNode(declType)) {
    const elemType = declType.elementType;
    if (ts.isTypeReferenceNode(elemType)) {
      const name = ts.isIdentifier(elemType.typeName) ? elemType.typeName.text : undefined;
      if (name === typeParam) {
        // Extract element type from resolved array type
        if (resolvedType.endsWith("[]")) {
          return resolvedType.slice(0, -2);
        }
        // Handle Array<T> format
        const match = resolvedType.match(/^Array<(.+)>$/);
        if (match) {
          return match[1];
        }
      }
    }
  }

  return undefined;
}

// ============================================================================
// Call Site Transformation
// ============================================================================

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
/**
 * For `f.call(thisArg, ...args)`, the declaration of `f` when it has
 * `= implicit()` parameters. The checker resolves such a call to
 * `Function.prototype.call`, whose declaration has none, so without this
 * the implicits stay unfilled and are `undefined` at run time. Only an `f`
 * with one call signature, called through the standard library's `call` (not
 * an object's own `call` method), and with no spread arguments.
 */
export function functionCallTarget(
  ctx: MacroContext,
  callExpr: ts.CallExpression
): ts.SignatureDeclaration | undefined {
  const callee = callExpr.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "call") return undefined;
  if (isSyntheticNode(callee) || callExpr.arguments.some(ts.isSpreadElement)) return undefined;
  try {
    const signatures = ctx.typeChecker.getTypeAtLocation(callee.expression).getCallSignatures();
    if (signatures.length !== 1) return undefined;
    const target = signatures[0].getDeclaration() as ts.SignatureDeclaration | undefined;
    if (!target?.parameters || !hasImplicitParams(target)) return undefined;
    const call = ctx.typeChecker.getSymbolAtLocation(callee.name)?.declarations?.[0];
    if (!call || !ctx.program.isSourceFileDefaultLibrary(call.getSourceFile())) return undefined;
    return target;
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

  const factory = ctx.factory;
  const newArgs: ts.Expression[] = [...callExpr.arguments];
  // The arguments that line up with `params`: all of them, except through
  // `f.call(thisArg, ...args)`, where `thisArg` is `f`'s `this`.
  let args: readonly ts.Expression[] = callExpr.arguments;
  if (!hasImplicitParams(decl)) {
    const target = functionCallTarget(ctx, callExpr);
    if (!target) return undefined;
    decl = target;
    // The resolved signature is `Function.prototype.call`'s: it says nothing
    // about `f`'s parameters, so type arguments are inferred from the
    // arguments themselves (step 3 below).
    resolvedSig = undefined;
    args = callExpr.arguments.slice(1);
    if (callExpr.arguments.length === 0) newArgs.push(factory.createIdentifier("undefined"));
  }
  const params = valueParameters(decl);

  const providedArgs = args.length;
  if (providedArgs >= params.length) return undefined;

  // Quick check: any unprovided params with = implicit()?
  let hasImplicits = false;
  for (let i = providedArgs; i < params.length; i++) {
    if (isImplicitDefault(params[i].initializer)) {
      hasImplicits = true;
      break;
    }
  }
  if (!hasImplicits) return undefined;

  // Infer type parameter mappings using TypeChecker's inference
  const typeParamMap = new Map<string, string>();
  // Concrete ts.Type per type parameter (from the call's argument types), so the
  // implicit instance can be resolved from scope (PEP-052) rather than the registry.
  const typeParamTypeMap = new Map<string, ts.Type>();
  try {
    // 1. Explicit type arguments take priority
    if (callExpr.typeArguments && decl.typeParameters && args === callExpr.arguments) {
      for (let i = 0; i < callExpr.typeArguments.length; i++) {
        if (i < decl.typeParameters.length) {
          typeParamMap.set(decl.typeParameters[i].name.text, callExpr.typeArguments[i].getText());
          if (!isSyntheticNode(callExpr.typeArguments[i])) {
            typeParamTypeMap.set(
              decl.typeParameters[i].name.text,
              ctx.typeChecker.getTypeFromTypeNode(callExpr.typeArguments[i])
            );
          }
        }
      }
    }

    // 2. Use TypeChecker's resolved signature to get inferred type arguments
    // This handles complex cases like T[] -> number[], Map<K,V> -> Map<string,number>, etc.
    if (decl.typeParameters && resolvedSig) {
      const typeParamNames = new Set(decl.typeParameters.map((tp) => tp.name.text));
      const resolvedParams = resolvedSig.getParameters();

      for (let j = 0; j < Math.min(providedArgs, resolvedParams.length); j++) {
        const paramSymbol = resolvedParams[j];
        const paramType = ctx.typeChecker.getTypeOfSymbolAtLocation(paramSymbol, callExpr);
        const paramTypeStr = ctx.typeChecker.typeToString(paramType);

        const declParam = params[j];
        // `a: A`: the resolved signature's parameter type IS the inferred `A`
        // (or the explicit type argument). Keep the ts.Type, so the instance
        // is resolved by type below: the name-based fallback can't match an
        // instance for a type whose name prints with type arguments
        // (`Feature<Geometry, GeoJsonProperties>` for a bare `Feature`).
        if (
          declParam?.type &&
          ts.isTypeReferenceNode(declParam.type) &&
          !declParam.type.typeArguments &&
          ts.isIdentifier(declParam.type.typeName) &&
          typeParamNames.has(declParam.type.typeName.text) &&
          !typeParamTypeMap.has(declParam.type.typeName.text) &&
          ctx.isTypeReliable(paramType)
        ) {
          typeParamTypeMap.set(declParam.type.typeName.text, paramType);
        }
        if (declParam?.type) {
          // Try to extract type arguments for each type parameter from this parameter
          for (const tpName of typeParamNames) {
            if (!typeParamMap.has(tpName)) {
              const concreteType = extractTypeArgFromParam(declParam.type, tpName, paramTypeStr);
              if (concreteType && concreteType !== tpName) {
                typeParamMap.set(tpName, concreteType);
              }
            }
          }
        }
      }
    }

    // 3. Fallback: infer from provided arguments directly (handles simple cases)
    if (decl.typeParameters) {
      const typeParamNames = new Set(decl.typeParameters.map((tp) => tp.name.text));

      for (let i = 0; i < providedArgs && i < params.length; i++) {
        const param = params[i];
        const arg = args[i];

        // Simple type parameter reference (e.g., `value: A`)
        if (param.type && ts.isTypeReferenceNode(param.type)) {
          const paramTypeName = ts.isIdentifier(param.type.typeName)
            ? param.type.typeName.text
            : undefined;

          if (
            paramTypeName &&
            typeParamNames.has(paramTypeName) &&
            !typeParamMap.has(paramTypeName)
          ) {
            const argType = ctx.typeChecker.getTypeAtLocation(arg);
            const widenedType = ctx.typeChecker.getBaseTypeOfLiteralType(argType);
            let argTypeStr = ctx.typeChecker.typeToString(widenedType);

            // Handle {} or never types
            if (argTypeStr === "{}" || argTypeStr === "never") {
              const apparentType = ctx.typeChecker.getApparentType(argType);
              const apparentStr = ctx.typeChecker.typeToString(apparentType);
              if (apparentStr !== "{}" && apparentStr !== "never") {
                argTypeStr = apparentStr;
              } else if (ts.isArrayLiteralExpression(arg) && arg.elements.length > 0) {
                const elemType = ctx.typeChecker.getTypeAtLocation(arg.elements[0]);
                const elemBase = ctx.typeChecker.getBaseTypeOfLiteralType(elemType);
                argTypeStr = ctx.typeChecker.typeToString(elemBase) + "[]";
              }
            }

            typeParamMap.set(paramTypeName, argTypeStr);
            typeParamTypeMap.set(paramTypeName, widenedType);
          }
        }
      }
    }
  } catch (e) {
    // Degrade (fill what we can), but visibly — CLAUDE.md rule 3.
    ctx.reportWarning(
      callExpr,
      `implicit(): could not infer every type argument of this call ` +
        `(${e instanceof Error ? e.message : String(e)}); implicit instances are resolved ` +
        `from the type arguments that were inferred.`
    );
  }

  // Fill in missing implicit parameters
  for (let i = providedArgs; i < params.length; i++) {
    const param = params[i];
    if (!isImplicitDefault(param.initializer)) {
      // Non-implicit default — leave it alone but keep scanning; implicit
      // params may appear later (e.g. `f(a, n = 0, eq = implicit())`).
      newArgs.push(factory.createIdentifier("undefined"));
      continue;
    }

    if (!param.type || !ts.isTypeReferenceNode(param.type)) {
      newArgs.push(factory.createIdentifier("undefined"));
      continue;
    }

    const typeName = param.type.typeName;
    if (!ts.isIdentifier(typeName)) {
      newArgs.push(factory.createIdentifier("undefined"));
      continue;
    }

    // The typeclass by identity, not by its local spelling: a renamed import
    // (`Eq as Equal`) or a re-exported alias (`typesugar`'s `Eq`, which is
    // `@typesugar/std`'s) is the same typeclass (CLAUDE.md "by identity").
    let typeclass: TypeclassRef = { name: typeName.text };
    if (!isSyntheticNode(typeName)) {
      try {
        typeclass = typeclassRefFromTypeName(ctx.typeChecker, typeName);
      } catch (e) {
        ctx.reportWarning(
          callExpr,
          `implicit(): couldn't resolve the typeclass ${typeName.text} with the type checker ` +
            `(${e instanceof Error ? e.message : String(e)}); using the name as written.`
        );
      }
    }
    const typeclassSymbol = typeclass.symbol;
    const typeclassName = typeclass.name;
    const typeArgs = param.type.typeArguments;
    if (!typeArgs || typeArgs.length === 0) {
      newArgs.push(factory.createIdentifier("undefined"));
      continue;
    }

    const typeParamKey = typeArgs[0].getText();
    let concreteType = typeParamKey;
    if (typeParamMap.has(concreteType)) {
      concreteType = typeParamMap.get(concreteType)!;
    }
    // The concrete ts.Type for the type parameter (from the call's argument types),
    // used for scope-based instance resolution below.
    const concreteTsType = typeParamTypeMap.get(typeParamKey);

    const scopeKey = `${typeclassName}<${concreteType}>`;

    // 1. Check enclosing scope (propagation): the enclosing function's own
    //    implicit parameter for this typeclass and type, named where the
    //    call is. A local that shadows the parameter's name there would
    //    capture the bare name, so then it is resolved as if not in scope.
    const provided = enclosingScope
      ? findInImplicitScope(
          ctx.typeChecker,
          enclosingScope,
          typeclass,
          concreteTsType,
          concreteType
        )
      : undefined;
    if (provided) {
      const paramSymbol = implicitParamSymbol(ctx, provided, callExpr);
      if (paramSymbol === "shadowed") {
        ctx.reportWarning(
          callExpr,
          `implicit(): the enclosing implicit parameter '${provided.name}' ` +
            `(${typeclassName}<${concreteType}>) is shadowed here, so it is not passed on; ` +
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
    if (concreteTsType) {
      try {
        const lookUp = (t: ts.Type) => {
          let found = resolveInstance(ctx, typeclass, t, undefined, undefined, callExpr);
          // Then the typeclass's own package (see resolveFromTypeclassHome).
          if (!found && typeclassSymbol) {
            found = resolveFromTypeclassHome(ctx, typeclassSymbol, typeclass, t).result;
          }
          return found;
        };
        let r = lookUp(concreteTsType);
        // Literal arguments infer a literal type (`max(3, 7)`: `A` is `3 | 7`),
        // which no instance is declared for: retry with its base type
        // (`number`), widened by the checker (by the type's flags, not its
        // text), as method syntax widens a literal receiver.
        if (!r) {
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
              `${ts.isIdentifier(param.name) ? param.name.text : `#${i}`}): ` +
              `${r.candidates.map((c) => c.localName ?? c.exportName).join(", ")}. ` +
              `Keep exactly one in scope, or pass the instance explicitly.`
          );
          return undefined;
        }
      } catch (e) {
        ctx.reportWarning(
          callExpr,
          `implicit(): type-based lookup of ${typeclassName}<${concreteType}> failed ` +
            `(${e instanceof Error ? e.message : String(e)}); trying name-based scope lookup.`
        );
      }
    }
    // Name-based scope fallback for when the concrete `ts.Type` isn't available
    // (e.g. a synthetic/inferred type parameter): match a scanned in-scope instance
    // by its type-constructor name. Still scope-based — no process-global registry —
    // and never another module's non-exported member (not referenceable from here).
    if (!instanceExpr) {
      const hit = findEmittableInstanceByName(ctx, typeclass, concreteType, undefined, callExpr);
      if (hit) {
        instanceExpr =
          hit.specifier && hit.modulePath
            ? buildImportedReference(ctx, hit.exportName, hit.specifier)
            : buildModuleReferenceAt(ctx, hit.exportName, callExpr);
      }
    }
    if (instanceExpr) {
      newArgs.push(instanceExpr);
      continue;
    }

    // 3. Try auto-derivation via Generic (Scala 3-style)
    // Deprecated (TS9009): implicit() will find instances only.
    const derivationResult = tryDeriveViaGeneric(ctx, typeclass, concreteType);
    if (derivationResult.expression) {
      const derived = derivationResult.expression;
      warnDerivedInPlace(ctx, callExpr, typeclassName, concreteType, false, () => {
        const instance =
          concreteTsType && instanceTypeNodeAt(ctx, callExpr, typeclass, concreteTsType);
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
          target: scopeKey,
          result: "not-found",
          reason: "not available in current implicit scope",
        },
        {
          step: "explicit-instance",
          target: `${typeclassName}<${concreteType}>`,
          result: "not-found",
          reason: "no @impl/@instance value for this type in scope",
        },
      ];

      const trace: ResolutionTrace = {
        sought: `${typeclassName}<${concreteType}>`,
        attempts,
        finalResult: "failed",
      };

      const traceNotes = formatResolutionTrace(trace);
      const missing = derivationResult.failedFieldTypes ?? [];
      const remedy = missingInstancesFix(ctx, typeclass, missing, tryDeriveForFix(ctx, typeclass));
      const helpMessage = remedy.help ?? generateHelpFromTrace(trace, typeclassName, concreteType);

      const paramName = ts.isIdentifier(param.name) ? param.name.text : `param[${i}]`;

      const builder = ctx
        .diagnostic(TS9001)
        .at(callExpr)
        .withArgs({ typeclass: typeclassName, type: concreteType });

      for (const traceNote of traceNotes) {
        builder.note(traceNote);
      }
      builder.note(`implicit parameter: ${paramName}`);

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
