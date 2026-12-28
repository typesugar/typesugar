/**
 * Whether an instance for one type serves a value of another: the one
 * comparison that instance resolution and the derives use. Types are compared
 * through the checker, never by name (CLAUDE.md "Deciding what a type is").
 */

import * as ts from "typescript";

/**
 * Why an instance for `own` doesn't serve a value of `type`, or undefined when
 * it does. The two can be assigned to each other, which says less: a `Memo`
 * can be passed to an `Eq<Note>`, which then never compares its optional `by`.
 *
 * An instance serves every value of its own type, which is any type with the
 * same fields, all the way down ({@link isOneType}); a class is itself only.
 * It also serves three more kinds of value, which it reads all of, and a type
 * with the same fields where a field holds one of them:
 * - a primitive has no parts (an enum or a branded string for `number`, `string`),
 *   but an enum's instance needn't know every number;
 * - a union's instance reads each of its members;
 * - what a literal holds is known: nobody wrote `{ text: string }` for
 *   `{ text: "a" }`, so that value has no `by`, and an `Eq<Memo>` reads all of it.
 *
 * `isBuiltin` types have many methods, and which one differs says nothing.
 */
export function whyNotServed(
  checker: ts.TypeChecker,
  type: ts.Type,
  own: ts.Type,
  isBuiltin: (type: ts.Type) => boolean = () => false,
  within?: TypeComparison
): (() => string) | undefined {
  const state = within ?? newComparison();
  if (isOneType(checker, type, own, state)) return undefined;
  if (state.left <= 0) return () => "is too big to compare";
  const isAnother = () => "is another type";
  const isAny = (t: ts.Type) => (t.flags & ts.TypeFlags.Any) !== 0;
  if (isAny(type) || isAny(own)) return isAnother;
  // Inside another type this can be so (`Unit<"km">` for `Unit<"m">`); else
  // only when `own` is a generic's bare name, `Box`, and stands for its default.
  if (!checker.isTypeAssignableTo(type, own) || !checker.isTypeAssignableTo(own, type)) {
    return (!within && !isBuiltin(type) && difference(checker, type, own)) || isAnother;
  }
  if (isPrimitive(type)) {
    const isOnlyEnum = hasPlainNumber(type) && !hasPlainNumber(own);
    return isOnlyEnum ? () => "doesn't have every number" : undefined;
  }
  // Met again inside itself, the pair is served if everything else in it is.
  if (includesPair(state.served, type, own)) return undefined;
  const known = state.refused.get(type)?.get(own);
  if (known) return known;
  const before = state.served.length;
  state.served.push([type, own]);
  state.depth++;
  const why = whyNotRead(checker, type, own, state, isBuiltin);
  state.depth--;
  if (state.left <= 0) return () => "is too big to compare";
  if (why) {
    state.served.length = before;
    state.refused.set(type, (state.refused.get(type) ?? new Map()).set(own, why));
  }
  return why;
}

/** {@link whyNotServed} for two types that have parts, by those. */
function whyNotRead(
  checker: ts.TypeChecker,
  type: ts.Type,
  own: ts.Type,
  state: TypeComparison,
  isBuiltin: (type: ts.Type) => boolean
): (() => string) | undefined {
  const inside = (t: ts.Type, u: ts.Type) => whyNotServed(checker, t, u, undefined, state);
  const pairs = argumentPairs(checker, type, own);
  for (const [mine, theirs] of pairs ?? []) {
    const why = inside(mine, theirs);
    if (why) return () => `holds ${checker.typeToString(theirs)}, which ${why()}`;
  }
  // A generic's fields can ask more of an argument (`keyof T`), so they are
  // compared as well. A function that asks (`errors(): Record<keyof T, string>`)
  // isn't noticed: comparing them all makes `Map` and `Set` too big to compare.
  const isFunction = (t: ts.Type) =>
    pairs !== undefined && isPlainFunction(checker, checker.getNonNullableType(t));
  if (isFunction(type) || isSameFunction(checker, type, own, (t, u) => !inside(t, u))) {
    return undefined;
  }
  const isLiteral = isFromLiteral(type);
  const isAny = (t: ts.Type) => isLiteral && (t.flags & ts.TypeFlags.Any) !== 0;
  const isRead = (t: ts.Type, u: ts.Type) =>
    isAny(t) || isAny(u) || (isFunction(t) && isFunction(u)) || !inside(t, u);
  if (type.isUnion() || own.isUnion()) {
    const [mine, theirs] = [type, own].map((t) => (t.isUnion() ? t.types : [t]));
    if (mine.every((t) => theirs.some((u) => isRead(t, u)))) return undefined;
  }
  const why = difference(checker, type, own, state, isRead, isLiteral);
  return why && isBuiltin(type) ? () => "is another type" : why;
}

/** Is `t` the type of an object literal, or made from one (`Object.freeze({ … })`)? */
function isFromLiteral(t: ts.Type): boolean {
  if (!(t.flags & ts.TypeFlags.Object)) return false;
  if ((t.symbol?.flags ?? 0) & ts.SymbolFlags.ObjectLiteral) return true;
  const fields = t.getProperties();
  return (
    fields.length > 0 &&
    fields.every((p) => p.declarations?.some((d) => ts.isObjectLiteralExpression(d.parent)))
  );
}

/** The type arguments of `a` and `b` in step, when both are made from one generic (`Box<Memo>`, `Box<Note>`). */
function argumentPairs(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type
): (readonly [ts.Type, ts.Type])[] | undefined {
  const inStep = (mine: readonly ts.Type[], theirs: readonly ts.Type[]) =>
    mine.length > 0 && mine.length === theirs.length
      ? mine.map((t, i) => [t, theirs[i]] as const)
      : undefined;
  if (a.aliasSymbol && a.aliasSymbol === b.aliasSymbol) {
    return inStep(a.aliasTypeArguments ?? [], b.aliasTypeArguments ?? []);
  }
  if (![a, b].every((t) => hasObjectFlag(t, ts.ObjectFlags.Reference))) return undefined;
  const [x, y] = [a as ts.TypeReference, b as ts.TypeReference];
  return x.target === y.target || isSameTupleShape(checker, x, y)
    ? inStep(checker.getTypeArguments(x), checker.getTypeArguments(y))
    : undefined;
}

/** Two tuples that differ at most in labels, `[n: number]` and `[number]`: the checker makes a generic for each. */
export function isSameTupleShape(
  checker: ts.TypeChecker,
  a: ts.TypeReference,
  b: ts.TypeReference
) {
  if (!checker.isTupleType(a) || !checker.isTupleType(b)) return false;
  const [x, y] = [a.target as ts.TupleType, b.target as ts.TupleType];
  return (
    x.elementFlags.length === y.elementFlags.length &&
    x.elementFlags.every((flag, i) => flag === y.elementFlags[i])
  );
}

/** A primitive, a literal of one, an enum, a brand on one, or a union of those. */
function isPrimitive(t: ts.Type): boolean {
  if (t.isUnion()) return t.types.every(isPrimitive);
  if (t.isIntersection()) return t.types.some(isPrimitive);
  const { Object: object, NonPrimitive, Any, Unknown, Instantiable } = ts.TypeFlags;
  const isTemplate = (t.flags & (ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping)) !== 0;
  return isTemplate || !(t.flags & (object | NonPrimitive | Any | Unknown | Instantiable));
}

/** Can a value of this primitive type be a number that no enum has given a name? */
function hasPlainNumber(t: ts.Type): boolean {
  if (t.isUnionOrIntersection()) return t.types.some(hasPlainNumber);
  return (t.flags & ts.TypeFlags.NumberLike) !== 0 && (t.flags & ts.TypeFlags.EnumLike) === 0;
}

type TypePair = readonly [ts.Type, ts.Type];

/** One comparison, with all that it compares inside the two types. */
interface TypeComparison {
  /** Each pair is one type, if those still being compared are. */
  readonly same: TypePair[];
  /** Each is served ({@link whyNotServed}), if those still being compared are. */
  readonly served: TypePair[];
  /** Each type with those that it isn't, whatever comes of the others. */
  readonly different: Map<ts.Type, Set<ts.Type>>;
  /** Why an instance for the second type doesn't serve the first, whatever comes of the others. */
  readonly refused: Map<ts.Type, Map<ts.Type, () => string>>;
  /** How many pairs are being compared, each inside the one before. */
  depth: number;
  /** How many more comparisons may start. */
  left: number;
}

const newComparison = (): TypeComparison => ({
  same: [],
  served: [],
  different: new Map(),
  refused: new Map(),
  depth: 0,
  left: 10_000,
});

const includesPair = (pairs: readonly TypePair[], a: ts.Type, b: ts.Type) =>
  pairs.some(([x, y]) => x === a && y === b);

/**
 * Are `a` and `b` one type? They are when they have the same fields (or
 * members, or elements), and those are one type each: it doesn't matter how a
 * type is written, or what it is called. A class is itself only: see
 * {@link difference}. No after 10,000 comparisons, or 200 inside one another,
 * and `state.left` is 0 then: such a type can go on for ever.
 */
export function isOneType(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  state = newComparison()
): boolean {
  // The checker has several `any`s: one for a name that it can't find, for example.
  if (a === b || (a.flags & b.flags & ts.TypeFlags.Any) !== 0) return true;
  // Met again inside itself, a pair is one type if everything else in it is.
  if (includesPair(state.same, a, b)) return true;
  if (state.different.get(a)?.has(b)) return false;
  if (state.depth >= 200 || state.left <= 0) {
    state.left = 0;
    return false;
  }
  state.left--;
  state.depth++;
  const before = state.same.length;
  state.same.push([a, b]);
  const isSame = (x: ts.Type, y: ts.Type) => isOneType(checker, x, y, state);
  const isOne =
    // Enough for one generic, whose methods can be generic too (`Array.map`).
    argumentPairs(checker, a, b)?.every(([x, y]) => isSame(x, y)) ||
    (isFunctionType(a) && isFunctionType(b)
      ? isSameFunction(checker, a, b, isSame)
      : !difference(checker, a, b, state));
  state.depth--;
  // The answer is kept, or each way to a type compares it again. A no also
  // takes back each yes from inside, which can rest on this pair.
  if (!isOne) {
    state.same.length = before;
    state.different.set(a, (state.different.get(a) ?? new Set()).add(b));
  }
  return isOne;
}

/** A function without anything else that can be read: no properties, no `new`. */
function isPlainFunction(checker: ts.TypeChecker, t: ts.Type): boolean {
  const others = [t.getConstructSignatures(), t.getProperties(), checker.getIndexInfosOfType(t)];
  return t.getCallSignatures().length > 0 && others.every((found) => found.length === 0);
}

/**
 * Two plain functions with one signature each that isn't generic, whose
 * parameters and results are one type each.
 */
function isSameFunction(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  isSame: (x: ts.Type, y: ts.Type) => boolean
): boolean {
  if (![a, b].every((t) => isPlainFunction(checker, t))) return false;
  const [[s, ...more], [t, ...others]] = [a.getCallSignatures(), b.getCallSignatures()];
  if (more.length + others.length > 0 || s.typeParameters || t.typeParameters) return false;
  const kindOf = ({ valueDeclaration: d }: ts.Symbol) =>
    d && ts.isParameter(d) && (d.dotDotDotToken ? "rest" : checker.isOptionalParameter(d));
  return (
    s.parameters.length === t.parameters.length &&
    s.parameters.every((p, i) => {
      const [mine, theirs] = [p, t.parameters[i]];
      return (
        kindOf(mine) === kindOf(theirs) &&
        isSame(checker.getTypeOfSymbol(mine), checker.getTypeOfSymbol(theirs))
      );
    }) &&
    isSame(s.getReturnType(), t.getReturnType())
  );
}

/**
 * Is an instance for `b` one for a field that is written as `a`? For the type
 * itself, or for one generic with arguments that are one type each: the checker
 * makes a type for each `Box<{ n: number }>` that is written.
 */
export function isSameReference(checker: ts.TypeChecker, a: ts.Type, b: ts.Type): boolean {
  if (a === b) return true;
  // `b` may have another name for `a`, as in `type UserPage = Page<User>`.
  if (!a.aliasSymbol) {
    // By the arguments, also one that no field uses: `Page<string>` isn't `Page<User>`.
    return argumentPairs(checker, a, b)?.every(([x, y]) => isOneType(checker, x, y)) ?? false;
  }
  const [args, others] = [a.aliasTypeArguments ?? [], b.aliasTypeArguments ?? []];
  return (
    a.aliasSymbol === b.aliasSymbol &&
    args.length > 0 &&
    args.length === others.length &&
    args.every((t, i) => isOneType(checker, t, others[i]))
  );
}

/**
 * Is `b` the generic type of `a` with another argument? Not where the argument
 * is a type parameter: `@impl Clone<Feature>` names all of `Feature<G>`.
 */
export function isOtherUse(checker: ts.TypeChecker, a: ts.Type, b: ts.Type): boolean {
  return (argumentPairs(checker, a, b) ?? []).some(
    ([x, y]) => !(y.flags & ts.TypeFlags.TypeParameter) && !isOneType(checker, x, y)
  );
}

function hasObjectFlag(t: ts.Type, flag: ts.ObjectFlags): boolean {
  return (t.flags & ts.TypeFlags.Object) !== 0 && ((t as ts.ObjectType).objectFlags & flag) !== 0;
}

/**
 * Why an instance for `b` doesn't read all of an `a`, as what `b` "has" or
 * "is" (a function, because the text is for errors only), or undefined when
 * it does: `a` and `b` have the same members (two unions) or the same fields
 * and index signatures, each of one type. `readonly` changes nothing that is
 * read. A class's values also have a prototype and may hold what no field
 * shows, so a class, or a field that one declares (`Readonly<Point>`), is
 * only read by an instance for that class.
 *
 * `isSame` compares the parts. With `isLiteral`, `a` is the type of a literal:
 * `b` may have more fields, which the value lacks.
 */
export function difference(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  state?: TypeComparison,
  isSame = (x: ts.Type, y: ts.Type) => isOneType(checker, x, y, state),
  isLiteral = false
): (() => string) | undefined {
  const text = (t: ts.Type) => checker.typeToString(t);
  const declares = (what: string, theirs: ts.Type, mine: ts.Type) => () =>
    `declares ${what} as ` +
    (text(theirs) === text(mine) ? "another type" : `${text(theirs)}, not ${text(mine)}`);
  if (a.isUnion() && b.isUnion()) {
    const added = a.types.find((t) => !b.types.some((u) => isSame(t, u)));
    if (added) {
      return () => {
        const near = b.types.find(
          (t) =>
            !checker.isArrayLikeType(t) &&
            checker.isTypeAssignableTo(added, t) &&
            checker.isTypeAssignableTo(t, added)
        );
        const why = near && difference(checker, added, near);
        return why
          ? `has the member ${text(near)}, which ${why()}`
          : `has no member ${text(added)}`;
      };
    }
    const hasMore = b.types.some((u) => !a.types.some((t) => isSame(t, u)));
    return hasMore ? () => "has other members too" : undefined;
  }
  const [mine, theirs] = [fieldsOf(a), fieldsOf(b)];
  if (!mine || !theirs) return () => "is another type";
  const [indexes, others] = [a, b].map((t) => checker.getIndexInfosOfType(t));
  if (!isLiteral && mine.size + indexes.length === 0) return () => "is another type";
  const nameOf = (field: ts.Symbol) => `\`${checker.symbolToString(field)}\``;
  // First of all, what the instance wouldn't read.
  for (const [key, p] of mine) if (!theirs.has(key)) return () => `has no ${nameOf(p)}`;
  for (const [key, q] of theirs) {
    if (!isLiteral && !mine.has(key)) return () => `also has ${nameOf(q)}`;
  }
  if (((a.symbol?.flags ?? 0) & ts.SymbolFlags.Class) !== 0 && a.symbol !== b.symbol) {
    return () => "is another type, and a class needs an instance of its own";
  }
  for (const [key, p] of mine) {
    const q = theirs.get(key)!;
    if (!isLiteral && isOptional(p) !== isOptional(q)) {
      return () => `declares ${nameOf(q)} as ${isOptional(q) ? "optional" : "required"}`;
    }
    if (
      !isLiteral &&
      isClassMember(p) &&
      !p.declarations!.some((d) => q.declarations?.includes(d))
    ) {
      return () => `doesn't take ${nameOf(q)} from the class that ${text(a)} is made from`;
    }
    const [has, wants] = [q, p].map((field) => checker.getTypeOfSymbol(field));
    if (!isSame(wants, has)) return declares(nameOf(q), has, wants);
  }
  for (const i of indexes) {
    const other = others.find((o) => o.keyType === i.keyType);
    if (!other) return () => `has no [key: ${text(i.keyType)}]`;
    if (!isSame(i.type, other.type)) {
      return declares(`[key: ${text(i.keyType)}]`, other.type, i.type);
    }
  }
  return !isLiteral && others.length > indexes.length
    ? () => "also has an index signature"
    : undefined;
}

/** Is `p` declared in a class, also when the type is made from the class, as `Pick<C, "x">` is? */
function isClassMember(p: ts.Symbol): boolean {
  const isIn = (d: ts.Declaration) =>
    ts.isClassLike(d.parent) || ts.isParameterPropertyDeclaration(d, d.parent);
  return p.declarations?.some(isIn) ?? false;
}

export function isOptional(field: ts.Symbol): boolean {
  return (field.flags & ts.SymbolFlags.Optional) !== 0;
}

/** The fields and methods of `t` by key. Not for a branded primitive or a function. */
function fieldsOf(t: ts.Type): ReadonlyMap<ts.__String, ts.Symbol> | undefined {
  const constituents = t.isIntersection() ? t.types : [t];
  if (!constituents.every((m) => m.flags & ts.TypeFlags.Object) || isFunctionType(t)) {
    return undefined;
  }
  return new Map(t.getProperties().map((p) => [p.escapedName, p]));
}

/** Values of this type are functions or constructors. */
export function isFunctionType(t: ts.Type): boolean {
  return t.getCallSignatures().length > 0 || t.getConstructSignatures().length > 0;
}

/** A literal, or an object of them (`{ readonly Person: true }`): its values are all alike. */
export function hasOneValue(checker: ts.TypeChecker, type: ts.Type, depth = 0): boolean {
  if (type.flags & ts.TypeFlags.Unit) return true;
  const fields = type.getProperties();
  return (
    depth < 3 &&
    (type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0 &&
    fields.length > 0 &&
    !isFunctionType(type) &&
    checker.getIndexInfosOfType(type).length === 0 &&
    fields.every(
      (f) =>
        !(f.flags & ts.SymbolFlags.Optional) &&
        hasOneValue(checker, checker.getTypeOfSymbol(f), depth + 1)
    )
  );
}
