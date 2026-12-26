/**
 * An `@opaque` or `@adt` value used as a structural type (PEP-060 item 3).
 *
 * TypeScript sees the interface, so it accepts a `Meters` for
 * `{ value: number }`, for `T extends { value: number }` and for any other type
 * that asks for a member the interface declares and the run-time value doesn't
 * have. The code that receives it reads `undefined` or throws.
 *
 * TypeScript itself finds these. The checked program (B) is made once more (C),
 * and each member that typesugar rewrites, and that the representation lacks,
 * is marked optional there. Every place where TypeScript compares two types, of
 * whatever syntax, then rejects such a value for a type that requires the
 * member: "Property 'value' is optional in type 'Meters' but required in type
 * '…'". The same opaque type on both sides, a type parameter, `object` and a
 * type whose members are optional accept it as before, because TypeScript
 * decides that as well.
 *
 * C's types can differ from B's. With its members optional, `Meters` accepts
 * more, so an overload or a conditional type can go another way in C. An error
 * of C's is therefore only a question: it is reported if B's own types say the
 * same, that an erased value (or type argument) is there, and is given to
 * something that requires the member ({@link confirm}). The opposite is a known
 * limit: where another overload takes the value in C, nothing is reported.
 *
 * A member that typesugar doesn't rewrite (`readonly __currency: "USD"`) isn't
 * marked. It can be a brand, which tells two types apart and is never read; a
 * direct read of one is TS9228. What decides is the type's rewrite entry.
 *
 * C is asked for errors only. It is never emitted, and its marks are on
 * symbols of its own: the files that declare the types are parsed for it.
 */

import * as ts from "typescript";
import { type HasMember, forEachTypeWithin, programWithInsertions } from "@typesugar/core";
import type { ErasedType } from "./surviving-members.js";

/** TypeScript's "Property '{0}' is optional in type '{1}' but required in type '{2}'." */
const OPTIONAL_BUT_REQUIRED = 2327;

/** "No overload matches this call." The reasons with it can be of some overloads only. */
const NO_OVERLOAD = 2769;

/**
 * "Type '{0}' is not assignable to type '{1}'" and the like. For a union or an overloaded function,
 * TypeScript explains by one member or overload, which needn't be the one that asks for the member.
 */
const NOT_ASSIGNABLE = new Set([1360, 2322, 2345, 2739, 2740, 2741]);

/**
 * The errors in `files` of a program like B, but where `members`, of interfaces of B's, are
 * optional, and no directive hides one. A read of such a member is to have the type it has in B.
 * Each error is where it would be in B's text. Only those that the marks can cause need to be there.
 */
export type ErrorsIfOptional = (
  members: readonly ts.TypeElement[],
  files: readonly ts.SourceFile[]
) => readonly ts.Diagnostic[];

/** One use: `at` is given to `target`, which requires `member` of an erased value. */
export interface StructuralUse {
  readonly fileName: string;
  /** The value, or the type argument. */
  readonly start: number;
  readonly end: number;
  readonly member: string;
  /** Whose member it is. */
  readonly type: ErasedType;
  /** The type that requires it, as TypeScript names it. */
  readonly targetText: string;
}

export interface StructuralUseParams {
  readonly B: ts.Program;
  /** The erased types with members, each with what declares it in B. */
  readonly erased: readonly {
    type: ErasedType;
    declarations: readonly ts.InterfaceDeclaration[];
  }[];
  /**
   * Is a member on the representation, whatever the type's arguments are?
   * A number: that depends on type argument `i`.
   */
  readonly onRepresentation: (
    type: ErasedType,
    name: string
  ) => readonly (HasMember | number)[] | undefined;
  /** Is it on this value, a type of `checker`'s? */
  readonly hasAtRunTime: (checker: ts.TypeChecker, t: ts.Type, name: string) => HasMember;
  /** The files to look in. */
  readonly files: readonly ts.SourceFile[];
  /** B's errors: what TypeScript rejects anyway isn't reported again. */
  readonly reported: readonly ts.Diagnostic[];
  /** Default: TypeScript 6 is asked. */
  readonly errorsIfOptional?: ErrorsIfOptional;
}

export function structuralUses(params: StructuralUseParams): StructuralUse[] {
  const { B, files } = params;
  if (files.length === 0) return [];
  const lost = params.erased.flatMap(({ type, declarations }) => {
    const names = [...type.members].flatMap(([name, member]) => {
      if (member !== "rewritten") return [];
      const parts = params.onRepresentation(type, name);
      if (parts?.includes(false)) return [{ name, always: true }];
      return parts?.some((p) => typeof p === "number") && !parts.includes(undefined)
        ? [{ name, always: false }]
        : [];
    });
    return names.length > 0 ? [{ type, names, declarations }] : [];
  });
  if (lost.length === 0) return [];

  const checker = B.getTypeChecker();
  /** The marked members. */
  const owners = new Map<ts.TypeElement, { type: ErasedType; always: boolean }>();
  for (const { type, names, declarations } of lost) {
    const always = new Map(names.map((n) => [n.name, n.always]));
    for (const m of declarations.flatMap((d) => [...d.members])) {
      const isAlways = always.get(memberName(m));
      if (isAlways !== undefined) owners.set(m, { type, always: isAlways });
    }
  }
  /** The erased type that `t` has `member` from, if a value of `t` lacks it. */
  const lostFrom = (t: ts.Type, member: string): ErasedType | undefined => {
    const declarations = checker.getPropertyOfType(t, member)?.declarations ?? [];
    const found = declarations
      .map((d) => owners.get(d as ts.TypeElement))
      .find((o) => o !== undefined);
    if (!found) return undefined;
    // One that some type arguments give the member has to be seen without it.
    const isLost = found.always || params.hasAtRunTime(checker, t, member) === false;
    return isLost ? found.type : undefined;
  };
  const confirmed = (n: ts.Node, member: string, said: Said): ErasedType | undefined =>
    confirm(checker, n, member, (t) => lostFrom(t, member), said) ?? besideOf(n, member)?.type;
  /**
   * `pipe(cents, show)`: the call infers its `A` from `cents` in B, and from the parameter of `show`
   * in C, where `cents` is the error. B's types show it at `show`, which is given a `(a: Cents) => …`.
   * `by` is the type of `show`.
   */
  const besideOf = (n: ts.Node, member: string): { type: ErasedType; by: ts.Type } | undefined => {
    const { parent } = n;
    if (!parent || !(ts.isCallExpression(parent) || ts.isNewExpression(parent))) return undefined;
    const others = parent.arguments?.filter((a) => a !== n) ?? [];
    if (!parent.arguments || others.length === parent.arguments.length) return undefined;
    const within = new Set<ErasedType>();
    forEachTypeReached(checker, [checker.getTypeAtLocation(n)], (t) => {
      const type = t.isUnion() ? undefined : lostFrom(t, member);
      if (type) within.add(type);
      return false;
    });
    if (within.size === 0) return undefined;
    for (const other of others) {
      const by = checker.getTypeAtLocation(other);
      const given = by.getCallSignatures().length > 0 && checker.getContextualType(other);
      if (!given) continue;
      const compared = compareTypes(checker, member, (t) => lostFrom(t, member), []);
      const type = compared.compare(by, given);
      if (type && within.has(type)) return { type, by };
    }
    return undefined;
  };

  const names = new Set([...owners.keys()].map(memberName));
  const uses: StructuralUse[] = [];
  const known = new Map(files.map((f) => [f, params.reported.filter((d) => d.file === f)]));
  const ask = params.errorsIfOptional ?? errorsIfOptional(B);
  for (const d of ask([...owners.keys()], files)) {
    const file = d.file && B.getSourceFile(d.file.fileName);
    const knownHere = file && known.get(file);
    if (d.start === undefined || !knownHere) continue;
    const reason = optionalButRequired(d.messageText);
    const isCall = d.code === NO_OVERLOAD;
    if (!reason && !isCall && !NOT_ASSIGNABLE.has(d.code)) continue;
    const isKnown = (start: number, end: number): boolean =>
      knownHere.some((k) => k.start === start && k.start + (k.length ?? 0) === end);
    if (isKnown(d.start, d.start + (d.length ?? 0))) continue;
    const node = nodeOver(file, d.start, d.start + (d.length ?? 0));
    if (isTypeOnly(node)) continue;
    // Of an overloaded function, the reason can be another overload's than the one that B takes.
    for (const member of new Set(reason ? [reason.member, ...names] : names)) {
      const isReason = member === reason?.member;
      const said = isCall
        ? "one of these isn't taken"
        : isReason
          ? "it lacks this"
          : "it isn't taken";
      const typeOf = (n: ts.Node) => confirmed(n, member, said);
      const at = valueOf(node, (n) => typeOf(n) !== undefined, isCall);
      const [start, end] = [at.getStart(file), at.end];
      const type = isKnown(start, end) ? undefined : typeOf(at);
      // Without a reason, it is what the overload that B takes asks for.
      const given = isReason
        ? undefined
        : (besideOf(at, member)?.by ??
          (ts.isExpression(at) ? checker.getContextualType(at) : undefined));
      const targetText = isReason ? reason?.target : given && checker.typeToString(given);
      if (!type || targetText === undefined) continue;
      uses.push({ fileName: file.fileName, start, end, member, type, targetText });
      break;
    }
  }
  return uses;
}

/** What an error of C's says of a value and the member that is asked about. */
type Said = "it lacks this" | "it isn't taken" | "one of these isn't taken";

/**
 * Do B's types say that the value (or type argument) `n` lacks `member`, where
 * what it is given to requires it? `lostFrom` tells an erased type without it.
 *
 * The erased type has to be in the type of `n`, or in the type `n` is given to
 * (a callback's parameter gets the value). The two are then compared, for a
 * place where one is erased and the other requires the member. That there is
 * none counts only if both could be followed to the end: a type parameter or a
 * very large type can hide it. Where TypeScript doesn't name the member ("it isn't
 * taken"), such a place has to be found.
 *
 * In a call that infers `T` from the value, what it is given to is the value's
 * own type. There the requirement is `T`'s constraint, in the declaration.
 */
function confirm(
  checker: ts.TypeChecker,
  n: ts.Node,
  member: string,
  lostFrom: (t: ts.Type) => ErasedType | undefined,
  said: Said
): ErasedType | undefined {
  const isCertain = said === "it isn't taken";
  const type = checker.getTypeAtLocation(n);
  const given = ts.isExpression(n) ? checker.getContextualType(n) : undefined;
  let found: ErasedType | undefined;
  forEachTypeReached(checker, given ? [type, given] : [type], (t) => {
    // A union has the members of its parts, which are looked at one by one.
    found ??= t.isUnion() ? undefined : lostFrom(t);
    return found !== undefined;
  });
  if (!found || !given) return isCertain ? undefined : found;

  const anyOf: Ways[] =
    said === "one of these isn't taken" ? ["members"] : ["members", "overloads"];
  const comparison = compareTypes(checker, member, lostFrom, anyOf);
  const lost = comparison.compare(type, given);
  if (lost) return lost;
  if (!comparison.isWhole() && !isCertain) return found;
  const declared = declaredFor(checker, n);
  return declared && comparison.compare(declared.type, declared.parameter);
}

/** The ways to take a value: the members of a union, and the overloads of a function. */
type Ways = "members" | "overloads";

/**
 * Follows the type of a value and the one it is given to side by side, for a place where one is
 * erased and the other requires `member`.
 *
 * A union that it is given to has several members that could take it, and a function that is given
 * can have several overloads. Where TypeScript has said that this value isn't taken, one of them
 * with such a place is enough (`anyOf`). Where it hasn't, each that could take it has to have one.
 */
function compareTypes(
  checker: ts.TypeChecker,
  member: string,
  lostFrom: (t: ts.Type) => ErasedType | undefined,
  anyOf: readonly Ways[]
) {
  type Found = ErasedType | undefined;
  let isWhole = true;
  let budget = REACH;
  /** What was found for a pair of types; nothing yet for one that is being compared. */
  const known = new Map<ts.Type, Map<ts.Type, Found>>();
  /** The pairs for which nothing was found, in the order they were begun. */
  const without: [ts.Type, ts.Type][] = [];
  const requires = (t: ts.Type): boolean => {
    const property = checker.getPropertyOfType(t, member);
    return property !== undefined && !(property.flags & ts.SymbolFlags.Optional);
  };
  const first = <T>(all: Iterable<T>, find: (one: T) => Found): Found => {
    for (const one of all) {
      const found = find(one);
      if (found) return found;
    }
    return undefined;
  };
  const needsEach = (kind: Ways): boolean => !anyOf.includes(kind);
  /** What is found in the `ways` to take a value. */
  const inWays = <T>(kind: Ways, ways: readonly T[], find: (way: T) => Found): Found => {
    if (!needsEach(kind)) return first(ways, find);
    let found: Found;
    for (const way of ways) {
      const inThis = find(way);
      if (!inThis) return undefined;
      found ??= inThis;
    }
    return found;
  };
  /** The type of parameter `i`; of a rest parameter, of one it stands for. */
  const parameterOf = (parameters: readonly ts.Symbol[], i: number): ts.Type | undefined => {
    const parameter = parameters[Math.min(i, parameters.length - 1)];
    if (!parameter) return undefined;
    const type = checker.getTypeOfSymbol(parameter);
    if (i < parameters.length - 1 || !isRest(parameter)) return parameters[i] && type;
    return checker.getIndexTypeOfType(type, ts.IndexKind.Number) ?? type;
  };
  const mayTake = (value: ts.Type, target: ts.Type): boolean =>
    ((value.flags | target.flags) & ts.TypeFlags.Instantiable) !== 0 ||
    checker.isTypeAssignableTo(value, target);
  /** Could `x`, an overload of a function, be the one that is called as `y`? */
  const mayServe = (x: ts.Signature, y: ts.Signature): boolean => {
    if (x.typeParameters || y.typeParameters) return true;
    const [xs, ys] = [x.getParameters(), y.getParameters()];
    if (!ys.some(isRest) && xs.slice(ys.length).some((p) => !isOmittable(p))) return false;
    const result = y.getReturnType();
    return (
      ((result.flags & ts.TypeFlags.Void) !== 0 || mayTake(x.getReturnType(), result)) &&
      ys.every((_, i) => {
        const [taken, value] = [parameterOf(xs, i), parameterOf(ys, i)];
        return !taken || !value || mayTake(value, taken);
      })
    );
  };
  const compareSignatures = (x: ts.Signature, y: ts.Signature): Found => {
    const [xs, ys] = [x.getParameters(), y.getParameters()];
    // A rest parameter stands for several.
    if (x.typeParameters || y.typeParameters || [...xs, ...ys].some(isRest)) isWhole = false;
    return (
      compare(x.getReturnType(), y.getReturnType()) ??
      first(ys.keys(), (i) => {
        const [taken, value] = [parameterOf(xs, i), parameterOf(ys, i)];
        return taken && value && compare(value, taken);
      })
    );
  };
  const compare = (a: ts.Type, b: ts.Type): Found => {
    let ofA = known.get(a);
    if (ofA?.has(b)) return ofA.get(b);
    if (!ofA) known.set(a, (ofA = new Map()));
    ofA.set(b, undefined);
    const begun = without.push([a, b]) - 1;
    const found = compareParts(a, b);
    if (found) {
      // Those begun since may have been compared as if this one had nothing.
      for (const [x, y] of without.splice(begun)) known.get(x)!.delete(y);
      ofA.set(b, found);
    }
    return found;
  };
  const compareParts = (a: ts.Type, b: ts.Type): Found => {
    if (budget-- <= 0) {
      isWhole = false;
      return undefined;
    }
    if ((a.flags | b.flags) & ts.TypeFlags.Instantiable) {
      isWhole = false;
      // A conditional type's constraint has the branches that aren't taken, too.
      if ((a.flags | b.flags) & ts.TypeFlags.Conditional) return undefined;
      const [x, y] = [a, b].map((t) =>
        t.flags & ts.TypeFlags.Instantiable ? checker.getBaseConstraintOfType(t) : t
      );
      return x && y && (x !== a || y !== b) ? compare(x, y) : undefined;
    }
    if (a.isUnion()) return first(a.types, (t) => compare(t, b));
    if (b.isUnion()) {
      const taking = needsEach("members")
        ? b.types.filter((t) => checker.isTypeAssignableTo(a, t))
        : [];
      return inWays("members", taking.length > 0 ? taking : b.types, (t) => compare(a, t));
    }
    const structured = ts.TypeFlags.Object | ts.TypeFlags.Intersection;
    if (!(a.flags & structured) || !(b.flags & structured)) return undefined;
    const [lostA, lostB] = [lostFrom(a), lostFrom(b)];
    if (lostB && (!lostA || isAllRequired(a)) && requires(a)) return lostB;
    if (lostA && (!lostB || isAllRequired(b)) && requires(b)) return lostA;
    if (isReference(a) && isReference(b) && a.target === b.target) {
      const others = checker.getTypeArguments(b);
      return first(checker.getTypeArguments(a).entries(), ([i, t]) => {
        const other = others[i];
        if (!other) return undefined;
        // `Column<Amount | null>` for a `Column<Cents | null>`, whose method takes one.
        const isTaken = !mayTake(t, other) && mayTake(other, t);
        return isTaken ? compare(other, t) : compare(t, other);
      });
    }
    const properties = new Map(checker.getPropertiesOfType(a).map((p) => [p.escapedName, p]));
    const inProperty = first(checker.getPropertiesOfType(b), (p) => {
      const other = properties.get(p.escapedName);
      return other && compare(checker.getTypeOfSymbol(other), checker.getTypeOfSymbol(p));
    });
    if (inProperty) return inProperty;
    for (const kind of [ts.IndexKind.String, ts.IndexKind.Number]) {
      const [x, y] = [checker.getIndexTypeOfType(a, kind), checker.getIndexTypeOfType(b, kind)];
      if (!y) continue;
      const found = x
        ? compare(x, y)
        : // `{ a: cents }` for a `Record<string, Amount>`.
          first(properties.values(), (p) => compare(checker.getTypeOfSymbol(p), y));
      if (found) return found;
    }
    return first([ts.SignatureKind.Call, ts.SignatureKind.Construct], (kind) => {
      const own = checker.getSignaturesOfType(a, kind);
      return first(checker.getSignaturesOfType(b, kind), (y) => {
        const serving =
          needsEach("overloads") && own.length > 1 ? own.filter((x) => mayServe(x, y)) : own;
        return inWays("overloads", serving.length > 0 ? serving : own, (x) =>
          compareSignatures(x, y)
        );
      });
    });
  };
  return {
    /** The erased type at such a place in `a`, a value's type, and `b`, that it is given to. */
    compare,
    /** Was everything followed to the end? */
    isWhole: (): boolean => isWhole,
  };
}

/**
 * The argument that `n` is, or is a part of, and its parameter's type as the
 * function declares it, with its type parameters.
 */
function declaredFor(
  checker: ts.TypeChecker,
  n: ts.Node
): { type: ts.Type; parameter: ts.Type } | undefined {
  let argument = n;
  let call: ts.CallLikeExpression | undefined;
  let index = 0;
  for (; !call; argument = call ? argument : argument.parent) {
    const { parent } = argument;
    if (!parent || ts.isFunctionLike(parent) || ts.isStatement(parent)) return undefined;
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      index = parent.arguments?.findIndex((a) => a === argument) ?? -1;
      if (index < 0) return undefined;
      call = parent;
    } else if (ts.isTemplateSpan(parent) && ts.isTaggedTemplateExpression(parent.parent.parent)) {
      // The first parameter gets the strings.
      index = parent.parent.templateSpans.indexOf(parent) + 1;
      call = parent.parent.parent;
    } else if (ts.isJsxOpeningLikeElement(parent)) {
      if (argument !== parent.attributes) return undefined;
      call = parent;
    }
  }
  const parameters = checker.getResolvedSignature(call)?.getParameters() ?? [];
  const declaration = parameters[Math.min(index, parameters.length - 1)]?.valueDeclaration;
  if (!declaration) return undefined;
  let parameter: ts.Type | undefined = checker.getTypeAtLocation(declaration);
  if (ts.isParameter(declaration) && declaration.dotDotDotToken) {
    // The type of one: `T` of `T[]`, or an element of what `T` extends.
    const isOpen = parameter.flags & ts.TypeFlags.Instantiable;
    const list = isOpen ? checker.getBaseConstraintOfType(parameter) : parameter;
    parameter = list && checker.getIndexTypeOfType(list, ts.IndexKind.Number);
  }
  return parameter && { type: checker.getTypeAtLocation(argument), parameter };
}

function isReference(t: ts.Type): t is ts.TypeReference {
  return ((t as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0;
}

/** `Required<T>`, and other mapped types with `-?`. Their members have `T`'s declarations. */
function isAllRequired(t: ts.Type): boolean {
  return (
    t.symbol?.declarations?.some(
      (d) => ts.isMappedTypeNode(d) && d.questionToken?.kind === ts.SyntaxKind.MinusToken
    ) ?? false
  );
}

function isRest(parameter: ts.Symbol): boolean {
  const declaration = parameter.valueDeclaration;
  return !declaration || (ts.isParameter(declaration) && declaration.dotDotDotToken !== undefined);
}

/** Can a call leave out this parameter? */
function isOmittable(parameter: ts.Symbol): boolean {
  const declaration = parameter.valueDeclaration;
  if (isRest(parameter) || !declaration || !ts.isParameter(declaration)) return true;
  return declaration.questionToken !== undefined || declaration.initializer !== undefined;
}

/** The name of an interface's member, or "" (for one under a symbol). */
function memberName(m: ts.TypeElement): string {
  return m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) ? m.name.text : "";
}

/** {@link ErrorsIfOptional}, of TypeScript 6: from another program with B's text. */
function errorsIfOptional(B: ts.Program): ErrorsIfOptional {
  return (members, files) => {
    // The files that declare them get SourceFiles of C's own.
    const own = new Map(members.map((m) => [m.getSourceFile(), []] as const));
    // And those with `@ts-expect-error`: whether one is used is for the caller to say.
    for (const f of files) if (directivesOf(f).commentDirectives?.length) own.set(f, []);
    const C = programWithInsertions(B, own);
    for (const f of own.keys()) {
      const file = C.getSourceFile(f.fileName);
      if (file && file !== f) directivesOf(file).commentDirectives = undefined;
    }
    markOptional(C, members, own);
    return files.flatMap((file) => {
      const inC = C.getSourceFile(file.fileName);
      return inC ? C.getSemanticDiagnostics(inC).filter((d) => d.file === inC) : [];
    });
  };
}

/**
 * Mark members optional in C, by symbol. Their types are resolved
 * first: TypeScript adds `undefined` to an optional method's when it first
 * asks for it, and a read of the member has to give what it gives in B.
 */
function markOptional(
  C: ts.Program,
  members: readonly ts.TypeElement[],
  own: ReadonlyMap<ts.SourceFile, unknown>
): void {
  const checker = C.getTypeChecker();
  const ownNames = new Set([...own.keys()].map((f) => f.fileName));
  const symbols: ts.Symbol[] = [];
  for (const member of members) {
    const file = C.getSourceFile(member.getSourceFile().fileName);
    const there = file && nodeOver(file, member.getStart(), member.end, ts.isTypeElement);
    if (!there || !ts.isTypeElement(there) || !there.name) continue;
    const symbol = checker.getSymbolAtLocation(there.name);
    // Never a symbol that B has too.
    if (symbol?.declarations?.every((d) => ownNames.has(d.getSourceFile().fileName))) {
      symbols.push(symbol);
    }
  }
  for (const s of symbols) checker.getTypeOfSymbol(s);
  for (const s of symbols) s.flags |= ts.SymbolFlags.Optional;
}

/** The member, and the type that requires it, of the first such reason in a message. */
function optionalButRequired(
  message: string | ts.DiagnosticMessageChain
): { member: string; target: string } | undefined {
  if (typeof message === "string") return undefined;
  if (message.code === OPTIONAL_BUT_REQUIRED) {
    // Its text is all TypeScript keeps. This copy is never given a locale.
    const named = /^Property '(.*)' is optional in type '.*' but required in type '(.*)'\.$/s;
    const [, member, target] = named.exec(message.messageText) ?? [];
    return member === undefined ? undefined : { member, target };
  }
  for (const next of message.next ?? []) {
    const found = optionalButRequired(next);
    if (found) return found;
  }
  return undefined;
}

/** The outermost node with exactly this text, or the innermost one around it. */
function nodeOver(
  file: ts.SourceFile,
  start: number,
  end: number,
  is: (n: ts.Node) => boolean = () => true
): ts.Node {
  let node: ts.Node = file;
  for (;;) {
    if (node.getStart(file) === start && node.end === end && is(node)) return node;
    const inner: ts.Node | undefined = ts.forEachChild(node, (c) =>
      c.getStart(file) <= start && end <= c.end ? c : undefined
    );
    if (!inner) return node;
    node = inner;
  }
}

/**
 * TypeScript puts some of these errors at what is given the value. The value,
 * or the first argument with one (`has`) for an error on a whole call. Where no overload fits
 * (`isCall`), TypeScript 7.1 puts it at the first argument that the last overload doesn't take.
 */
function valueOf(node: ts.Node, has: (n: ts.Expression) => boolean, isCall = false): ts.Node {
  const { parent } = node;
  const isArgument =
    isCall &&
    parent &&
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    parent.expression !== node;
  let value = (isArgument && parent.arguments?.find(has)) || givenValue(node, has);
  for (;;) {
    if (ts.isParenthesizedExpression(value)) value = value.expression;
    else if (
      ts.isBinaryExpression(value) &&
      value.operatorToken.kind === ts.SyntaxKind.CommaToken
    ) {
      value = value.right;
    } else {
      const inner: ts.Expression | undefined = ts.isArrayLiteralExpression(value)
        ? value.elements.find(has)
        : ts.isObjectLiteralExpression(value)
          ? value.properties
              .flatMap((p) => (ts.isPropertyAssignment(p) ? [p.initializer] : []))
              .find(has)
          : undefined;
      if (!inner) return value;
      value = inner;
    }
  }
}

function givenValue(node: ts.Node, has: (n: ts.Expression) => boolean): ts.Node {
  const { parent } = node;
  if (ts.isReturnStatement(node)) return node.expression ?? node;
  if (ts.isSatisfiesExpression(node)) return node.expression;
  if (ts.isParameter(node)) return node.initializer ?? node;
  if (!parent) return node;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent)) &&
    parent.name === node
  ) {
    return parent.initializer ?? node;
  }
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node) {
    return parent.arguments?.find(has) ?? node;
  }
  if (ts.isJsxAttribute(parent) && parent.name === node) {
    const value = parent.initializer;
    return (value && ts.isJsxExpression(value) ? value.expression : value) ?? node;
  }
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  ) {
    return parent.right;
  }
  return node;
}

/**
 * Is `node` in a type, which no value need ever go through (`type P = Repo<Cents>`)?
 * The type arguments of a call, of `new` and of an `extends` clause are given
 * to code that runs.
 */
function isTypeOnly(node: ts.Node): boolean {
  let isGiven = false;
  for (let n = node; !ts.isSourceFile(n); n = n.parent) {
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return true;
    if (
      ts.canHaveModifiers(n) &&
      ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
    ) {
      return true;
    }
    if (isGiven || !ts.isTypeNode(n) || ts.isExpressionWithTypeArguments(n)) continue;
    const { parent } = n;
    isGiven =
      ts.isCallExpression(parent) ||
      ts.isNewExpression(parent) ||
      ts.isTaggedTemplateExpression(parent) ||
      ts.isJsxOpeningLikeElement(parent) ||
      (ts.isExpressionWithTypeArguments(parent) &&
        !(
          ts.isHeritageClause(parent.parent) &&
          parent.parent.token === ts.SyntaxKind.ImplementsKeyword
        ));
    if (!isGiven) return true;
  }
  return false;
}

/** What a SourceFile keeps of its `@ts-ignore` and `@ts-expect-error` (internal to TypeScript). */
function directivesOf(file: ts.SourceFile): { commentDirectives?: readonly unknown[] } {
  return file as unknown as { commentDirectives?: readonly unknown[] };
}

/** How many types to look at from one value for the erased one in it. */
const REACH = 500;

/**
 * `types` and the types they are made of, nearest first: its arguments, its
 * properties' types, what its signatures take and give. Until `visit` returns true.
 */
function forEachTypeReached(
  checker: ts.TypeChecker,
  types: readonly ts.Type[],
  visit: (t: ts.Type) => boolean
): void {
  const seen = new Set(types);
  const queue = [...types];
  const add = (next: ts.Type): void => {
    if (seen.has(next) || seen.size > REACH) return;
    seen.add(next);
    queue.push(next);
  };
  for (let type = queue.shift(); type; type = queue.shift()) {
    let isFound = false;
    forEachTypeWithin(checker, type, (part) => {
      isFound ||= visit(part);
      return isFound;
    });
    if (isFound) return;
    if (type.isUnionOrIntersection()) type.types.forEach(add);
    if (!(type.flags & ts.TypeFlags.Object)) continue;
    type.aliasTypeArguments?.forEach(add);
    if ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) {
      checker.getTypeArguments(type as ts.TypeReference).forEach(add);
      // A library's own `Array` or `Map`: its arguments say what it holds.
      if (type.symbol?.declarations?.every((d) => d.getSourceFile().hasNoDefaultLib)) continue;
    }
    for (const s of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      add(s.getReturnType());
      for (const p of s.getParameters()) add(checker.getTypeOfSymbol(p));
    }
    for (const p of checker.getPropertiesOfType(type)) add(checker.getTypeOfSymbol(p));
  }
}
