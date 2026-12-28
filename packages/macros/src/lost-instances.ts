/**
 * Which function in a value loses its instance, where the value goes to a place of another type
 * (TS9018): `{ label: labelOf }` for a `{ label: (a: number) => string }`. Whoever calls it there
 * leaves the parameter out, and nothing fills it in. TypeScript allows that, as it can be left out.
 *
 * Types are compared by their structure and only as far as they have functions. Whether one fits
 * the other is TypeScript's to say. Where two can't be paired, nothing is said.
 */

import * as ts from "typescript";
import {
  declaringFileOf,
  declaringFiles,
  getOrCreateWeak,
  hasRestParameter,
} from "@typesugar/core";
import { mayDeclareImplicits } from "./implicit-files.js";
import { insideImplicitType, isImplicitParameter } from "./implicit-names.js";
import { takesInstance, valueParameters } from "./implicit-params.js";

/** How to get from a value to what is in it. */
export type Step =
  | { readonly to: "member"; readonly symbol: ts.Symbol }
  | { readonly to: "element" }
  | { readonly to: "result" }
  | { readonly to: "parameter"; readonly symbol: ts.Symbol };

export interface LostInstance {
  /** The function, or class, and its parameter that is left out. */
  readonly signature: ts.Signature;
  readonly index: number;
  readonly param: ts.ParameterDeclaration;
  readonly isClass: boolean;
  /** What calls it there. */
  readonly place: ts.Signature;
  readonly placeType: ts.Type;
  /** Does the place pass something else for the parameter, as `map` does an index? */
  readonly isOther: boolean;
  /** From the value to the function: none if it is the value itself. */
  readonly path: readonly Step[];
}

/** A type inside itself more often than this only repeats: `interface T<A> { next: T<A[]> }`. */
const MAX_NESTED = 2;
/** Of what is compared for one value. Two classes with many generic methods have no end otherwise. */
const MAX_PAIRS = 500;

/** What each two types lose, or that they lose nothing. */
type Results = Map<ts.Type, Map<ts.Type, LostInstance | undefined>>;
const resultsOf = new WeakMap<ts.TypeChecker, Results>();

type Asking = { readonly program: ts.Program; readonly typeChecker: ts.TypeChecker };

/**
 * The first function in a value of the type `source` that loses its instance in a place of the type
 * `target`. `replaced` are the members that something else is written for.
 */
export function findLostInstance(
  { program, typeChecker: checker }: Asking,
  source: ts.Type,
  target: ts.Type,
  replaced: ReadonlySet<string> = new Set()
): LostInstance | undefined {
  const known = getOrCreateWeak(resultsOf, checker, (): Results => new Map());
  const found: Results = new Map();
  /** The declarations of the two types that are being compared, and of those around them. */
  const around: [ts.Symbol, ts.Symbol][] = [];
  let pairs = 0;
  let isCutShort = false;

  const inType = (
    from: ts.Type,
    to: ts.Type,
    without?: ReadonlySet<string>
  ): LostInstance | undefined => {
    if (from === to || !canHoldFunctions(to) || !holdsFunctions(program, checker, from))
      return undefined;
    if (without) return inStructure(from, to, without);
    for (const results of [known, found]) {
      const ofFrom = results.get(from);
      if (ofFrom?.has(to)) return ofFrom.get(to);
    }
    // Nothing, while it is compared: a type can be inside itself.
    record(found, from, to, undefined);
    const lost = from.isUnion()
      ? first(from.types, (t) => inType(t, to))
      : to.isUnion()
        ? inUnion(from, to)
        : inStructure(from, to);
    record(found, from, to, lost);
    return lost;
  };

  /** Lost only if it is for each type of the union that the value can be used as. */
  const inUnion = (from: ts.Type, { types }: ts.UnionType) => {
    if (types.includes(from)) return undefined;
    // The one made like it is most likely to fit, and one that loses nothing is enough.
    const all = types.filter(canHoldFunctions);
    const likely = [...all].sort(
      (a, b) => +(b.symbol === from.symbol) - +(a.symbol === from.symbol)
    );
    let lost: LostInstance | undefined;
    for (const type of likely) {
      if (!checker.isTypeAssignableTo(from, type)) continue;
      const here = inType(from, type);
      if (!here) return undefined;
      lost ??= here;
    }
    const others = types.filter((t) => !canHoldFunctions(t));
    if (lost || others.some((t) => checker.isTypeAssignableTo(from, t))) return lost;
    // TypeScript has an error, as it fits none.
    const inEach = all.map((t) => inType(from, t));
    return inEach.every((l) => l) ? inEach[0] : undefined;
  };

  const inStructure = (from: ts.Type, to: ts.Type, without?: ReadonlySet<string>) => {
    const nested = around.filter(([a, b]) => a === from.symbol && b === to.symbol).length;
    if (nested === MAX_NESTED || ++pairs > MAX_PAIRS) {
      isCutShort = true;
      return undefined;
    }
    around.push([from.symbol, to.symbol]);
    const lost = isMadeAlike(from, to)
      ? undefined
      : (inSignatures(from, to, false) ??
        inSignatures(from, to, true) ??
        inMembers(from, to, without));
    around.pop();
    return lost;
  };

  /** Two types of one declaration, such as `Box<A>` and `Box<B>`, can only differ by what they are made with. */
  const isMadeAlike = (from: ts.Type, to: ts.Type): boolean => {
    const [own, others] = [argumentsOf(checker, from), argumentsOf(checker, to)];
    if (from.symbol !== to.symbol || own.length === 0) return false;
    return own.every((t, i) => !others[i] || (!inType(t, others[i]) && !inType(others[i], t)));
  };

  const inSignatures = (from: ts.Type, to: ts.Type, isClass: boolean): LostInstance | undefined => {
    const kind = isClass ? ts.SignatureKind.Construct : ts.SignatureKind.Call;
    const own = checker.getSignaturesOfType(from, kind);
    const calls = own.length > 0 ? checker.getSignaturesOfType(to, kind) : [];
    // One overload without an instance may be the one that the place calls.
    const hasInstance = own.every(hasOne);
    return first(calls, (place) => {
      const index = hasInstance ? leftOut(own[0], place) : undefined;
      if (index !== undefined) {
        const [signature] = own;
        const param = valueParameters(signature.getDeclaration())[index];
        const isOther = isPassed(place, index);
        return { signature, index, param, isClass, place, placeType: to, isOther, path: [] };
      }
      return own.length > 1 ? undefined : inSignature(own[0], place);
    });
  };

  /** The file is asked about first: most, such as that of `console.error`, needn't be parsed for this. */
  const hasOne = (signature: ts.Signature): boolean => {
    const file = declaringFileOf(signature);
    return !!file && mayDeclareImplicits(program, file) && takesInstance(checker, signature);
  };

  /** In what the function gives, and in what it takes: there the place gives the value. */
  const inSignature = (own: ts.Signature, place: ts.Signature) =>
    behind({ to: "result" }, inType(own.getReturnType(), place.getReturnType())) ??
    first(own.parameters.slice(0, place.parameters.length), (symbol, i) => {
      const other = place.parameters[i];
      if (isRest(own, i) || isRest(place, i)) return undefined;
      return behind({ to: "parameter", symbol }, inType(typeOf(other), typeOf(symbol)));
    });

  const inMembers = (
    from: ts.Type,
    to: ts.Type,
    without?: ReadonlySet<string>
  ): LostInstance | undefined => {
    const inElement = (a: ts.Type | undefined, b: ts.Type | undefined) =>
      a && b && behind({ to: "element" }, inType(a, b));
    const inArguments = () => {
      const others = argumentsOf(checker, to);
      return first(argumentsOf(checker, from), (t, i) => inElement(t, others[i]));
    };
    if (checker.isTupleType(to) && checker.isTupleType(from)) return inArguments();
    if (checker.isArrayType(to)) {
      return inElement(
        checker.getIndexTypeOfType(from, ts.IndexKind.Number),
        checker.getIndexTypeOfType(to, ts.IndexKind.Number)
      );
    }
    // `Promise<F>`, `Map<string, F>`: what is in it, without their methods. An `Element` has nothing in it.
    if (isOfLibrary(program, from) && isOfLibrary(program, to)) {
      if (argumentsOf(checker, from).length === 0) return undefined;
      if (from.symbol === to.symbol) return inArguments();
    }
    const index = checker.getIndexTypeOfType(to, ts.IndexKind.String);
    const names = index
      ? checker.getPropertiesOfType(from)
      : checker.getPropertiesOfType(to).filter((p) => !(p.flags & ts.SymbolFlags.Prototype));
    const indexed = index && checker.getIndexTypeOfType(from, ts.IndexKind.String);
    return (
      inElement(indexed, index) ??
      first(names, ({ name }) => {
        const symbol = without?.has(name) ? undefined : checker.getPropertyOfType(from, name);
        const other = checker.getPropertyOfType(to, name);
        const wanted = other ? typeOf(other) : index;
        return symbol && wanted && behind({ to: "member", symbol }, inType(typeOf(symbol), wanted));
      })
    );
  };

  /** What is lost in something that `step` leads to. */
  const behind = (step: Step, lost: LostInstance | undefined): LostInstance | undefined => {
    if (!lost) return undefined;
    // `all[…]` for a function in a `Map`, not the parameter of `all.forEach` where it was seen.
    const isInside = step.to === "member" && isLibrary(program, step.symbol);
    return { ...lost, path: isInside ? [{ to: "element" }] : [step, ...lost.path] };
  };

  /** Which parameter for an instance of `own` a call in the place leaves out, or passes another thing for. */
  const leftOut = (own: ts.Signature, place: ts.Signature): number | undefined => {
    const params = valueParameters(own.getDeclaration());
    const index = params.findIndex((param, i) => {
      if (!isImplicitParameter(param, checker)) return false;
      if (!isPassed(place, i)) return !isFilledIn(place, i);
      return !hasMembersOf(typeOf(place.parameters[i]), typeOf(own.parameters[i]));
    });
    return index < 0 ? undefined : index;
  };

  const isPassed = (place: ts.Signature, i: number): boolean => {
    const symbol = place.parameters[i];
    const decl = symbol?.valueDeclaration;
    if (!symbol || isRest(place, i)) return false;
    return !(decl && ts.isParameter(decl) && (decl.questionToken || decl.initializer));
  };

  /** Is the parameter of the place one that a call there gets an instance for? */
  const isFilledIn = (place: ts.Signature, i: number): boolean => {
    const decl = place.parameters[i]?.valueDeclaration;
    return !!decl && ts.isParameter(decl) && isImplicitParameter(decl, checker);
  };

  /** Can `given` be the instance? The function's own type can have type parameters, so by the names. */
  const hasMembersOf = (given: ts.Type, instance: ts.Type): boolean => {
    if (given.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) return true;
    const value = checker.getNonNullableType(given);
    return checker
      .getPropertiesOfType(insideImplicitType(checker, instance))
      .every((p) => p.flags & ts.SymbolFlags.Optional || checker.getPropertyOfType(value, p.name));
  };

  const typeOf = (symbol: ts.Symbol): ts.Type => checker.getTypeOfSymbol(symbol);
  const lost = inType(source, target, replaced.size > 0 ? replaced : undefined);
  if (replaced.size > 0) return lost;
  // Where something is lost or left out, what was compared on the way can rest on that.
  if (lost || isCutShort) record(known, source, target, lost);
  else
    for (const [from, all] of found)
      for (const to of all.keys()) record(known, from, to, undefined);
  return lost;
}

function record(
  results: Results,
  from: ts.Type,
  to: ts.Type,
  lost: LostInstance | undefined
): void {
  const ofFrom = results.get(from) ?? new Map<ts.Type, LostInstance | undefined>();
  results.set(from, ofFrom.set(to, lost));
}

const typesOfData = new WeakMap<ts.TypeChecker, Set<ts.Type>>();
/** Of what is looked at in one type. One with more counts as having a function. */
const MAX_LOOKED_AT = 100;

/** Is there a function in a value of `type`? Most values are data, and lose nothing in any place. */
function holdsFunctions(program: ts.Program, checker: ts.TypeChecker, type: ts.Type): boolean {
  const known = getOrCreateWeak(typesOfData, checker, () => new Set<ts.Type>());
  // A type can be inside itself.
  const seen = new Set<ts.Type>();
  const has = (one: ts.Type): boolean => {
    if (!canHoldFunctions(one) || known.has(one) || seen.has(one)) return false;
    if (seen.add(one).size > MAX_LOOKED_AT) return true;
    // The members of `number & { brand: "Id" }` would include those of a number.
    if (one.isUnionOrIntersection()) return one.types.some(has);
    // What is in a tuple, an array, a `Map` or a `Promise`, without their methods.
    if (checker.isTupleType(one) || isOfLibrary(program, one)) {
      return argumentsOf(checker, one).some(has);
    }
    return (
      checker.getSignaturesOfType(one, ts.SignatureKind.Call).length > 0 ||
      checker.getSignaturesOfType(one, ts.SignatureKind.Construct).length > 0 ||
      checker.getIndexInfosOfType(one).some((info) => has(info.type)) ||
      checker.getPropertiesOfType(one).some((p) => has(checker.getTypeOfSymbol(p)))
    );
  };
  if (has(type)) return true;
  for (const one of seen) known.add(one);
  return false;
}

/** A string or an `unknown` has none, and what a type parameter stands for isn't known. */
export function canHoldFunctions({ flags }: ts.Type): boolean {
  const { Object: Obj, Union, Intersection } = ts.TypeFlags;
  return !!(flags & (Obj | Union | Intersection));
}

const argumentsOf = (checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] =>
  isReference(type) ? checker.getTypeArguments(type) : [];

const isLibrary = (program: ts.Program, symbol: ts.Symbol): boolean =>
  declaringFiles(symbol).some((file) => program.isSourceFileDefaultLibrary(file));

/** Is it a `Map` or a `Date`, not a `Partial<T>`, which has the members of `T`? */
const isOfLibrary = (program: ts.Program, { symbol }: ts.Type): boolean =>
  !!symbol && !!(symbol.flags & ts.SymbolFlags.Interface) && isLibrary(program, symbol);

/** Is it made from a generic type? An array and a tuple are, too. */
const isReference = (type: ts.Type): type is ts.TypeReference =>
  !!(type.flags & ts.TypeFlags.Object) &&
  !!((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference);

/** Does `...rest` take the argument at `i`? The checker says so without reading the declaration. */
const isRest = (signature: ts.Signature, i: number): boolean =>
  hasRestParameter(signature) && i >= signature.parameters.length - 1;

/**
 * What `find` gives for the first that it gives something for. One that the place passes something
 * else for goes before one that is only left out: TypeScript has an error about that place.
 */
function first<T>(
  all: readonly T[],
  find: (one: T, i: number) => LostInstance | undefined
): LostInstance | undefined {
  let leftOut: LostInstance | undefined;
  for (const [i, one] of all.entries()) {
    const found = find(one, i);
    if (found?.isOther) return found;
    leftOut ??= found;
  }
  return leftOut;
}
