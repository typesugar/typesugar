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
 * An instance serves its own type, and one with exactly the same fields
 * ({@link difference}); for one generic, the same goes for its arguments. A
 * value can also have a type that nobody declared, and is served by an
 * instance that reads all of it:
 * - a primitive has no parts (an enum or a branded string for `number`, `string`);
 * - a union's instance reads each of its members;
 * - what a literal holds is known ({@link isReadWhole}).
 *
 * `isBuiltin` types have many methods, and which one differs says nothing.
 */
export function whyNotServed(
  checker: ts.TypeChecker,
  type: ts.Type,
  own: ts.Type,
  isBuiltin: (type: ts.Type) => boolean = () => false,
  depth = 0
): (() => string) | undefined {
  if (isOneType(checker, type, own)) return undefined;
  const isAnother = () => "is another type";
  if (depth > 10 || (type.flags | own.flags) & ts.TypeFlags.Any) return isAnother;
  // Inside another type this can be so (`Unit<"km">` for `Unit<"m">`); else
  // only when `own` is a generic's bare name, `Box`, and stands for its default.
  if (!checker.isTypeAssignableTo(type, own) || !checker.isTypeAssignableTo(own, type)) {
    return (!depth && !isBuiltin(type) && difference(checker, type, own)) || isAnother;
  }
  if (isPrimitive(type)) return undefined;
  const pairs = argumentPairs(checker, type, own);
  for (const [mine, theirs] of pairs ?? []) {
    const inside = whyNotServed(checker, mine, theirs, isBuiltin, depth + 1);
    if (inside) return () => `holds ${checker.typeToString(theirs)}, which ${inside()}`;
  }
  if (pairs || isReadWhole(checker, type, own, depth)) return undefined;
  const why = difference(checker, type, own);
  return why && isBuiltin(type) ? isAnother : why;
}

/**
 * Does an instance for `own` read all of a value whose type comes from a
 * literal, or is a member of the union `own`? Nobody wrote `{ text: string }`
 * for `{ text: "a" }`: that value has no `by`, so an `Eq<Memo>` reads all of it.
 */
function isReadWhole(checker: ts.TypeChecker, type: ts.Type, own: ts.Type, depth: number): boolean {
  const isRead = (t: ts.Type, u: ts.Type) => !whyNotServed(checker, t, u, undefined, depth + 1);
  if (own.isUnion()) {
    const members = type.isUnion() ? type.types : [type];
    return members.every((t) => own.types.some((u) => isRead(t, u)));
  }
  if (isFunctionType(type)) {
    const { Function: fn, Method } = ts.SymbolFlags;
    const isValue = ((type.symbol?.flags ?? 0) & (fn | Method)) !== 0;
    return isValue && isFunctionType(own) && type.getProperties().length === 0;
  }
  const theirs = isFromLiteral(type) ? fieldsOf(own) : undefined;
  if (!theirs) return false;
  const isAny = (t: ts.Type) => (t.flags & ts.TypeFlags.Any) !== 0;
  const isPartRead = (t: ts.Type, u: ts.Type | undefined) =>
    u !== undefined && (isAny(t) || isAny(u) || isRead(t, u));
  const indexes = checker.getIndexInfosOfType(own);
  return (
    type.getProperties().every((p) => {
      const q = theirs.get(p.escapedName);
      return isPartRead(checker.getTypeOfSymbol(p), q && checker.getTypeOfSymbol(q));
    }) &&
    checker
      .getIndexInfosOfType(type)
      .every((i) => isPartRead(i.type, indexes.find((o) => o.keyType === i.keyType)?.type))
  );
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
function isSameTupleShape(checker: ts.TypeChecker, a: ts.TypeReference, b: ts.TypeReference) {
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

/** What {@link isOneType} is in the middle of comparing, and how many more comparisons it may start. */
interface TypeComparison {
  readonly pairs: Array<readonly [ts.Type, ts.Type]>;
  left: number;
}

/**
 * Are `a` and `b` one type? An interface or a class is its declaration
 * (CLAUDE.md: identity, not names), with arguments that are one type too. A
 * type without a declaration of its own (a union, an intersection, a literal,
 * a mapped type such as `Readonly<Point>`), whatever aliases name it, is its
 * parts. No after 10,000 comparisons, or 50 inside one another: such a type
 * can go on for ever.
 */
export function isOneType(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  state: TypeComparison = { pairs: [], left: 10_000 }
): boolean {
  if (a === b) return true;
  const isMapped = (t: ts.Type) => hasObjectFlag(t, ts.ObjectFlags.Mapped);
  const isMadeOfParts = (t: ts.Type) =>
    t.isUnionOrIntersection() || isMapped(t) || hasObjectFlag(t, ts.ObjectFlags.Anonymous);
  const areReferences = [a, b].every((t) => hasObjectFlag(t, ts.ObjectFlags.Reference));
  const hasParts = (isMadeOfParts(a) && isMadeOfParts(b)) || isMapped(a) || isMapped(b);
  if (!areReferences && !hasParts) return false;
  // Met again inside itself, a pair is one type if everything else in it is.
  if (state.pairs.some(([x, y]) => x === a && y === b)) return true;
  if (state.pairs.length >= 50 || state.left-- <= 0) return false;
  state.pairs.push([a, b]);
  try {
    if (!areReferences) return !difference(checker, a, b, state);
    const [x, y] = [a as ts.TypeReference, b as ts.TypeReference];
    const [args, others] = [checker.getTypeArguments(x), checker.getTypeArguments(y)];
    return (
      x.target === y.target &&
      args.length === others.length &&
      args.every((t, i) => isOneType(checker, t, others[i], state))
    );
  } finally {
    state.pairs.pop();
  }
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
    const isReference = (t: ts.Type) => hasObjectFlag(t, ts.ObjectFlags.Reference);
    return isReference(a) && isReference(b) && isOneType(checker, a, b);
  }
  const [args, others] = [a.aliasTypeArguments ?? [], b.aliasTypeArguments ?? []];
  return (
    a.aliasSymbol === b.aliasSymbol &&
    args.length > 0 &&
    args.length === others.length &&
    args.every((t, i) => isOneType(checker, t, others[i]))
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
 */
export function difference(
  checker: ts.TypeChecker,
  a: ts.Type,
  b: ts.Type,
  state?: TypeComparison
): (() => string) | undefined {
  const text = (t: ts.Type) => checker.typeToString(t);
  const isSame = (x: ts.Type, y: ts.Type) => isOneType(checker, x, y, state);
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
  if (mine.size + indexes.length === 0) return () => "is another type";
  const nameOf = (field: ts.Symbol) => `\`${checker.symbolToString(field)}\``;
  // First of all, what the instance wouldn't read.
  for (const [key, p] of mine) if (!theirs.has(key)) return () => `has no ${nameOf(p)}`;
  for (const [key, q] of theirs) if (!mine.has(key)) return () => `also has ${nameOf(q)}`;
  if (((a.symbol?.flags ?? 0) & ts.SymbolFlags.Class) !== 0) {
    return () => "is another type, and a class needs an instance of its own";
  }
  for (const [key, p] of mine) {
    const q = theirs.get(key)!;
    if (isOptional(p) !== isOptional(q)) {
      return () => `declares ${nameOf(q)} as ${isOptional(q) ? "optional" : "required"}`;
    }
    if (isClassMember(p) && !p.declarations!.some((d) => q.declarations?.includes(d))) {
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
  return others.length > indexes.length ? () => "also has an index signature" : undefined;
}

/** Is `p` declared in a class, also when the type is made from the class, as `Pick<C, "x">` is? */
function isClassMember(p: ts.Symbol): boolean {
  const isIn = (d: ts.Declaration) =>
    ts.isClassLike(d.parent) || ts.isParameterPropertyDeclaration(d, d.parent);
  return p.declarations?.some(isIn) ?? false;
}

function isOptional(field: ts.Symbol): boolean {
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
