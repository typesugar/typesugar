/**
 * The second and later types of a generic instance: does `SetLike<Set<A>, A>`, with `A` known from
 * the first type, fit where a `SetLike<Set<number>, unknown>` is asked for?
 *
 * TypeScript would say so, but only of a type that exists, and none can be made: the checker layer
 * for TypeScript 7 has no call for that. So the two are compared here, part by part, by TypeScript's
 * own rules, down to the parts that are known. Those it compares itself. Where a part can't be told,
 * the instance fits.
 */

import * as ts from "typescript";
import type { GenericInstance } from "./generic-instance.js";
import { isTypeReference, membersOf } from "./same-type.js";
import {
  fitsUse,
  otherFit,
  typeParameterUses,
  type TypeParameterUses,
  type WantedArgument,
  widened,
} from "./type-arguments.js";
import {
  argumentsOf,
  hasParameter,
  isComparable,
  matchHead,
  type Bindings,
  type Fit,
} from "./type-matching.js";
import type { TypeclassRef } from "./typeclass-identity.js";

/**
 * `own`, one of the later types of a generic instance, where nothing has to be made for it: a type
 * parameter is what it stands for, and a type without any is itself.
 */
export function knownType(
  checker: ts.TypeChecker,
  own: ts.Type,
  params: readonly ts.Type[],
  bound: Bindings
): ts.Type | undefined {
  const isFixed = () =>
    isComparable(checker, own, params) && !params.some((p) => hasParameter(checker, own, p));
  return bound.get(own) ?? (isFixed() ? own : undefined);
}

/**
 * How well a generic instance fits `others`, the second and later types that are asked for: `K` of
 * `SetLike<Set<K>, K>`, which is `bound` by the first. Undefined if one doesn't fit.
 */
export function genericOtherFits(
  checker: ts.TypeChecker,
  tc: TypeclassRef,
  { head: { rest }, params }: GenericInstance,
  bound: Bindings,
  others: readonly WantedArgument[]
): readonly Fit[] | undefined {
  let allUses: readonly TypeParameterUses[] | undefined;
  const usesOf = (i: number) => () =>
    (allUses ??= typeParameterUses(checker, tc, undefined, undefined))[i + 1];
  const fits = others.map((asked, i): Fit | undefined => {
    const own = rest[i];
    if (!own) return 1;
    const known = knownType(checker, own, params, bound);
    if (known) return otherFit(checker, [known], usesOf(i), asked);
    const { type, by, fromEmpty } = asked;
    if (!type) return 1;
    if (matchHead(checker, own, type, params, new Map(bound))) return 3;
    if (by === "written" && isComparable(checker, own, params)) return undefined;
    const members = by === "nothing" ? [] : (usesOf(i)()?.seen ?? []);
    const uses = members.length > 0 ? new Set(members.map(({ taken }) => taken)) : [false];
    const comparison = new Comparison(checker, params, bound, fromEmpty);
    // What gives something can stand for what gives nothing, but not a promise of something.
    const isDropped = (t: ts.Type): boolean => (t.flags & ts.TypeFlags.Void) !== 0;
    const isServed = (t: ts.Type): boolean =>
      [...uses].every((taken) =>
        taken ? comparison.serves(t, own, true) : isDropped(t) || comparison.serves(own, t, false)
      );
    return isServed(type) || isServed(widened(checker, asked).type!) ? 1 : undefined;
  });
  return fits.every((fit) => fit !== undefined) ? fits : undefined;
}

/** How often a pair of declarations is compared inside itself: `Box<Box<A>>` with a `Cell<Cell<string>>`. */
const MOST_NESTED = 3;

/** The parameter of a method that is a function has rules of its own, and so has any other function's. */
type CallbackOf = "method" | "function";

const { Optional } = ts.SymbolFlags;

/**
 * Is a value of one type one of another, where one of the two is the instance's `own`? `isOwnNeeded`
 * says which: the typeclass's members take a value, rather than give one.
 */
class Comparison {
  /** The type parameters of the functions that are being compared. What they stand for isn't known. */
  private readonly free = new Set<ts.Type>();
  /** The declarations that are being compared, from the outside in. */
  private readonly within: (readonly [ts.Symbol, ts.Symbol])[] = [];
  /** What was found, or is being looked for, which holds until something says otherwise. */
  private readonly found = [true, false].map(() => new Map<ts.Type, Map<ts.Type, boolean>>());

  constructor(
    private readonly checker: ts.TypeChecker,
    private readonly params: readonly ts.Type[],
    private readonly bound: Bindings,
    private readonly fromEmpty: boolean | undefined
  ) {}

  serves(given: ts.Type, needed: ts.Type, isOwnNeeded: boolean): boolean {
    const { checker, params, bound, fromEmpty } = this;
    const [own, type] = isOwnNeeded ? [needed, given] : [given, needed];
    const { Any, Unknown, Never, NonPrimitive, TypeParameter, Instantiable } = ts.TypeFlags;
    const known = knownType(checker, own, params, bound);
    if ([known ?? own, type].some((t) => this.isFree(t, !!known))) return true;
    if (known) return fitsUse(checker, known, { type, fromEmpty }, isOwnNeeded, () => false);

    if (needed.flags & (Any | Unknown) || given.flags & (Any | Never)) return true;
    const isServed = (g: ts.Type, n: ts.Type): boolean => this.serves(g, n, isOwnNeeded);
    if (given.isUnion()) return given.types.every((t) => isServed(t, needed));
    if (needed.isIntersection()) return needed.types.every((t) => isServed(given, t));
    if (needed.isUnion()) return needed.types.some((t) => isServed(given, t));
    // `A["id"]` or `A extends string ? 1 : 2`: only TypeScript can tell.
    if (own.flags & Instantiable) return true;
    if (type.flags & Instantiable) {
      if (!isOwnNeeded) return !(type.flags & TypeParameter);
      const limit = checker.getBaseConstraintOfType(type);
      return !!limit && limit !== type && isServed(limit, needed);
    }
    // One that serves is enough, but the index signature that properties make is that of them all.
    const isByPart = given.isIntersection() && !needed.getStringIndexType();
    if (isByPart && given.types.some((t) => isServed(t, needed))) return true;
    if (needed.flags & NonPrimitive) return true;
    // `A & { tag: 1 }` would be only the `{ tag: 1 }`.
    const value = given.isIntersection() ? given : checker.getApparentType(given);
    const isObject = (t: ts.Type): boolean =>
      (t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0;
    return isObject(value) && isObject(needed) && this.objectServes(value, needed, isOwnNeeded);
  }

  private isFree(type: ts.Type, isInside: boolean): boolean {
    if (this.free.has(type)) return true;
    return isInside && [...this.free].some((p) => hasParameter(this.checker, type, p));
  }

  private objectServes(given: ts.Type, needed: ts.Type, isOwnNeeded: boolean): boolean {
    const answers = this.found[isOwnNeeded ? 1 : 0];
    const ofGiven = answers.get(given) ?? new Map<ts.Type, boolean>();
    answers.set(given, ofGiven);
    const answer = ofGiven.get(needed);
    if (answer !== undefined) return answer;
    const pair = [given.symbol, needed.symbol] as const;
    const isSamePair = (other: typeof pair): boolean => pair.every((s, i) => s === other[i]);
    if (this.within.filter(isSamePair).length >= MOST_NESTED) return true;
    ofGiven.set(needed, true);
    this.within.push(pair);
    const isServed =
      this.isSameInstantiation(given, needed, isOwnNeeded) ||
      this.membersServe(given, needed, isOwnNeeded);
    this.within.pop();
    ofGiven.set(needed, isServed);
    return isServed;
  }

  /** `Promise<A>` for a `Promise<number>`, if `A` is a number. Otherwise its members say what fits. */
  private isSameInstantiation(given: ts.Type, needed: ts.Type, isOwnNeeded: boolean): boolean {
    if (!isTypeReference(given) || !isTypeReference(needed)) return false;
    if (given.target !== needed.target) return false;
    const theirs = argumentsOf(this.checker, needed);
    return argumentsOf(this.checker, given).every(
      (g, i) => this.serves(g, theirs[i], isOwnNeeded) && this.serves(theirs[i], g, !isOwnNeeded)
    );
  }

  private membersServe(given: ts.Type, needed: ts.Type, isOwnNeeded: boolean): boolean {
    const { checker } = this;
    const pairs = needed.getProperties().map((n) => [sameProperty(given, n), n] as const);
    const isThere = ([g, n]: (typeof pairs)[number]): boolean =>
      g ? (isOptional(n) || !isOptional(g)) && isSameSecret(g, n) : isOptional(n);
    if (!pairs.every(isThere)) return false;
    const isEmpty = given.getProperties().length === 0 && !hasSignatures(given);
    if (isWeak(needed) && !isEmpty && !pairs.some(([g]) => g)) return false;

    const isList = (t: ts.Type): boolean => checker.isArrayType(t) || checker.isTupleType(t);
    // The methods of two lists agree when their elements do.
    const areLists = isList(given) && isList(needed);
    const compared = areLists ? pairs.filter(([, n]) => /^(\d+|length)$/.test(n.name)) : pairs;
    return (
      compared.every(([g, n]) => {
        if (!g) return true;
        return this.serves(checker.getTypeOfSymbol(g), checker.getTypeOfSymbol(n), isOwnNeeded);
      }) &&
      this.signaturesServe(given.getCallSignatures(), needed.getCallSignatures(), isOwnNeeded) &&
      this.signaturesServe(
        given.getConstructSignatures(),
        needed.getConstructSignatures(),
        isOwnNeeded
      ) &&
      this.indexServes(given, needed, isOwnNeeded)
    );
  }

  private indexServes(given: ts.Type, needed: ts.Type, isOwnNeeded: boolean): boolean {
    const { checker } = this;
    const [byName, byNumber] = [needed.getStringIndexType(), needed.getNumberIndexType()];
    const entry = byName ?? byNumber;
    if (!entry || (byName && byName.flags & ts.TypeFlags.Any)) return true;
    const own = byName ? given.getStringIndexType() : elementOf(given);
    if (own) return this.serves(own, entry, isOwnNeeded);
    if (!isWrittenOut(given)) return false;
    return given
      .getProperties()
      .filter(({ name }) => byName || /^\d+$/.test(name))
      .flatMap((p) => membersOf(checker.getTypeOfSymbol(p)))
      .every((t) => t.flags & ts.TypeFlags.Undefined || this.serves(t, entry, isOwnNeeded));
  }

  private signaturesServe(
    given: readonly ts.Signature[],
    needed: readonly ts.Signature[],
    isOwnNeeded: boolean
  ): boolean {
    return needed.every((n) => given.some((g) => this.signatureServes(g, n, isOwnNeeded)));
  }

  private signatureServes(
    given: ts.Signature,
    needed: ts.Signature,
    isOwnNeeded: boolean,
    callbackOf?: CallbackOf
  ): boolean {
    const { checker } = this;
    const rest = restOf(needed);
    if (!rest && requiredOf(given) > needed.parameters.length) return false;
    const added = [given, needed]
      .flatMap((signature) => signature.typeParameters ?? [])
      .filter((p) => !this.free.has(p));
    added.forEach((p) => this.free.add(p));

    const kind = needed.declaration?.kind;
    const isMethod =
      !callbackOf &&
      (kind === ts.SyntaxKind.MethodDeclaration ||
        kind === ts.SyntaxKind.MethodSignature ||
        kind === ts.SyntaxKind.Constructor);
    const count = restOf(given) ? needed.parameters.length : given.parameters.length;
    const takes = Array.from({ length: count }).every((_, i) => {
      const [g, n] = [given, needed].map((signature) => parameterAt(checker, signature, i));
      if (!g || !n || this.serves(n, g, !isOwnNeeded)) return true;
      if (callbackOf) return false;
      const [ofG, ofN] = [g, n].map((t) => onlySignatureOf(checker, t));
      return ofG && ofN
        ? this.signatureServes(ofN, ofG, !isOwnNeeded, isMethod ? "method" : "function")
        : isMethod && this.serves(g, n, isOwnNeeded);
    });
    const tells = (): boolean => {
      const [g, n] = [given, needed].map((s) => checker.getTypePredicateOfSignature(s));
      return !n || (!!g && (!g.type || !n.type || this.serves(g.type, n.type, isOwnNeeded)));
    };
    const gives = (): boolean => {
      const [g, n] = [given, needed].map((s) => checker.getReturnTypeOfSignature(s));
      return (
        (n.flags & ts.TypeFlags.Void) !== 0 ||
        this.serves(g, n, isOwnNeeded) ||
        (callbackOf === "method" && this.serves(n, g, !isOwnNeeded))
      );
    };
    const isServed = takes && tells() && gives();
    added.forEach((p) => this.free.delete(p));
    return isServed;
  }
}

/** The property of `type` that has the name of `property`. `getProperty` doesn't know `[Symbol.iterator]`. */
function sameProperty(type: ts.Type, property: ts.Symbol): ts.Symbol | undefined {
  const { name, escapedName } = property;
  return name.startsWith("__@")
    ? type.getProperties().find((p) => p.escapedName === escapedName)
    : type.getProperty(name);
}

const isOptional = (property: ts.Symbol): boolean => (property.flags & Optional) !== 0;

/** A private or protected member is only itself, whatever its type. */
function isSameSecret(a: ts.Symbol, b: ts.Symbol): boolean {
  const { Private, Protected } = ts.ModifierFlags;
  const isSecret = ({ valueDeclaration: d }: ts.Symbol): boolean =>
    !!d && (ts.getCombinedModifierFlags(d) & (Private | Protected)) !== 0;
  return a.valueDeclaration === b.valueDeclaration || (!isSecret(a) && !isSecret(b));
}

const hasSignatures = (type: ts.Type): boolean =>
  type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0;

/**
 * An object type that is written out has the index signature that its properties make. A class or an
 * interface doesn't: another declaration could add to it.
 */
function isWrittenOut(type: ts.Type): boolean {
  if (type.isIntersection()) return type.types.every(isWrittenOut);
  const { ObjectLiteral, TypeLiteral } = ts.SymbolFlags;
  return ((type.symbol?.flags ?? 0) & (ObjectLiteral | TypeLiteral)) !== 0 && !hasSignatures(type);
}

/** Are all its members optional? Only a type with one of them serves then. */
function isWeak(type: ts.Type): boolean {
  const properties = type.getProperties();
  return (
    properties.length > 0 &&
    properties.every(isOptional) &&
    !hasSignatures(type) &&
    !type.getStringIndexType() &&
    !type.getNumberIndexType()
  );
}

const declarationOf = ({ valueDeclaration: d }: ts.Symbol): ts.ParameterDeclaration | undefined =>
  d && ts.isParameter(d) ? d : undefined;

/** The parameter `...rest` of a function. */
function restOf({ parameters }: ts.Signature): ts.Symbol | undefined {
  const last = parameters[parameters.length - 1];
  return last && declarationOf(last)?.dotDotDotToken ? last : undefined;
}

/** How many arguments a function has to have. */
function requiredOf(signature: ts.Signature): number {
  const isRequired = (parameter: ts.Symbol): boolean => {
    const declaration = declarationOf(parameter);
    return !(
      isOptional(parameter) ||
      declaration?.questionToken ||
      declaration?.initializer ||
      declaration?.dotDotDotToken
    );
  };
  return signature.parameters.filter(isRequired).length;
}

/** What `type[0]` gives. */
function elementOf(type: ts.Type): ts.Type | undefined {
  return type.getNumberIndexType() ?? type.getStringIndexType();
}

function parameterAt(
  checker: ts.TypeChecker,
  signature: ts.Signature,
  index: number
): ts.Type | undefined {
  const { parameters } = signature;
  const rest = restOf(signature);
  if (rest && index >= parameters.length - 1) return elementOf(checker.getTypeOfSymbol(rest));
  return parameters[index] && checker.getTypeOfSymbol(parameters[index]);
}

/** The signature of a function type that has nothing else. */
function onlySignatureOf(checker: ts.TypeChecker, type: ts.Type): ts.Signature | undefined {
  const value = checker.getNonNullableType(type);
  const [signature, ...more] = value.isUnion() ? [] : value.getCallSignatures();
  return more.length === 0 && value.getProperties().length === 0 ? signature : undefined;
}
