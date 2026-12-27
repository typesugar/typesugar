/**
 * The second and later types of a generic instance: does `SetLike<Set<A>, A>`, with `A` known from
 * the first type, fit where a `SetLike<Set<number>, unknown>` is asked for?
 *
 * TypeScript would say so, but only of a type that exists, and none can be made: the checker layer
 * for TypeScript 7 has no call for that. So the two are compared here, part by part, by TypeScript's
 * own rules, down to the parts that are known. TypeScript compares those. Where a part can't be told,
 * the instance fits.
 */

import * as ts from "typescript";
import { hasUnknownKeys, type MacroContext } from "@typesugar/core";
import { isArray } from "./call-result.js";
import type { GenericInstance } from "./generic-instance.js";
import { isFunctionType, isOptional } from "./one-type.js";
import { ParameterUses } from "./parameter-uses.js";
import { isTypeReference, membersOf } from "./same-type.js";
import {
  atEachPlace,
  elementsOf,
  onlySignatureOf,
  parametersOf,
  takesEither,
} from "./signature-parts.js";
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
  { program, typeChecker: checker }: MacroContext,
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
    const isTaken = members.some(({ taken }) => taken);
    const isGiven = !isTaken || members.some(({ taken }) => !taken);
    const comparison = new Comparison(program, checker, params, bound, fromEmpty);
    // What gives something can stand for what gives nothing, but not a promise of something.
    const isDropped = (t: ts.Type): boolean => (t.flags & ts.TypeFlags.Void) !== 0;
    const isServed = (t: ts.Type): boolean =>
      (!isTaken || comparison.serves(t, own, true)) &&
      (!isGiven || isDropped(t) || comparison.serves(own, t, false));
    return isServed(type) || isServed(widened(checker, asked).type!) ? 1 : undefined;
  });
  return fits.every((fit) => fit !== undefined) ? fits : undefined;
}

/** How often a pair of declarations is compared inside itself: `Box<Box<A>>` with a `Cell<Cell<string>>`. */
const MOST_NESTED = 3;

/** The same for one declaration, where only the type arguments are compared. */
const MOST_ARGUMENTS = 20;

/** The most pairs to compare for one question. After that the rest fits. */
const MOST_PAIRS = 10_000;

/**
 * Is a value of the type `given` one of `needed`? One of the two is the instance's own: `needed`
 * where `isOwnNeeded`, and `given` where not.
 */
class Comparison {
  /** Each `given` that is a `needed`, or is taken for one while the two are being compared. */
  private readonly served: (readonly [ts.Type, ts.Type])[] = [];
  /** Each `given` with what it isn't. */
  private readonly refused = new Map<ts.Type, Set<ts.Type>>();
  /** The declarations that are being compared, from the outside in. */
  private readonly within: (readonly [ts.Symbol, ts.Symbol])[] = [];
  private pairs = 0;

  constructor(
    private readonly program: ts.Program,
    private readonly checker: ts.TypeChecker,
    private readonly params: readonly ts.Type[],
    private readonly bound: Bindings,
    private readonly fromEmpty: boolean | undefined
  ) {}

  serves(given: ts.Type, needed: ts.Type, isOwnNeeded: boolean): boolean {
    const { checker, params, bound, fromEmpty } = this;
    if (++this.pairs > MOST_PAIRS) return true;
    const [own, type] = isOwnNeeded ? [needed, given] : [given, needed];
    const { Any, Unknown, Never, NonPrimitive, TypeParameter, Instantiable } = ts.TypeFlags;
    const known = knownType(checker, own, params, bound);
    if (known) return fitsUse(checker, known, { type, fromEmpty }, isOwnNeeded, () => false);

    if (needed.flags & (Any | Unknown) || given.flags & (Any | Never)) return true;
    const isServed = (g: ts.Type, n: ts.Type): boolean => this.serves(g, n, isOwnNeeded);
    if (given.isUnion()) return given.types.every((t) => isServed(t, needed));
    if (needed.isIntersection()) {
      if (needed.types.every((t) => isServed(given, t))) return true;
      // None of the parts of `{ a?: Dog } & { b?: Dog }` need have a member in common with `given`.
      if (!needed.types.every(isObject)) return false;
    }
    if (needed.isUnion())
      return (
        needed.types.some((t) => isServed(given, t)) || this.isSplit(given, needed, isOwnNeeded)
      );
    // `A["id"]`, `A extends string ? 1 : 2` or `{ [K in keyof A]: A[K] }`: only TypeScript can tell.
    if (own.flags & Instantiable || hasUnknownKeys(checker, own)) return true;
    if (type.flags & Instantiable) {
      // Nothing but itself is surely a function's `T`. What is a `T["id"]` can't be told either.
      if (!isOwnNeeded) return !(type.flags & TypeParameter);
      const limit = checker.getBaseConstraintOfType(type);
      return !!limit && limit !== type && isServed(limit, needed);
    }
    // One that serves is enough, but the index signature that properties make is that of them all.
    const isByPart = given.isIntersection() && !needed.getStringIndexType();
    if (isByPart && given.types.some((t) => isServed(t, needed))) return true;
    if (needed.flags & NonPrimitive) return true;
    // The apparent type of `A & { tag: 1 }` is only the `{ tag: 1 }`.
    const value = given.isIntersection() ? given : checker.getApparentType(given);
    return isObject(value) && isObject(needed) && this.objectServes(value, needed, isOwnNeeded);
  }

  /**
   * A `{ ok: boolean; value: A }` is a `{ ok: true; value: Dog } | { ok: false; value: Dog }`: each
   * value of `ok` is in one of them.
   */
  private isSplit(given: ts.Type, needed: ts.UnionType, isOwnNeeded: boolean): boolean {
    const { checker } = this;
    if (!isObject(given)) return false;
    return given.getProperties().some((p) => {
      const values = membersOf(checker.getTypeOfSymbol(p));
      if (values.length < 2 || !values.every((t) => t.flags & ts.TypeFlags.Unit)) return false;
      return values.every((value) =>
        needed.types.some((t) => {
          const own = isObject(t) && t.getProperty(p.name);
          return (
            own &&
            checker.isTypeAssignableTo(value, checker.getTypeOfSymbol(own)) &&
            this.structureServes(given, t, isOwnNeeded, p.name)
          );
        })
      );
    });
  }

  private objectServes(given: ts.Type, needed: ts.Type, isOwnNeeded: boolean): boolean {
    if (this.served.some(([g, n]) => g === given && n === needed)) return true;
    if (this.refused.get(given)?.has(needed)) return false;
    const pair = [given.symbol, needed.symbol] as const;
    const isSamePair = (other: typeof pair): boolean => pair.every((s, i) => s === other[i]);
    const isSameTarget =
      isTypeReference(given) && isTypeReference(needed) && given.target === needed.target;
    const most = isSameTarget ? MOST_ARGUMENTS : MOST_NESTED;
    if (this.within.filter(isSamePair).length >= most) return true;
    const before = this.served.length;
    this.served.push([given, needed]);
    this.within.push(pair);
    const isServed = isSameTarget
      ? this.argumentsServe(given, needed, isOwnNeeded)
      : this.structureServes(given, needed, isOwnNeeded);
    this.within.pop();
    // What was a yes only because this was taken for one goes too.
    if (!isServed) {
      this.served.length = before;
      this.refused.set(given, (this.refused.get(given) ?? new Set()).add(needed));
    }
    return isServed;
  }

  /** Is a `Promise<A>` a `Promise<number>`? */
  private argumentsServe(
    given: ts.TypeReference,
    needed: ts.TypeReference,
    isOwnNeeded: boolean
  ): boolean {
    const { program, checker } = this;
    const uses = ParameterUses.in(program, checker).of(given.target);
    const theirs = argumentsOf(checker, needed);
    return argumentsOf(checker, given).every((g, i) => {
      const isGiven = () => this.serves(g, theirs[i], isOwnNeeded);
      const isTaken = () => this.serves(theirs[i], g, !isOwnNeeded);
      const does = { given: isGiven, taken: isTaken, either: () => isGiven() || isTaken() };
      return [...uses[i]].every((use) => does[use]());
    });
  }

  private structureServes(
    given: ts.Type,
    needed: ts.Type,
    isOwnNeeded: boolean,
    /** A member that is left out. */
    except?: string
  ): boolean {
    const { checker } = this;
    const all = needed.getProperties().filter(({ name }) => name !== except);
    // Of an `A & { tag: 1 }`, what is known of `A` too.
    const parts = given.isIntersection() ? given.types.map((t) => this.bound.get(t) ?? t) : [given];
    const pairs = all.map((n) => [parts.flatMap((t) => sameProperty(t, n) ?? []), n] as const);
    const isThere = ([gs, n]: (typeof pairs)[number]): boolean =>
      gs.length > 0
        ? gs.some((g) => (isOptional(n) || !isOptional(g)) && isSameSecret(g, n))
        : isOptional(n) || (isFunctionType(given) && n.name.startsWith("__@hasInstance@"));
    if (!pairs.every(isThere)) return false;
    const isEmpty = !parts.some((t) => t.getProperties().length > 0 || isFunctionType(t));
    if (isWeak(needed) && !isEmpty && !pairs.some(([gs]) => gs.length > 0)) return false;

    const isServed = ([gs, n]: (typeof pairs)[number]): boolean =>
      gs.length === 0 ||
      gs.some((g) =>
        this.serves(checker.getTypeOfSymbol(g), checker.getTypeOfSymbol(n), isOwnNeeded)
      );
    // The methods of two lists agree when what is in them does.
    if (isArray(checker, given) && isArray(checker, needed)) {
      const [inGiven, inNeeded] = [given, needed].map((list) => elementsOf(checker, list));
      return (
        pairs.filter(([, { name }]) => name === "length").every(isServed) &&
        atEachPlace(inGiven, inNeeded, (all, those) =>
          all.every((g) => those.some((n) => this.serves(g, n, isOwnNeeded)))
        )
      );
    }
    // What is quick to compare comes first.
    const isMethod = ([, n]: (typeof pairs)[number]): boolean =>
      (n.flags & ts.SymbolFlags.Method) !== 0;
    return (
      pairs.filter((pair) => !isMethod(pair)).every(isServed) &&
      this.signaturesServe(given.getCallSignatures(), needed.getCallSignatures(), isOwnNeeded) &&
      this.signaturesServe(
        given.getConstructSignatures(),
        needed.getConstructSignatures(),
        isOwnNeeded
      ) &&
      this.indexServes(given, needed, isOwnNeeded) &&
      pairs.filter(isMethod).every(isServed)
    );
  }

  private indexServes(given: ts.Type, needed: ts.Type, isOwnNeeded: boolean): boolean {
    const { checker } = this;
    const [byName, byNumber] = [needed.getStringIndexType(), needed.getNumberIndexType()];
    const entry = byName ?? byNumber;
    // Any object is a `Record<string, any>`, an interface's too.
    if (!entry || (byName && byName.flags & ts.TypeFlags.Any)) return true;
    const givenEntry = byName ? given.getStringIndexType() : elementOf(given);
    if (givenEntry) return this.serves(givenEntry, entry, isOwnNeeded);
    if (!isWrittenOut(given)) return false;
    // `{ a?: A }` is a `Record<string, Dog>`, but `{ a: A | undefined }` isn't.
    const isServed = (p: ts.Symbol): boolean =>
      membersOf(checker.getTypeOfSymbol(p)).every(
        (t) =>
          (isOptional(p) && t.flags & ts.TypeFlags.Undefined) || this.serves(t, entry, isOwnNeeded)
      );
    return given.getProperties().every((p) => (!byName && !/^\d+$/.test(p.name)) || isServed(p));
  }

  private signaturesServe(
    given: readonly ts.Signature[],
    needed: readonly ts.Signature[],
    isOwnNeeded: boolean
  ): boolean {
    return needed.every((n) => given.some((g) => this.signatureServes(g, n, isOwnNeeded)));
  }

  /**
   * `isCallback`: a function that a method takes. What it gives may be wider or narrower, what it
   * takes may not.
   */
  private signatureServes(
    given: ts.Signature,
    needed: ts.Signature,
    isOwnNeeded: boolean,
    isCallback = false
  ): boolean {
    const { checker } = this;
    const [taken, passed] = [given, needed].map((s) => parametersOf(checker, s));
    if (!passed.isOpen && taken.required > passed.first.length) return false;
    const isEither = !isCallback && takesEither(this.program, needed);
    const takes = (g: ts.Type, n: ts.Type): boolean => {
      if (this.serves(n, g, !isOwnNeeded)) return true;
      if (!isEither) return false;
      const [ofG, ofN] = [g, n].map((t) => onlySignatureOf(checker, t));
      return ofG && ofN
        ? this.signatureServes(ofN, ofG, !isOwnNeeded, true)
        : this.serves(g, n, isOwnNeeded);
    };
    const takesAll = atEachPlace(taken, passed, (all, those) =>
      those.every((n) => all.some((g) => takes(g, n)))
    );
    const tells = (): boolean => {
      const [g, n] = [given, needed].map((s) => checker.getTypePredicateOfSignature(s));
      return !n || (!!g && (!g.type || !n.type || this.serves(g.type, n.type, isOwnNeeded)));
    };
    const gives = (): boolean => {
      const [g, n] = [given, needed].map((s) => checker.getReturnTypeOfSignature(s));
      // A `() => A` is a `() => void`: nobody looks at what it gives.
      return (
        (n.flags & ts.TypeFlags.Void) !== 0 ||
        this.serves(g, n, isOwnNeeded) ||
        (isCallback && this.serves(n, g, !isOwnNeeded))
      );
    };
    return takesAll && tells() && gives();
  }
}

const isObject = (t: ts.Type): boolean =>
  (t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0;

/** The property of `type` that has the name of `property`, which can be `[Symbol.iterator]` or `#secret`. */
function sameProperty(type: ts.Type, property: ts.Symbol): ts.Symbol | undefined {
  const { name, escapedName } = property;
  return /^__[@#]/.test(escapedName as string)
    ? type.getProperties().find((p) => p.escapedName === escapedName)
    : type.getProperty(name);
}

/** A private or protected member is only itself, whatever its type. (A `#secret` has a name of its own.) */
function isSameSecret(a: ts.Symbol, b: ts.Symbol): boolean {
  const { Private, Protected } = ts.ModifierFlags;
  const isSecret = ({ valueDeclaration: d }: ts.Symbol): boolean =>
    !!d && (ts.getCombinedModifierFlags(d) & (Private | Protected)) !== 0;
  return a.valueDeclaration === b.valueDeclaration || (!isSecret(a) && !isSecret(b));
}

/**
 * An object type that is written out has the index signature that its properties make. A class or an
 * interface doesn't: another declaration could add to it.
 */
function isWrittenOut(type: ts.Type): boolean {
  if (type.isIntersection()) return type.types.every(isWrittenOut);
  const { ObjectLiteral, TypeLiteral } = ts.SymbolFlags;
  return ((type.symbol?.flags ?? 0) & (ObjectLiteral | TypeLiteral)) !== 0 && !isFunctionType(type);
}

/** Are all its members optional? Only a type with one of them serves then. */
function isWeak(type: ts.Type): boolean {
  const properties = type.getProperties();
  return (
    properties.length > 0 &&
    properties.every(isOptional) &&
    !isFunctionType(type) &&
    !type.getStringIndexType() &&
    !type.getNumberIndexType()
  );
}

/** What `type[0]` gives. */
function elementOf(type: ts.Type): ts.Type | undefined {
  return type.getNumberIndexType() ?? type.getStringIndexType();
}
