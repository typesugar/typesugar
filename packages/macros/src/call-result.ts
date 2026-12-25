/**
 * What a call that typesugar writes returns (`firstOf(users)` for
 * `users.firstOf()`), as far as the declaration of the function says it: the
 * public checker API can't infer the type arguments of a call that isn't in the
 * program.
 *
 * So the type parameters stay in the type (`B[]`), with what they stand for
 * beside it (`TypeParameters`). Only the plain forms are read: a type with none in it,
 * `T`, a union or intersection of these, and as an array's elements or an object's member
 * (`T[]`, `{ v: T }`), when that is read. Of any other form (`Omit<T, K>`, `T[K]`,
 * `First<T>`), nothing is worked out. Its value may be any part of what the type parameters
 * stand for, or of a type that the declaration names (`Value.isPart`).
 *
 * An extension must not replace a method of the value itself without a word, so
 * all of that counts when a method is called on such a value.
 */

import * as ts from "typescript";
import {
  eraseGenericReturnType,
  hasUnknownKeys,
  inferredFrom,
  isErrorType,
  isPrimitive,
} from "@typesugar/core";
import type { MethodCall, SugaredType } from "./sugared-types.js";

/** What a value could be. */
export interface Value {
  /** `any`: nothing is known of it. */
  type: ts.Type;
  /** Those that are left in `type`. */
  parameters?: TypeParameters;
  /**
   * It may be any part of this instead: a field, an element, what a function takes or returns. Set
   * as well for what only another overload than the likeliest returns.
   */
  isPart?: boolean;
}

/** The type parameters of the function that a call calls. */
export interface TypeParameters {
  /** What each stands for. */
  values: ReadonlyMap<ts.Type, readonly Value[]>;
  /** The types that the declaration of what the function returns names. */
  named: readonly ts.Type[];
}

/** The type of a value, and what is not said by it. */
export interface KnownType {
  /** What the value is at least. */
  type: ts.Type;
  parameters?: TypeParameters;
  /** Set when it may be more than `type` says: it is one of these. */
  couldBe?: readonly Value[];
  /**
   * It has this type from TypeScript, or from imported extensions and typeclass
   * methods alone (`users.sortBy(f).chunk(2)`), not from a part of what
   * they returned. Programs rely on that type.
   */
  isDirect?: boolean;
}

/**
 * What `call` returns, when it calls the first of `signatures` with `receiver` before its own
 * arguments. It may be one of the others that it calls: overloads that take as many arguments.
 */
export function resultOfCall(
  checker: ts.TypeChecker,
  call: MethodCall,
  signatures: readonly ts.Signature[],
  receiver: KnownType,
  typeOf: (arg: ts.Expression) => SugaredType
): SugaredType {
  const returned = checker.getReturnTypeOfSignature(signatures[0]);
  const all = signatures.map((sig, i): Value => {
    const parameters = typeArguments(checker, call, sig, receiver, typeOf);
    return { type: checker.getReturnTypeOfSignature(sig), parameters, isPart: i > 0 };
  });
  const isSaid = all.every(({ type }) => type === returned) && !isUninferred(checker, returned);
  const known: SugaredType | undefined = isSaid
    ? all[0]
    : typeOfValues(
        checker,
        returned,
        all.flatMap((v) => valuesOf(checker, call, v)),
        all[0].parameters
      );
  const isAny = isDeclaredAny(returned);
  return known && !isAny ? known : { unknown: call, isAny };
}

/** The type of a value that is declared as `declared`, a type with type parameters, and is one of `couldBe`. */
export function typeOfValues(
  checker: ts.TypeChecker,
  declared: ts.Type,
  couldBe: readonly Value[],
  parameters = couldBe[0]?.parameters
): KnownType | undefined {
  const type = eraseGenericReturnType(checker, declared);
  if (
    type &&
    !(type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Any | ts.TypeFlags.Never))
  ) {
    return { type, parameters, couldBe };
  }
  // A `T`: its constraint says too little to call an extension by.
  const [one, ...others] = couldBe;
  if (!one || others.length > 0 || one.isPart || one.type.flags & ts.TypeFlags.Any)
    return undefined;
  return { type: one.type, parameters: one.parameters, isDirect: false };
}

export function isArray(checker: ts.TypeChecker, type: ts.Type): boolean {
  return checker.isArrayType(type) || checker.isTupleType(type);
}

export function isDeclaredAny(type: ts.Type): boolean {
  return (type.flags & ts.TypeFlags.Any) !== 0 && !isErrorType(type);
}

/**
 * Is a value of `type` one of a type parameter's, or a part of one? The value
 * can then have any method. `T[]` is an array, whatever `T` is.
 */
export function isUninferred(checker: ts.TypeChecker, type: ts.Type): boolean {
  return type.isUnionOrIntersection()
    ? type.types.some((part) => isUninferred(checker, part))
    : (type.flags & ts.TypeFlags.InstantiableNonPrimitive) !== 0 || hasUnknownKeys(checker, type);
}

/** Is nothing left open of `value`, and of its elements if it is an array? */
export function isRead(checker: ts.TypeChecker, value: Value, depth = 0): boolean {
  const { type, parameters, isPart } = value;
  if (isPart || type.flags & ts.TypeFlags.Any || depth > 8) return false;
  const areRead = (types: readonly ts.Type[]): boolean =>
    types.every((part) => isRead(checker, { type: part, parameters }, depth + 1));
  if (type.isUnionOrIntersection()) return areRead(type.types);
  if (isArray(checker, type)) return areRead(checker.getTypeArguments(type as ts.TypeReference));
  const known = parameters?.values.get(type);
  if (known) return known.every((v) => isRead(checker, v, depth + 1));
  // `keyof T` is a primitive, whatever `T` is.
  return !(type.flags & ts.TypeFlags.Instantiable) && !isUninferred(checker, type);
}

/** What a value of the type `from` could be, by its outermost form alone. */
export function valuesOf(checker: ts.TypeChecker, call: ts.Node, from: Value): readonly Value[] {
  const { type, parameters, isPart } = from;
  if (!isUninferred(checker, type)) return [from];
  if (type.isUnionOrIntersection()) {
    const values = type.types.flatMap((part) => valuesOf(checker, call, { ...from, type: part }));
    if (type.isUnion()) return values;
    // `T & Tag` has none of the `undefined` of `T`.
    return values.map((v) => ({ ...v, type: checker.getNonNullableType(v.type) }));
  }
  if (!(type.flags & ts.TypeFlags.TypeParameter)) return [{ ...from, isPart: true }];
  const known = parameters?.values.get(type);
  if (known) return isPart ? known.map((value) => ({ ...value, isPart })) : known;
  // That of the function around the call goes by its declaration, as everywhere in it.
  return [isDeclaredAround(type, call) ? from : { type: checker.getAnyType() }];
}

function typeArguments(
  checker: ts.TypeChecker,
  call: MethodCall,
  sig: ts.Signature,
  receiver: KnownType,
  typeOf: (arg: ts.Expression) => SugaredType
): TypeParameters {
  const values = new Map<ts.Type, Value[]>();
  const add = (parameter: ts.Type, ...found: readonly Value[]): void => {
    const known = values.get(parameter);
    if (!known) values.set(parameter, [...found]);
    else known.push(...found.filter((v) => !known.some((other) => isSame(v, other))));
  };
  const declared = sig.getTypeParameters() ?? [];
  const written = sig.declaration && ts.isFunctionLike(sig.declaration) && sig.declaration.type;
  const named = written ? typesNamedIn(checker, written) : [checker.getAnyType()];
  const all: TypeParameters = { values, named };
  const unknown: Value = { type: checker.getAnyType() };
  /** `T` in `f: (a: T) => U`: what the function takes says something of `T` only if nothing else does. */
  const taken: Array<[parameter: ts.Type, value: Value]> = [];

  /** Add what a parameter of the type `param` shows when it is given `value`. */
  const inferFrom = (param: ts.Type, value: KnownType, isAll = true): void => {
    const all: readonly Value[] = value.couldBe ?? [value];
    for (const given of all) {
      const found = given.isPart ? [] : inferredFrom(checker, param, given.type);
      for (const [parameter, type] of found) {
        if (!isAll) add(parameter, unknown);
        else add(parameter, ...valuesOf(checker, call, { ...given, type }));
      }
      // `self: Partial<T>` is not read: `T` may have any part of what it is given.
      const others = declared.filter((parameter) => !found.some(([p]) => p === parameter));
      for (const parameter of others) {
        const use = useOf(checker, param, parameter);
        if (use === "taken") taken.push([parameter, { ...given, isPart: true }]);
        else if (use) add(parameter, { ...given, isPart: true });
      }
    }
  };

  if (call.typeArguments?.length) {
    call.typeArguments.forEach((node, i) => {
      const type = checker.getTypeFromTypeNode(node);
      if (declared[i]) add(declared[i], ...valuesOf(checker, call, { type }));
    });
  } else {
    const [self, ...others] = sig.getParameters().map((param) => ({
      type: checker.getTypeOfSymbolAtLocation(param, call),
      isRest: isRestParameter(param),
    }));
    if (self) inferFrom(self.type, receiver);
    const last = others.at(-1);
    for (const [i, arg] of call.arguments.entries()) {
      const param = others[i] ?? last;
      if (!param || (i >= others.length && !param.isRest)) break;
      if (ts.isSpreadElement(arg)) {
        declared.forEach((parameter) => add(parameter, unknown));
        break;
      }
      // `...others: B[]` takes a `B` each time; `...others: B` has all of them in `B`.
      const isElement = param.isRest && isArray(checker, param.type);
      const paramType = isElement
        ? checker.getIndexTypeOfType(param.type, ts.IndexKind.Number)!
        : param.type;
      const type = checker.getTypeAtLocation(arg);
      // `u.merge(u.pick(["a"]))`: sugar in an argument has no type either.
      const value: SugaredType = isErrorType(type) ? typeOf(arg) : { type };
      if (value.type) inferFrom(paramType, value, isElement || !param.isRest);
      else declared.forEach((p) => useOf(checker, paramType, p) && add(p, unknown));
    }
  }
  for (const [parameter, value] of taken.filter(([p]) => !values.has(p))) add(parameter, value);
  // `U = T`, which nothing shows.
  for (const parameter of declared) {
    if (values.has(parameter)) continue;
    const type = checker.getDefaultFromTypeParameter(parameter);
    add(parameter, ...(type ? valuesOf(checker, call, { type, parameters: all }) : [unknown]));
  }
  return all;
}

function isSame(a: Value, b: Value): boolean {
  return a.type === b.type && a.parameters === b.parameters && !a.isPart === !b.isPart;
}

function isRestParameter({ valueDeclaration: decl }: ts.Symbol): boolean {
  return decl !== undefined && ts.isParameter(decl) && decl.dotDotDotToken !== undefined;
}

/** Is the type parameter `type` one of a function or class that `node` is in? */
function isDeclaredAround(type: ts.Type, node: ts.Node): boolean {
  const declarations = type.symbol?.declarations ?? [];
  // `this` has the class itself for a declaration.
  const owners = declarations.map((d) => (ts.isTypeParameterDeclaration(d) ? d.parent : d));
  return ts.findAncestor(node, (n) => (owners as ts.Node[]).includes(n)) !== undefined;
}

/** How many types a value may consist of for {@link isAnyPart} to look at them all. */
const MAX_PARTS = 1000;

/** Is `has` true of `value`, or of any part of it when it may be one? */
export function isAnyPart(
  checker: ts.TypeChecker,
  value: Value,
  has: (value: Value) => boolean
): boolean {
  if (!value.isPart) return has(value);
  const all: Value[] = [];
  const seen = new Map<ts.Type, Set<TypeParameters | undefined>>();
  const add = (parameters: TypeParameters | undefined, ...types: readonly ts.Type[]): void => {
    for (const type of types) {
      const others = seen.get(type);
      if (others?.has(parameters)) continue;
      if (others) others.add(parameters);
      else seen.set(type, new Set([parameters]));
      all.push({ type, parameters });
    }
  };
  add(value.parameters, value.type);
  for (const part of all) {
    const { type, parameters } = part;
    if (all.length > MAX_PARTS) return true;
    const known = parameters?.values.get(type);
    if (known) known.forEach((other) => add(other.parameters, other.type));
    else if (type.isUnionOrIntersection()) add(parameters, ...type.types);
    else if (isUninferred(checker, type)) {
      if (parameters) add(parameters, ...parameters.values.keys(), ...parameters.named);
      else {
        // Of a function around the call, or of a method of the value: its declaration says what it is.
        const constraint = checker.getBaseConstraintOfType(type);
        if (constraint && !isUninferred(checker, constraint)) add(undefined, constraint);
        else if (!(type.flags & ts.TypeFlags.TypeParameter)) return true;
      }
    } else if (has(part)) return true;
    else if (isPrimitive(type)) continue;
    else if (isArray(checker, type)) {
      add(parameters, ...checker.getTypeArguments(type as ts.TypeReference));
    } else {
      const signatures = [...type.getCallSignatures(), ...type.getConstructSignatures()];
      // What a function takes, and no part of it: what the functions of JavaScript itself take
      // leads to `any`.
      const taken = signatures
        .flatMap((sig) => sig.getParameters())
        .map((param) => checker.getTypeOfSymbol(param))
        .flatMap((t) => (t.isUnionOrIntersection() ? t.types : [t]))
        .filter((t) => !(t.flags & ts.TypeFlags.Any));
      if (taken.some((t) => has({ type: t, parameters }))) return true;
      const results = signatures.map((sig) => sig.getReturnType());
      const members = checker
        .getPropertiesOfType(checker.getApparentType(type))
        .map((member) => checker.getTypeOfSymbol(member));
      const other = checker.getIndexTypeOfType(type, ts.IndexKind.String);
      add(parameters, ...members, ...(other ? [other] : []), ...results);
    }
  }
  return false;
}

/** Is the type parameter `parameter` in `type`? "taken": only in what a function takes. */
function useOf(
  checker: ts.TypeChecker,
  type: ts.Type,
  parameter: ts.Type,
  depth = 0
): "given" | "taken" | undefined {
  if (type === parameter || depth > 5) return "given";
  if (isPrimitive(type) || type.flags & ts.TypeFlags.TypeParameter) return undefined;
  const useIn = (types: readonly ts.Type[]): "given" | "taken" | undefined => {
    const uses = types.map((t) => useOf(checker, t, parameter, depth + 1));
    return uses.includes("given") ? "given" : uses.find((use) => use);
  };
  if (type.isUnionOrIntersection()) return useIn(type.types);
  if (isUninferred(checker, type)) return "given";
  if ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference) {
    return useIn(checker.getTypeArguments(type as ts.TypeReference));
  }
  const signatures = [...type.getCallSignatures(), ...type.getConstructSignatures()];
  const typesOf = (symbols: readonly ts.Symbol[]) =>
    symbols.map((symbol) => checker.getTypeOfSymbol(symbol));
  const members = typesOf(checker.getPropertiesOfType(type));
  const use = useIn([...signatures.map((sig) => sig.getReturnType()), ...members]);
  return use ?? (useIn(signatures.flatMap((s) => typesOf(s.getParameters()))) && "taken");
}

/** The types that `written` names, also through the type aliases that it uses. */
function typesNamedIn(checker: ts.TypeChecker, written: ts.TypeNode): readonly ts.Type[] {
  let found = namedTypes.get(checker);
  if (!found) namedTypes.set(checker, (found = new Map()));
  const known = found.get(written);
  if (known) return known;
  const types = new Set<ts.Type>();
  const seen = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (seen.has(node)) return;
    seen.add(node);
    const aliases = ts.isTypeReferenceNode(node) ? aliasesOf(checker, node.typeName) : [];
    aliases.forEach((alias) => visit(alias.type));
    if (aliases.length === 0 && ts.isTypeNode(node)) {
      const named = checker.getTypeFromTypeNode(node);
      if (named.flags & (ts.TypeFlags.Object | ts.TypeFlags.Any)) types.add(named);
    }
    ts.forEachChild(node, visit);
  };
  visit(written);
  found.set(written, [...types]);
  return [...types];
}

/** By the type as written. The types are a checker's own. */
const namedTypes = new WeakMap<ts.TypeChecker, Map<ts.Node, readonly ts.Type[]>>();

function aliasesOf(checker: ts.TypeChecker, name: ts.EntityName): ts.TypeAliasDeclaration[] {
  const symbol = checker.getSymbolAtLocation(name);
  const isImport = symbol && symbol.flags & ts.SymbolFlags.Alias;
  const target = isImport ? checker.getAliasedSymbol(symbol) : symbol;
  return (target?.declarations ?? []).filter(ts.isTypeAliasDeclaration);
}
