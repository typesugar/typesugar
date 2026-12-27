/**
 * Implicit Parameters — `= implicit()` default parameter pattern
 *
 * Provides automatic typeclass instance resolution at call sites.
 * Functions declare implicit parameters using `= implicit()` as a default value, or
 * with the type `Implicit<…>` where there are no defaults (an overload, a `.d.ts`).
 * The transformer detects these at calls and at `new` by inspecting the callee's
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
import type { DiagnosticFix, MacroContext } from "@typesugar/core";
import { TS9001 } from "@typesugar/core";
import { getSuggestionsForTypeclass } from "@typesugar/core";
import { reportAmbiguousField, reportFieldUses } from "./field-warnings.js";
import { buildFound } from "./instance-emission.js";
import {
  findDeciding,
  findForArguments,
  findInstance,
  foundText,
  isFound,
  isOnlyMissing,
  nameOf,
  othersOf,
} from "./instance-lookup.js";
import type { Failure } from "./instance-lookup.js";
import {
  derivationNotes,
  reportBroughtInParts,
  fieldsRemedy,
  reportFailure,
  forWholeNotes,
  untaggedText,
  elsewhereText,
  type FailureText,
} from "./instance-messages.js";
import {
  typeclassRefFromTypeName,
  sameTypeclassRef,
  type TypeclassRef,
  findInstanceForArguments,
  findNearInstances,
} from "./instance-resolver.js";
import {
  matchTypeParameters,
  mentions,
  mentionsTypeParameter,
  namesType,
  isEmptyValue,
  holds,
  servesFor,
  typeclassArguments,
  typeParameterUses,
  typesToTry,
  type WantedArgument,
} from "./type-arguments.js";
import { isSameType, isTypeReference } from "./same-type.js";
import { BindingTypes } from "./binding-types.js";
import { reportUndefinedInstances } from "./unfilled-implicits.js";
import type { ScannedInstance } from "./instance-scanner.js";
import { canBeDerived, tryDeriveForFix, tryDeriveViaGeneric } from "./auto-derive.js";
import type { InstanceType } from "./generic-instance.js";
import type { AskedIn } from "./instances-elsewhere.js";
import { reportOtherInstance } from "./previous-answers.js";
import { isRefusedCall, reportRefusedCall, reportUnknownResult } from "./deciding-messages.js";
import { declareInstanceFix, instanceTypeNodeAt, type TryDerive } from "./instance-fixes.js";
import {
  insideImplicitType,
  isImplicitDefault,
  isImplicitParameter,
  isRequiredArgument,
  type NamedTypeNode,
  typeclassNodeOf,
  typeNameOf,
} from "./implicit-names.js";
import {
  decidingArguments,
  type FillableCall,
  filledArguments,
  hasImplicitParams,
  implicitCallTarget,
  isFillableCall,
  spreadWrittenOut,
  valueParameters,
  writtenArguments,
} from "./implicit-params.js";
import { warnDerivedInPlace, notOwnedTypeHelp, primitiveInstanceHelp } from "./derived-in-place.js";
import {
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
 * Return the argument positions of parameters with `= implicit()` defaults
 * (a `this` parameter takes no position).
 */
export function getImplicitParamIndices(decl: ts.SignatureDeclaration): number[] {
  const indices: number[] = [];
  const params = valueParameters(decl);
  for (let i = 0; i < params.length; i++) {
    if (isImplicitParameter(params[i])) {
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
    if (!isImplicitParameter(param, checker)) continue;
    const node = typeclassNodeOf(param, checker);
    if (!node || !ts.isIdentifier(param.name)) continue;

    // A parameter another macro rebuilt is asked about as it was written.
    const written = ts.getParseTreeNode(node) as NamedTypeNode | undefined;
    if (checker && written) {
      const typeclass = typeclassRefFromTypeName(checker, typeNameOf(written));
      const types = typeclassArguments(checker, checker.getTypeFromTypeNode(written), typeclass);
      const [type, ...rest] = declaredArguments(checker, written, types);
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

    const arg = node.typeArguments?.[0];
    if (!arg) continue;
    const typeName = typeNameOf(node);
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

/**
 * `types`, the typeclass arguments of the annotation `node`, with what a
 * generic type named without its arguments (`Box` in `Mapper<Box>`) stands for.
 */
function declaredArguments(
  checker: ts.TypeChecker,
  node: NamedTypeNode,
  types: readonly ts.Type[]
): ts.Type[] {
  const written = node.typeArguments ?? [];
  return Array.from({ length: Math.max(types.length, written.length) }, (_, i) => {
    const type = types[i];
    if (!written[i] || (type && !(type.flags & ts.TypeFlags.Any))) return type;
    const named = typeOfArgument(checker, written[i]);
    // `type Loose<A> = Eq<any>`: the `any` is the alias's own, not for a `Box` without its arguments.
    const isBare = !type || !!(checker.getTypeFromTypeNode(written[i]).flags & ts.TypeFlags.Any);
    return isBare ? named : type;
  });
}

/**
 * The enclosing implicit parameters that provide what a call asks for: one, or
 * several that fit equally well (none is meant more than the other). `assumed`
 * when that rests on a type with `any` in it, which could be of any other type.
 *
 * The innermost one for the same typeclass and types, by identity, comes first.
 * Otherwise one whose type the call's was narrowed from ({@link isMadeFrom}).
 * Text is compared only when the checker gave no type for the parameter; the
 * two are then written in one function.
 */
export function findInImplicitScope(
  checker: ts.TypeChecker,
  scope: ImplicitScope,
  { typeclass, wanted, target, passed, given }: ImplicitRequest
): { readonly entries: readonly ImplicitScopeEntry[]; readonly assumed: boolean } {
  const [{ type }, ...rest] = wanted;
  const entries = [...scope.entries]
    .reverse()
    .filter((entry) => sameTypeclassRef(entry.typeclass, typeclass));
  const same = (own: ts.Type, wanted: ts.Type | undefined) =>
    wanted !== undefined && isSameType(checker, own, wanted);
  const exact = entries.find(
    (entry) =>
      (entry.type ? same(entry.type, type) : entry.typeText === checker.typeToString(type)) &&
      (entry.rest ?? []).every((own, n) => same(own, rest[n]?.type))
  );
  if (exact) return { entries: [exact], assumed: false };
  const found: ImplicitScopeEntry[] = [];
  for (const entry of entries) {
    if (!entry.type || !isMadeFrom(checker, entry.type, wanted[0])) continue;
    const uses = once(() => {
      const instance = checker.getTypeAtLocation(entry.param);
      return typeParameterUses(checker, typeclass, instance, target);
    });
    const serves = (entry.rest ?? []).every((own, n) => {
      const asked = rest[n];
      return (
        !asked?.type ||
        same(own, asked.type) ||
        isMadeFrom(checker, own, asked) ||
        servesFor(checker, own, asked, uses()[n + 1])
      );
    });
    // An outer parameter for the same types is the same instance to the call.
    const inner = found.some(
      (f) =>
        same(entry.type!, f.type) && (entry.rest ?? []).every((own, n) => same(own, f.rest?.[n]))
    );
    if (serves && !inner) found.push(entry);
  }
  // A narrowed `B` of `B extends A` is an `A` too: the nearer type is meant.
  const nearer = (a: ImplicitScopeEntry, b: ImplicitScopeEntry) =>
    checker.isTypeAssignableTo(a.type!, b.type!) && !checker.isTypeAssignableTo(b.type!, a.type!);
  const nearest = (list: readonly ImplicitScopeEntry[]) =>
    list.filter((entry) => !list.some((other) => nearer(other, entry)));
  const assumed = wanted.some(
    (w) => w.type && !w.empty && mentions(checker, w.type, unknownFlags(w))
  );
  if (assumed) {
    const says = (entry: ImplicitScopeEntry) =>
      given([entry.type!, ...(entry.rest ?? [])], (own, given) =>
        [own, given].some((t) => mentions(checker, t, ts.TypeFlags.Any))
          ? undefined
          : same(own, given) || isMadeFrom(checker, own, { type: given, by: "call" })
      );
    const right = found.filter((entry) => says(entry) === true);
    if (right.length > 0) return { entries: nearest(right), assumed: false };
    if (passed !== "inside" && mentions(checker, type, unknownFlags(wanted[0]))) {
      return { entries: [], assumed: false };
    }
    return { entries: found.filter((entry) => says(entry) === undefined), assumed };
  }
  return { entries: nearest(found), assumed };
}

function once<T>(compute: () => T): () => T {
  let made: { value: T } | undefined;
  return () => (made ??= { value: compute() }).value;
}

/**
 * The types that say nothing about a value: `any`, and `unknown` when only an
 * `any` was there to infer it from (`all(x)` for `all<A>(xs: A[])`).
 */
function unknownFlags({ by }: WantedArgument): ts.TypeFlags {
  return ts.TypeFlags.Any | (by === "any" ? ts.TypeFlags.Unknown : 0);
}

/**
 * Is `wanted` what the checker says of a value of type `own` that was narrowed
 * (`A & string` after a `typeof` check, `NonNullable<A>`), awaited, or read
 * through `any`, or of no value at all (`rec([])`)? Only for a type with a type
 * parameter in it, which no other instance can be for: a value of a concrete
 * type may have an instance of its own.
 */
function isMadeFrom(checker: ts.TypeChecker, own: ts.Type, wanted: WantedArgument): boolean {
  const { type, by, empty } = wanted;
  if (!type || !mentionsTypeParameter(checker, own)) return false;
  if (empty) {
    return (
      checker.isTypeAssignableTo(checker.getNonNullableType(type), own) ||
      checker.isTypeAssignableTo(own, type)
    );
  }
  if (mentions(checker, type, unknownFlags(wanted))) {
    return (
      checker.isTypeAssignableTo(type, own) ||
      (by === "any" && checker.isTypeAssignableTo(own, type))
    );
  }
  if (!mentionsTypeParameter(checker, type)) return false;
  const awaited = checker.getAwaitedType(own);
  return (
    checker.isTypeAssignableTo(type, own) ||
    (awaited !== undefined && checker.isTypeAssignableTo(type, awaited))
  );
}

// ============================================================================
// What a call asks for
// ============================================================================

/** What an `= implicit()` parameter asks for at a call: an instance of `typeclass`. */
export interface ImplicitRequest {
  readonly typeclass: TypeclassRef;
  /** The typeclass's arguments: `number` and `string` in `Conv<number, string>`. */
  readonly wanted: readonly [WantedArgument & { readonly type: ts.Type }, ...WantedArgument[]];
  /** Those of the declaration: `A` and `B` in `C: Conv<A, B>`. */
  readonly declared: readonly ts.Type[];
  /** The parameter's type at the call. */
  readonly target?: ts.Type;
  /**
   * How the call gives the first of `wanted`. `"itself"`: it is a type
   * parameter, with a written type argument or a value for a parameter
   * `a: A`. `"inside"`: a value has it in it (`o: { v: A }`).
   */
  readonly passed: "itself" | "inside" | undefined;
  /**
   * Whether the call's arguments are for `types` in the place of `wanted`,
   * also those that use a `seq:` block's bindings. `isFor` says so of a type
   * and the one that an argument has in its place: undefined when it can't tell.
   */
  given(
    types: readonly ts.Type[],
    isFor: (type: ts.Type, given: ts.Type) => boolean | undefined
  ): boolean | undefined;
}

/** What a call's arguments say of a type parameter. */
interface Evidence {
  readonly by: WantedArgument["by"];
  /** An argument has a place for a value of the type, and none has a value there. */
  readonly empty: boolean;
  /** The types of the empty values that arguments have there: `null`, and `never` for `[]`. */
  readonly empties: readonly ts.Type[];
  /** The arguments for the parameters that name it, with the types these declare. */
  readonly from: readonly { readonly declared: ts.Type; readonly arg: ts.Expression }[];
  /** False when a spread or generated argument may give it too, which `from` doesn't have. */
  readonly complete: boolean;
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
export function implicitRequests(
  ctx: MacroContext,
  callExpr: FillableCall,
  decl: ts.SignatureDeclaration,
  args: readonly ts.Expression[],
  signature: ts.Signature | undefined
): (index: number) => ImplicitRequest | undefined {
  const checker = ctx.typeChecker;
  const params = valueParameters(decl);
  const typeAt = (symbol: ts.Symbol) => checker.getTypeOfSymbolAtLocation(symbol, callExpr);
  const owner = ts.isConstructorDeclaration(decl) ? decl.parent : decl;
  const own = (owner.typeParameters ?? []).map((p) => checker.getTypeAtLocation(p));
  // `new Sub<string>(…)` with the constructor of a base class: they are `Sub`'s type arguments.
  const isInherited =
    owner !== decl && signature?.getReturnType().symbol !== checker.getTypeAtLocation(owner).symbol;
  const explicit = (parameter: ts.Type): ts.Type | undefined => {
    const arg = signature && !isInherited && callExpr.typeArguments?.[own.indexOf(parameter)];
    return arg && !isSyntheticNode(arg) ? typeOfArgument(checker, arg) : undefined;
  };
  /** The type parameters' types, read from the call's parameters. */
  const bound = once(() => {
    const types = new Map<ts.Type, ts.Type>();
    const resolved = signature?.getParameters();
    params.forEach((param, i) => {
      if (!param.type || isImplicitParameter(param, checker)) return;
      const actual = resolved
        ? resolved[i] && typeAt(resolved[i])
        : args[i] && checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(args[i]));
      if (!actual) return;
      matchTypeParameters(
        checker,
        checker.getTypeFromTypeNode(param.type),
        actual,
        (p, t, taken) => {
          // What a callback takes is up to the call; what it gives fixes the type.
          if (t && !taken && !types.has(p)) types.set(p, t);
        }
      );
    });
    return types;
  });
  const known = new Map<ts.Type, Evidence>();
  /** What the arguments say of `parameter`, by their own types. */
  const evidence = (parameter: ts.Type): Evidence => {
    const before = known.get(parameter);
    if (before) return before;
    const found = new Set<WantedArgument["by"]>();
    const from: Evidence["from"][number][] = [];
    const empties: ts.Type[] = [];
    let complete = true;
    let place = false;
    params.forEach((param, i) => {
      if (!param.type || isImplicitParameter(param, checker)) return;
      const spread = args.slice(0, i + 1).some(ts.isSpreadElement);
      const passed = param.dotDotDotToken ? args.slice(i) : args.slice(i, i + 1);
      const written = ts.getParseTreeNode(param.type);
      if (!spread && passed.length === 0) return;
      if (!written || !namesType(checker, written, parameter)) return;
      const whole = checker.getTypeFromTypeNode(param.type);
      const declared = (param.dotDotDotToken && whole.getNumberIndexType()) || whole;
      if (spread || passed.some(isSyntheticNode)) {
        complete = false;
        return void found.add("call");
      }
      for (const arg of passed) {
        const actual = checker.getTypeAtLocation(arg);
        const says = new Set<WantedArgument["by"]>();
        const isOpen = takesTypesFromCall(arg);
        matchTypeParameters(checker, declared, actual, (p, t, taken, whole) => {
          if (p !== parameter) return;
          // `null` for `a: A` itself is a value, which the instance gets.
          const isNull = t && t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined);
          if (taken && isOpen) says.add("nothing");
          else says.add(declared === p && isNull ? "call" : saysOfType(checker, t, taken));
          place ||= !taken;
          if (whole && !taken && isEmptyValue(checker, whole)) empties.push(whole);
        });
        if (says.size === 0) says.add(actual.flags & ts.TypeFlags.Any ? "any" : "call");
        from.push({ declared, arg });
        says.forEach((by) => found.add(by));
      }
    });
    const by = found.has("call") ? "call" : found.has("any") ? "any" : "nothing";
    const evidence: Evidence = { by, empty: by === "nothing" && place, empties, from, complete };
    known.set(parameter, evidence);
    return evidence;
  };
  /**
   * Is the empty type that `actual` has in it, in the place of a type parameter
   * of `declared`, the type of what an argument has there
   * ({@link WantedArgument.fromEmpty})? `opt(a)` for `B = null` has no such argument.
   */
  const isFromEmpty = (declared: ts.Type, actual: ts.Type): boolean => {
    const says = new Set<boolean>();
    matchTypeParameters(checker, declared, actual, (parameter, type) => {
      if (!type || !own.includes(parameter) || !isEmptyValue(checker, type)) return;
      const { empties, complete } = evidence(parameter);
      const isOne = (t: ts.Type) => empties.some((e) => checker.isTypeAssignableTo(t, e));
      says.add(!complete || (type.isUnion() ? type.types.every(isOne) : isOne(type)));
    });
    return says.has(true) && !says.has(false);
  };
  /** {@link evidence} for a type built from type parameters: `A[]`. */
  const evidenceFor = (type: ts.Type): Pick<WantedArgument, "by" | "empty"> => {
    if (callExpr.typeArguments) return { by: "written" };
    const found: Evidence[] = [];
    matchTypeParameters(checker, type, undefined, (p) => {
      if (own.includes(p)) found.push(evidence(p));
    });
    if (found.length === 0) return { by: "written" };
    if (found.some(({ by }) => by === "any")) return { by: "any" };
    return found.every(({ by }) => by === "nothing")
      ? { by: "nothing", empty: found.every(({ empty }) => empty) }
      : { by: "call" };
  };
  /**
   * Is `actual` the `unknown` or `never` that TypeScript has for `parameter`
   * when the arguments have no value of it (`Opt<B>` for an empty `Opt<never>`)?
   */
  const isUninferred = (actual: ts.Type, parameter: ts.Type): boolean => {
    const { Unknown, Never } = ts.TypeFlags;
    if (!(actual.flags & (Unknown | Never)) || callExpr.typeArguments) return false;
    if (!own.includes(parameter)) return false;
    const { by, from, complete } = evidence(parameter);
    if (by !== "call" || !complete) return false;
    const hasUnknown = ({ declared, arg }: Evidence["from"][number]): boolean => {
      if (isEmptyNew(arg)) return false;
      const type = checker.getTypeAtLocation(arg);
      const there = new Set<ts.Type | null | undefined>();
      matchTypeParameters(checker, declared, type, (p, t, taken) => {
        if (p === parameter && !taken) there.add(t);
      });
      if ([...there].some((t) => t && t.flags & Unknown)) return true;
      return (there.size === 0 || there.has(undefined)) && holds(checker, type, Unknown);
    };
    return !!(actual.flags & Never) || !from.some(hasUnknown);
  };
  /**
   * The type that the arguments themselves have for `parameter`, where `actual` is another one because
   * of an instance in the call (deciding-instances.ts): one of the same shape (an instance for `Feet`
   * makes TypeScript call a `Metres` that), or a wider one (an instance for every `Shape` makes one of a
   * `Round`). That matters for the first type, which finds the instance, also where it is a `T[]`.
   */
  const ownType = (wanted: ts.Type, actual: ts.Type, isFirst: boolean): ts.Type | undefined => {
    if (decidingArguments(callExpr).length === 0 || callExpr.typeArguments) return undefined;
    if (!isFirst && !own.includes(wanted)) return undefined;
    const types = own.includes(wanted) ? typesFor(wanted) : typesOfWhole(wanted, actual);
    if (types.includes(actual)) return undefined;
    return (
      sameShape(checker, types, actual) ?? (isFirst ? narrower(checker, types, actual) : undefined)
    );
  };
  /** What the arguments have in the places of `parameter`. */
  const typesFor = (parameter: ts.Type): ts.Type[] => {
    const types: ts.Type[] = [];
    for (const { declared, arg } of evidence(parameter).from) {
      matchTypeParameters(checker, declared, checker.getTypeAtLocation(arg), (p, type, taken) => {
        if (p === parameter && type && !taken) types.push(type);
      });
    }
    return types;
  };
  /** The types of the arguments for `wanted` itself, such as `T[]`, that are an array as `actual` is. */
  const typesOfWhole = (wanted: ts.Type, actual: ts.Type): ts.Type[] => {
    const args = new Set<ts.Expression>();
    matchTypeParameters(checker, wanted, undefined, (p) => {
      if (!own.includes(p)) return;
      evidence(p).from.forEach(({ declared, arg }) => declared === wanted && args.add(arg));
    });
    const targetOf = (type: ts.Type) => (isTypeReference(type) ? type.target : undefined);
    const target = targetOf(actual);
    const types = [...args].map((arg) => checker.getTypeAtLocation(arg));
    return target ? types.filter((type) => targetOf(type) === target) : [];
  };
  const bindings = once(() => new BindingTypes(checker));
  return (index) => {
    const node = typeclassNodeOf(params[index], checker);
    if (!node) return undefined;
    // The typeclass by identity, not by its local spelling: a renamed import
    // (`Eq as Equal`) or a re-exported alias (`typesugar`'s `Eq`, which is
    // `@typesugar/std`'s) is the same typeclass (CLAUDE.md "by identity").
    const typeclass = typeclassRefFromTypeName(checker, typeNameOf(node));
    const inSignature = signature?.getParameters()[index];
    const target = inSignature && insideImplicitType(checker, typeAt(inSignature));
    const atCall = target ? typeclassArguments(checker, target, typeclass) : [];
    const annotated = typeclassArguments(checker, checker.getTypeFromTypeNode(node), typeclass);
    const declared = declaredArguments(checker, node, annotated);
    const [first, ...rest] = declared.map((parameter, n): WantedArgument => {
      const actual = atCall[n];
      const said: Omit<WantedArgument, "type"> =
        actual && isUninferred(actual, parameter)
          ? { by: "nothing", empty: true, fromEmpty: true }
          : evidenceFor(parameter);
      const wants = (type: ts.Type): WantedArgument => {
        const { Any, Unknown, Never } = ts.TypeFlags;
        const fromEmpty = said.fromEmpty || (said.by !== "written" && isFromEmpty(parameter, type));
        // With no value there, `B = null` or where the result goes can still give the type.
        const empty = said.empty && (fromEmpty || mentions(checker, type, Any | Unknown | Never));
        return { type, ...said, empty, fromEmpty };
      };
      if (actual && !(actual.flags & ts.TypeFlags.Any)) {
        return wants(ownType(parameter, actual, n === 0) ?? actual);
      }
      const given = explicit(parameter) ?? bound().get(parameter);
      if (given) return wants(given);
      // The `any` that the checker has for `Box` in `Mapper<Box>` says nothing.
      const depends = annotated[n] && mentionsTypeParameter(checker, annotated[n]);
      if (actual && depends && said.by !== "nothing") return { type: actual, ...said };
      return { type: n > 0 && own.includes(parameter) ? undefined : parameter, ...said };
    });
    const { type } = first ?? {};
    const bare = own.includes(annotated[0]);
    const values = params.filter(
      (p, i) =>
        (i < args.length || args.some(ts.isSpreadElement)) &&
        p.type &&
        checker.getTypeFromTypeNode(p.type) === annotated[0]
    );
    const written = callExpr.typeArguments !== undefined;
    const passed = !annotated[0]
      ? undefined
      : bare && (written || values.length > 0)
        ? "itself"
        : evidenceFor(annotated[0]).by === "any"
          ? "inside"
          : undefined;
    const given: ImplicitRequest["given"] = (types, isFor) => {
      const says = new Set<boolean | undefined>();
      declared.forEach((d, n) => {
        if (!types[n]) return;
        matchTypeParameters(checker, d, types[n], (parameter, type) => {
          if (!type || !own.includes(parameter)) return void says.add(undefined);
          if (!evidence(parameter).complete) says.add(undefined);
          for (const { declared, arg } of evidence(parameter).from) {
            bindings().match(declared, arg, (p, t, taken) => {
              if (p !== parameter || saysOfType(checker, t, taken) === "nothing") return;
              says.add(t ? isFor(type, t) : undefined);
            });
          }
        });
      });
      return says.has(false) ? false : says.has(undefined) || says.size === 0 ? undefined : true;
    };
    return (
      type && { typeclass, wanted: [{ ...first, type }, ...rest], declared, target, passed, given }
    );
  };
}

/** The one of `types` that is as good as `actual`: each can be passed for the other. */
function sameShape(
  checker: ts.TypeChecker,
  types: readonly ts.Type[],
  actual: ts.Type
): ts.Type | undefined {
  return types.find(
    (type) => checker.isTypeAssignableTo(type, actual) && checker.isTypeAssignableTo(actual, type)
  );
}

/** What `types`, those of a call's arguments, are together, if `actual` is more than that. */
function narrower(
  checker: ts.TypeChecker,
  types: readonly ts.Type[],
  actual: ts.Type
): ts.Type | undefined {
  const { Any, Unknown, Never } = ts.TypeFlags;
  // An empty `[]` gets its type from the rest of the call.
  if (types.some((type) => mentions(checker, type, Any | Unknown | Never))) return undefined;
  const goes = (from: ts.Type, to: ts.Type): boolean => checker.isTypeAssignableTo(from, to);
  const bases = types.map((type) => checker.getBaseTypeOfLiteralType(type));
  // Where they don't go together, TypeScript takes the first, and refuses the others.
  const widest = bases.find((type) => bases.every((other) => goes(other, type))) ?? bases[0];
  return widest && goes(widest, actual) && !goes(actual, widest) ? widest : undefined;
}

/** Is `arg` a new collection (`new Set()`), whose `unknown` is for want of a value? */
function isEmptyNew(arg: ts.Expression): boolean {
  return ts.isNewExpression(arg) && !arg.typeArguments && !arg.arguments?.length;
}

/**
 * Does `arg` have a parameter that gets its type from the call it is in, as `(e) => e.hours` and
 * `{ by(e) {…} }` do? In an argument of another call, it gets it from that.
 */
function takesTypesFromCall(arg: ts.Node): boolean {
  if (ts.isFunctionExpression(arg) || ts.isArrowFunction(arg) || ts.isMethodDeclaration(arg)) {
    return arg.parameters.some((p) => !p.type);
  }
  const isPassedOn =
    ts.isObjectLiteralExpression(arg) ||
    ts.isPropertyAssignment(arg) ||
    ts.isArrayLiteralExpression(arg) ||
    ts.isConditionalExpression(arg) ||
    ts.isParenthesizedExpression(arg);
  return isPassedOn && !!ts.forEachChild(arg, (part) => takesTypesFromCall(part) || undefined);
}

/** What an argument that has `type` in a type parameter's place says of it. */
function saysOfType(
  checker: ts.TypeChecker,
  type: ts.Type | null | undefined,
  taken: boolean
): WantedArgument["by"] {
  if (type === undefined) return "call";
  const { Any, Unknown, Never, Null, Undefined } = ts.TypeFlags;
  if (type === null || type.flags & Never) return "nothing";
  // A callback's parameter without an annotation gets its type from the call.
  if (taken) return type.flags & (Any | Unknown) ? "nothing" : "call";
  // Without `strictNullChecks`, `[]` is an `undefined[]`, and nothing is left out of `null`.
  if (type.flags & (Null | Undefined) && !(checker.getNonNullableType(type).flags & Never)) {
    return "nothing";
  }
  return type.flags & Any ? "any" : "call";
}

// ============================================================================
// Call Site Transformation
// ============================================================================

/** {@link implicitCallTarget}, or undefined with a warning when the checker fails. */
export function functionCallTarget(
  ctx: MacroContext,
  callExpr: FillableCall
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
export function implicitParamSymbol(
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
  at: FillableCall
): string | undefined {
  const [{ type }] = wanted;
  const own =
    type && wanted.length === 1 ? findInstance(ctx, typeclass, type, { useSite: at }) : undefined;
  if (own && isFound(own)) return foundText(own);
  if (own?.why === "ambiguous") return nameOf(own.candidates[0]);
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

/** `new HashSet<…>()`, for a call that has to say its type arguments. */
function withTypeArguments(call: FillableCall, param: ts.ParameterDeclaration): string {
  const { parent: decl } = param;
  const owner = ts.isConstructorDeclaration(decl) ? decl.parent : decl;
  const types = (owner.typeParameters ?? []).map(() => "…").join(", ");
  const args = call.arguments?.length ? "…" : "";
  return `${ts.isNewExpression(call) ? "new " : ""}${call.expression.getText()}<${types}>(${args})`;
}

/**
 * The instance for `param` at this call. Undefined when there is none, or an argument doesn't go
 * with it, which is reported.
 *
 * Resolution order for each implicit parameter:
 *   1. Enclosing scope (propagation from caller's own implicit params)
 *   2. Scope-based instance resolution (local, imported, or imported-module `@impl`)
 *   3. Generic auto-derivation
 */
function instanceFor(
  ctx: MacroContext,
  callExpr: FillableCall,
  param: ts.ParameterDeclaration,
  requestOf: () => ImplicitRequest | undefined,
  enclosingScope: ImplicitScope | undefined,
  askedIn: AskedIn | undefined
): ts.Expression | undefined {
  let request: ImplicitRequest | undefined;
  try {
    request = requestOf();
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
  const { typeclass, wanted, target } = request;
  const [{ type: concreteTsType }, ...rest] = wanted;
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
  // An `any` inside a value (`{ v: x }`) is taken for the enclosing
  // function's type, which nothing checks.
  const other =
    entries[1]?.name ??
    (provided && assumed ? instanceNameInScope(ctx, typeclass, wanted, callExpr) : undefined);
  if (other) {
    ctx.reportError(
      callExpr,
      `implicit(): '${provided.name}' and '${other}' could both be the ${typeclassName} ` +
        `that '${parameterName(param)}' needs, because the type here is '${askedType}'. ` +
        `Pass the instance explicitly.`
    );
    return undefined;
  }
  if (provided && assumed) {
    ctx.reportWarning(
      callExpr,
      `implicit(): TypeScript has no type for a value here ('${askedType}'), so ` +
        `'${provided.name}' (${typeclassName}<${provided.typeText}>) is passed for ` +
        `'${parameterName(param)}' without knowing that it is the right one. Give the value a ` +
        `type, or pass the instance explicitly.`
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
      const ref = ctx.factory.createIdentifier(provided.name);
      if (paramSymbol) fillInTargets.set(ref, paramSymbol);
      return ref;
    }
  }

  // 2. Resolve the instance from scope (PEP-052): an imported/local `@impl`
  //    value for this typeclass + concrete type. Recursive and
  //    registry-free — the file brings the instance into scope by importing it.
  //    Registry shape (CLAUDE.md): resolveInstance reads the live same-pass
  //    `getSynthesized` table alongside the pass-start scan.
  let instanceExpr: ts.Expression | undefined;
  let unread: readonly ScannedInstance[] = [];
  let failure: Failure | undefined;
  try {
    const types = typesToTry(ctx.typeChecker, wanted[0]);
    // Has TypeScript compared the other types with the instance, which is in the call, and refused it?
    const isInCall = decidingArguments(callExpr).length > 0;
    const isRefused = isInCall && isRefusedCall(ctx.typeChecker, callExpr);
    const find = isInCall && !isRefused ? findDeciding : findForArguments;
    const again = () => find(ctx, typeclass, wanted, types, callExpr, { target });
    const result = again();
    if (result.ambiguous) return undefined;
    const { found } = result;
    if (isRefused && reportRefusedCall(ctx, callExpr, param, request, types, !!found)) {
      return undefined;
    }
    if (found && rest.length > 0) {
      reportUnknownResult(ctx, { call: callExpr, param, request, found });
    }
    const known = found ? reportBroughtInParts(ctx, callExpr, found, result.without) : [];
    // remove-in 0.7.0: this call, with TS9054
    reportOtherInstance(ctx, callExpr, {
      typeclass,
      wanted,
      result,
      known,
      target,
      isWidened: true,
      again,
    });
    ({ failure, unread = [] } = result);
    // Hygienic at the call: a parameter or local named like the instance
    // must not capture the fill-in (PR #119 review).
    if (found) instanceExpr = buildFound(ctx, found, { at: callExpr, within: callExpr });
    else instanceExpr = result.reference?.();
  } catch (e) {
    ctx.reportWarning(
      callExpr,
      `implicit(): looking up ${typeclassName}<${concreteType}> failed ` +
        `(${e instanceof Error ? e.message : String(e)}); trying to derive it.`
    );
  }
  if (instanceExpr) {
    return instanceExpr;
  }
  const forParameter = `implicit parameter: ${parameterName(param)}`;
  if (wanted[0].by === "nothing" && concreteTsType.flags & ts.TypeFlags.Unknown) {
    ctx
      .diagnostic(TS9001)
      .at(callExpr)
      .withArgs({ typeclass: typeclassName, type: askedType })
      .note(forParameter)
      .note(`Nothing here says what \`${request.declared[0].symbol.name}\` is`)
      .help(`Write it: ${withTypeArguments(callExpr, param)}`)
      .emit();
    return undefined;
  }
  /** What to say of the instances that nearly are for it. */
  const nearby = (): string[] => [
    ...unread.map(({ exportName, forTypeString }) => {
      const type = `${typeclassName}<${forTypeString}>`;
      return (
        `'${exportName}' may be for this type, but its tag, @impl ${type}, can't be compared ` +
        `with it. Annotate it: const ${exportName}: ${type}`
      );
    }),
    ...findNearInstances(ctx, typeclass, concreteTsType, callExpr, true).map(
      (why) => `${why}. Pass it explicitly if it is meant`
    ),
  ];
  const isMissing = !failure || isOnlyMissing(failure);
  if (failure && !(isMissing && canBeDerived(typeclass))) {
    const derive = (tc: TypeclassRef): TryDerive | undefined => tryDeriveForFix(ctx, tc);
    const sought = { typeclass, type: concreteTsType, rest: rest.map((t) => t.type) };
    const notes = [forParameter, ...(isMissing ? nearby() : [])];
    reportFailure(ctx, callExpr, sought, failure, derive, { notes, askedIn });
    return undefined;
  }
  const untagged = (): FailureText => untaggedText(ctx, { typeclass, type: concreteTsType });

  // 3. Try auto-derivation via Generic (Scala 3-style)
  // Deprecated (TS9009): implicit() will find instances only.
  const derivationResult = tryDeriveViaGeneric(
    ctx,
    typeclass,
    concreteType,
    undefined,
    undefined,
    declaredTypeSymbol(ctx.typeChecker, concreteTsType),
    callExpr
  );
  if (derivationResult.ambiguous) {
    reportAmbiguousField(ctx, callExpr, typeclass, derivationResult.ambiguous);
    return undefined;
  }
  if (derivationResult.expression) {
    reportFieldUses(ctx, callExpr, typeclass, concreteTsType, derivationResult);
    const derived = derivationResult.expression;
    const fix = (): DiagnosticFix | undefined => {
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
    };
    warnDerivedInPlace(ctx, callExpr, typeclassName, concreteType, false, fix, untagged);
    return derived;
  }

  // 4. No instance found — compile error with resolution trace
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
      reason: "no @impl value for this type in scope",
    },
    {
      step: "auto-derive via Generic",
      target: `${typeclassName}<${concreteType}>`,
      result: "rejected",
      reason: "see child attempts",
      children: derivationResult.trace,
    },
  ];

  const trace: ResolutionTrace = {
    sought: asked,
    attempts,
    finalResult: "failed",
  };

  const traceNotes = derivationNotes(ctx, derivationResult, asked, attempts);
  const { failedFieldTypes = [], failures } = derivationResult;
  const derive = (tc: TypeclassRef) => tryDeriveForFix(ctx, tc);
  const remedy = fieldsRemedy(ctx, typeclass, failedFieldTypes, derive, failures);
  const helpMessage = remedy.help ?? generateHelpFromTrace(trace, typeclassName, concreteType);

  const builder = ctx
    .diagnostic(TS9001)
    .at(callExpr)
    .withArgs({ typeclass: typeclassName, type: askedType });

  const missing = failure?.sought ?? { typeclass, type: concreteTsType };
  const elsewhere = elsewhereText(ctx, missing, callExpr, askedIn);
  const forWhole = forWholeNotes(ctx, { typeclass, type: concreteTsType });
  const reasons = [...forWhole, ...elsewhere.notes, ...remedy.notes, ...nearby()];
  for (const note of [...traceNotes, forParameter, ...reasons]) builder.note(note);

  const tcSuggestions = getSuggestionsForTypeclass(typeclassName);
  const notOwned = notOwnedTypeHelp(ctx, concreteTsType, typeclassName, concreteType);
  const help =
    primitiveInstanceHelp(concreteTsType, typeclassName, concreteType, ctx.program) ??
    (notOwned ? `${helpMessage}\n    ${notOwned}` : helpMessage);
  if (elsewhere.help) {
    builder.help(elsewhere.help);
  } else if (tcSuggestions.length > 0 && !typeclassSymbol) {
    // Only when the typeclass itself isn't in scope (the instance is what's missing).
    builder.help(`${help}\n    Add: ${tcSuggestions[0].importStatement}`);
  } else {
    builder.help(help);
  }

  builder.fix(elsewhere.fix ?? remedy.fix).emit();
  return undefined;
}

/** `args[1] === undefined ? showNumber : args[1]`: a default doesn't stand in for `null`. */
function unlessUndefined(
  factory: ts.NodeFactory,
  given: ts.Expression,
  instance: ts.Expression
): ts.Expression {
  return factory.createConditionalExpression(
    factory.createStrictEquality(given, factory.createVoidZero()),
    undefined,
    instance,
    undefined,
    given
  );
}

/** The function that a call calls, and what it passes for its parameters. */
interface Called {
  readonly decl: ts.SignatureDeclaration;
  readonly args: readonly ts.Expression[];
  /** Undefined through `f.call(thisArg, ...args)`: the call's signature is then `call`'s. */
  readonly signature?: ts.Signature;
}

function calledFunction(ctx: MacroContext, callExpr: FillableCall): Called | undefined {
  let signature: ts.Signature | undefined;
  let decl: ts.SignatureDeclaration | undefined;
  try {
    signature = ctx.typeChecker.getResolvedSignature(callExpr);
    decl = signature?.getDeclaration() as ts.SignatureDeclaration | undefined;
  } catch {
    return undefined;
  }
  if (!decl?.parameters) return undefined;
  const args = writtenArguments(callExpr);
  if (hasImplicitParams(decl, ctx.typeChecker)) return { decl, args, signature };
  const target = functionCallTarget(ctx, callExpr);
  return target ? { decl: target, args: args.slice(1) } : { decl, args, signature };
}

/** What parameter `index` of the function that `callExpr` calls asks for there. */
function askedAt(
  ctx: MacroContext,
  callExpr: FillableCall,
  index: number
): InstanceType | undefined {
  const called = calledFunction(ctx, callExpr);
  const { decl, args, signature } = called ?? {};
  const request = decl && implicitRequests(ctx, callExpr, decl, args!, signature)(index);
  if (!request) return undefined;
  const { typeclass, wanted, target } = request;
  const [{ type, by }] = wanted;
  return {
    typeclass,
    type: by === "written" ? type : ctx.typeChecker.getBaseTypeOfLiteralType(type),
    others: othersOf(ctx, typeclass, wanted, target),
  };
}

/**
 * Transform a call expression by filling in missing `= implicit()` arguments.
 *
 * Returns the rewritten call expression, or `undefined` if no transformation
 * is needed (callee has no implicit params, or all args already provided).
 */
export function transformImplicitsCall(
  ctx: MacroContext,
  callExpr: FillableCall,
  enclosingScope?: ImplicitScope
): ts.Expression | undefined {
  const called = calledFunction(ctx, callExpr);
  if (!called) return undefined;
  const { decl, signature, args } = called;
  if (!hasImplicitParams(decl, ctx.typeChecker)) return undefined;
  reportUndefinedInstances(ctx, callExpr, decl, args);

  const factory = ctx.factory;
  // Not those that were written for TypeScript to know the types by (deciding-instances.ts).
  const own = writtenArguments(callExpr);
  let newArgs: ts.Expression[] = [...own];
  // `f.call()`: `f`'s `this` comes before the instance.
  if (!signature && own.length === 0) newArgs.push(factory.createIdentifier("undefined"));
  const params = valueParameters(decl);
  const { expression, typeArguments } = callExpr;
  const callWith = (all: readonly ts.Expression[]): ts.Expression =>
    ts.isNewExpression(callExpr)
      ? factory.updateNewExpression(callExpr, expression, typeArguments, all)
      : factory.updateCallExpression(callExpr, expression, typeArguments, all);

  const filled = filledArguments(ctx.typeChecker, args);
  const providedArgs = filled.count;

  const isFilledIn = params.map((p) => isImplicitParameter(p, ctx.typeChecker));
  const lastFilledIn = isFilledIn.lastIndexOf(true);
  if (lastFilledIn < providedArgs) return undefined;
  // `args[0], args[1]` for `f(...args)`. Those from `providedArgs` on may be undefined.
  const written = filled.exact ? undefined : spreadWrittenOut(ctx, args);
  if (written) {
    newArgs = written.slice(0, providedArgs);
  } else if (!filled.exact && params.length - providedArgs > 1) {
    // With one parameter left, `f(...args, S)` is right: a longer `args` passes it itself, and
    // the instance after it is ignored.
    const missing = params[isFilledIn.indexOf(true, providedArgs)];
    ctx.reportError(
      callExpr,
      `implicit(): how many parameters the spread argument fills isn't known here, so the ` +
        `implicit parameter '${parameterName(missing)}' can't be filled. Pass the arguments one ` +
        `by one, or pass the instance explicitly.`
    );
    return undefined;
  }

  const original = ts.getOriginalNode(callExpr);
  const inSource = isFillableCall(original) && !isSyntheticNode(original) ? original : undefined;
  const requestFor = implicitRequests(ctx, callExpr, decl, args, signature);

  // Fill in missing implicit parameters
  for (let i = providedArgs; i <= lastFilledIn; i++) {
    const given = written?.[i];
    if (!isFilledIn[i]) {
      const symbol = signature?.getParameters()[i];
      if (!written && isRequiredArgument(ctx.typeChecker, callExpr, params[i], symbol)) {
        return undefined;
      }
      // `n` of `f(a, n = 0, eq = implicit())` keeps its default.
      newArgs.push(given ?? factory.createIdentifier("undefined"));
      continue;
    }
    const instance = instanceFor(
      ctx,
      callExpr,
      params[i],
      () => requestFor(i),
      enclosingScope,
      inSource && ((there) => askedAt(there, inSource, i))
    );
    // Without the instance that typesugar wrote, TypeScript has no error of its own to add.
    if (!instance) return decidingArguments(callExpr).length > 0 ? callWith(own) : undefined;
    newArgs.push(given ? unlessUndefined(factory, given, instance) : instance);
  }

  newArgs.push(...(written?.slice(lastFilledIn + 1) ?? []));
  return callWith(newArgs);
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
