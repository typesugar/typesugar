/**
 * What a call that typesugar writes returns (`firstOf(users)` for
 * `users.firstOf()`), as far as the declaration of the function says it: the
 * public checker API can't infer the type arguments of a call that isn't in the
 * program.
 *
 * So the type parameters stay in the type (`B[]`), with what they stand for
 * beside it (`KnownType.parameters`). Where the value itself is made of one
 * (`A & { id: number }`, `Omit<T, K>`, `T[K]`, `First<T>`), the type is what the
 * value is at least. What else it could be is `couldBe`: a value has the methods
 * of its own type, whatever its declaration says, and an extension must not
 * replace one of those without a word.
 *
 * The rule that keeps this right: nothing with a type parameter in it that isn't
 * known goes into `couldBe`, as such a type shows no methods. The value is
 * `isOpen` then, and so it is wherever a type isn't one of the forms that are read here.
 */

import * as ts from "typescript";
import {
  eraseGenericReturnType,
  hasUnknownKeys,
  inferredFrom,
  isErrorType,
  isPrimitive,
  mappedTypeSource,
} from "@typesugar/core";
import type { MethodCall, SugaredType } from "./sugared-types.js";

/** A type, with what the type parameters that are left in it stand for. */
interface BoundType {
  type: ts.Type;
  parameters?: TypeParameters;
}

/** One of the types that a value could have. */
export interface Candidate extends BoundType {
  /**
   * The value is only an object with some of the fields of `type` (`Omit<T, K>`),
   * which has none of the methods of its class.
   */
  isCopy?: boolean;
  /**
   * The value could be this ("itself"), or any part of it, but nothing says so: `T extends { value:
   * infer V } ? V : never`. Where programs rely on the type (`KnownType.isDirect`), it doesn't count.
   */
  isGuess?: "itself" | "any part";
}

/** What is known of the type parameters of the function that a call calls. */
export type TypeParameters = ReadonlyMap<ts.Type, Values>;

/** What a value could be; `isOpen`: or something that is not among them. */
interface Values {
  couldBe: readonly Candidate[];
  isOpen: boolean;
}

/** The type of a value, and what is not said by it. */
export interface KnownType extends BoundType {
  /** Set when `type` is only what the value is at least. The value may be one of these. */
  couldBe?: readonly Candidate[];
  /** The value could also be something that is not in `couldBe`. */
  isOpen?: boolean;
  /** It is an array, and its elements may be more than `type` and `couldBe` say. */
  hasOpenElements?: boolean;
  /**
   * It has this type from TypeScript, or from imported extensions and typeclass
   * methods alone (`users.sortBy(f).chunk(2)`), not from a part of what
   * they returned. Programs rely on that type, so an extension is called on such a value
   * even where `isOpen` is set.
   */
  isDirect?: boolean;
}

/**
 * What `call` returns, when it calls `sig` with `receiver` before its own arguments. It may be
 * one of the `others` that it calls: overloads that take the receiver and as many arguments.
 */
export function resultOfCall(
  checker: ts.TypeChecker,
  call: MethodCall,
  [sig, ...others]: readonly ts.Signature[],
  receiver: KnownType,
  typeOf: (arg: ts.Expression) => SugaredType
): SugaredType {
  const returned = checker.getReturnTypeOfSignature(sig);
  const type = eraseGenericReturnType(checker, returned);
  if (!type || type.flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Any | ts.TypeFlags.Never)) {
    return { unknown: call, isAny: isDeclaredAny(returned) };
  }
  const more = others
    .map((other) => checker.getReturnTypeOfSignature(other))
    .filter((other) => other !== returned)
    .map((other) => eraseGenericReturnType(checker, other));
  const parameters = typeArguments(checker, call, sig, receiver, typeOf);
  const made = isUninferred(checker, returned)
    ? valuesOf(checker, call, { type: returned, parameters })
    : undefined;
  if (!made && more.length === 0) return { type, parameters };
  const { couldBe = [], isOpen = false } = made ?? {};
  if (!isArray(checker, type) || !more.every((other) => other && isArray(checker, other))) {
    return { type, parameters, couldBe, isOpen: isOpen || more.length > 0 };
  }
  // An array has the methods of an array, whatever its elements are.
  const arrays = couldBe.filter((other) => isArray(checker, other.type));
  const hasOpenElements = isOpen || arrays.length === 0 || more.length > 0;
  return { type, parameters, couldBe: arrays, hasOpenElements };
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

function typeArguments(
  checker: ts.TypeChecker,
  call: MethodCall,
  sig: ts.Signature,
  receiver: KnownType,
  typeOf: (arg: ts.Expression) => SugaredType
): TypeParameters {
  const declared = sig.getTypeParameters() ?? [];
  const { typeArguments: written } = call;
  const found = new Map<ts.Type, { couldBe: Candidate[]; isOpen: boolean }>();
  const add = (parameter: ts.Type, { couldBe, isOpen }: Values): void => {
    const known = found.get(parameter);
    if (!known) found.set(parameter, { couldBe: [...couldBe], isOpen });
    else {
      known.couldBe.push(...couldBe);
      known.isOpen ||= isOpen;
    }
  };
  const allOf = (): TypeParameters =>
    new Map(declared.map((p) => [p, found.get(p) ?? { couldBe: [], isOpen: true }]));
  if (written && written.length > 0) {
    written.forEach((node, i) => {
      if (!declared[i]) return;
      add(declared[i], valuesOf(checker, call, { type: checker.getTypeFromTypeNode(node) }));
    });
    return allOf();
  }

  /** Add what a parameter of the type `declared` shows when it is given `value`. */
  const inferFrom = (declared: ts.Type, value: KnownType, isAll = true): void => {
    const { type, parameters, couldBe } = value;
    for (const [parameter, part] of inferredFrom(checker, declared, type)) {
      // What `(x) => x.item` returns is `any` only because `x` has no type here.
      const isAny = (part.flags & ts.TypeFlags.Any) !== 0;
      const shown = isAny
        ? { couldBe: [], isOpen: true }
        : valuesOf(checker, call, { type: part, parameters });
      let isOpen = shown.isOpen || !isAll || value.isOpen === true;
      const all = [shown.couldBe];
      if (part === type) {
        all.push(couldBe ?? []);
        isOpen ||= value.hasOpenElements === true;
      } else if (couldBe && value.hasOpenElements === false) {
        // The arrays that it could be say more of the elements.
        const elements = couldBe.flatMap((other) =>
          inferredFrom(checker, declared, other.type)
            .filter(([p]) => p === parameter)
            .map(([, t]) => ({ ...other, type: t, isCopy: false }))
        );
        for (const element of elements) {
          const values = valuesOf(checker, call, element);
          all.push(values.couldBe);
          isOpen ||= values.isOpen;
        }
        isOpen ||= elements.length === 0;
      } else if (couldBe && !isPrimitive(part)) {
        // A part of what the value is at least is no more than that.
        isOpen = true;
      }
      add(parameter, { couldBe: all.flat(), isOpen });
    }
  };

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
      declared.forEach((parameter) => add(parameter, { couldBe: [], isOpen: true }));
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
  }
  return allOf();
}

function isRestParameter({ valueDeclaration: decl }: ts.Symbol): boolean {
  return decl !== undefined && ts.isParameter(decl) && decl.dotDotDotToken !== undefined;
}

/**
 * What a value of the type `from` could be, by its outermost form alone: a
 * `T` that is inside an object, an array or a record is no part of what methods it has.
 */
function valuesOf(checker: ts.TypeChecker, call: MethodCall, from: Candidate): Values {
  const couldBe: Candidate[] = [];
  let isOpen = false;
  const open = (): void => void (isOpen = true);
  const add = (value: Candidate): void => {
    const { type, parameters, isGuess } = value;
    const i = couldBe.findIndex(
      (other) => other.type === type && other.parameters === parameters && other.isGuess === isGuess
    );
    if (i < 0) couldBe.push(value);
    // One that has all of the methods counts, whatever a copy lacks.
    else if (!value.isCopy) couldBe[i] = value;
  };
  const addAll = (values: Values, { isCopy, isGuess }: Candidate): void => {
    for (const value of values.couldBe) {
      add({ ...value, isCopy: isCopy || value.isCopy, isGuess: isGuess || value.isGuess });
    }
    if (values.isOpen) open();
  };

  /** `isObject`: it is one that a mapped type makes, with the members of a value of this type. */
  const visit = (value: Candidate, isObject = false): void => {
    const { type, parameters } = value;
    if (!isUninferred(checker, type)) return add(value);
    if (type.isUnionOrIntersection()) {
      return type.types.forEach((part) => visit({ ...value, type: part }, isObject));
    }
    if (type.flags & ts.TypeFlags.TypeParameter) {
      const known = parameters?.get(type);
      if (known) addAll(known, value);
      // That of the function around the call goes by its declaration, as everywhere in it.
      else if (isDeclaredAround(type, call)) add(value);
      else open();
      return;
    }
    if (isMapped(type)) return visitMapped(value);
    if (type.flags & ts.TypeFlags.IndexedAccess) return visitAccess(value);
    // `BoundedPartial<Record<K, T[]>>`: a mapped type, whichever way the condition goes.
    const bounds = partsOf(checker.getBaseConstraintOfType(type));
    if (bounds.length > 0 && bounds.every((b) => isMapped(b) && isUninferred(checker, b))) {
      return bounds.forEach((bound) => visit({ ...value, type: bound }, isObject));
    }
    visitUnknown(value, isObject);
  };

  /** An object that a mapped type makes has the members of its source, or some of them. */
  const visitMapped = (value: Candidate): void => {
    const source = mappedTypeSource(value.type);
    const members = source === undefined ? undefined : membersOf(value.type);
    // A record has the members that its keys name: a method of any name, if it holds functions.
    if (!members) return mayHoldFunctions(value) ? open() : undefined;
    if (hasOtherMembers(checker, value.type)) open();
    const isCopy = value.isCopy || members === "some members";
    if (source) visit({ ...value, type: source, isCopy }, true);
    else visitUnknown({ ...value, isCopy }, true);
  };

  const mayHoldFunctions = ({ type, parameters }: Candidate): boolean => {
    const held = memberTypes(checker, type);
    const values = held.map((t) => valuesOf(checker, call, { type: t, parameters }));
    return (
      held.length === 0 ||
      values.some(({ couldBe, isOpen }) => isOpen || couldBe.some(({ type: t }) => mayBeCalled(t)))
    );
  };

  /** `T[K]`: that property of what `T` stands for, or any of them if `K` isn't known. */
  const visitAccess = (value: Candidate): void => {
    const { objectType, indexType } = value.type as ts.IndexedAccessType;
    const { parameters } = value;
    const objects = valuesOf(checker, call, { type: objectType, parameters });
    if (objects.isOpen) open();
    const key = parameters?.get(indexType);
    const keys = key?.isOpen ? [] : (key?.couldBe.map(({ type }) => type) ?? [indexType]);
    const isNumber = keys.length > 0 && keys.every((k) => k.flags & ts.TypeFlags.NumberLike);
    const names = namesIn(keys);
    for (const object of objects.couldBe) {
      // A part of a part of something is a part of it.
      if (object.isGuess) add(object);
      else
        for (const { type, ...rest } of eachOf(object)) {
          const found = names
            ? names.map((name) => memberType(checker, type, name))
            : isNumber
              ? [elementOf(checker, type)]
              : [...memberTypes(checker, type), elementOf(checker, type)].filter((t) => t);
          if (found.length === 0) open();
          for (const t of found) {
            if (t) visit({ ...rest, type: t, isCopy: value.isCopy });
            else open();
          }
        }
    }
  };

  /**
   * `First<T>`, `Prop<T, K>`: most likely what it is made with, or an element of it, or the
   * property that a key names. Not such a property in an object that is made with that key
   * (`Simplify<Omit<T, K> & Record<K, V>>`, `isObject`). The checker can't be asked what such a
   * type comes to, so any other part of what it is made with, and the types that it names, are guesses.
   */
  const visitUnknown = (value: Candidate, isObject: boolean): void => {
    if (!value.parameters) return open();
    const all = [...value.parameters.values()];
    if (all.some((known) => known.isOpen)) open();
    for (const type of typesNamedIn(checker, value.type)) add({ type, isGuess: "itself" });
    const parts = all.flatMap((known) => known.couldBe).flatMap(eachOf);
    const names = parts.flatMap(({ type }) => namesIn([type]) ?? []);
    for (const part of parts) {
      add({ ...part, isGuess: "any part" });
      if (part.isGuess) continue;
      const isCopy = value.isCopy || part.isCopy;
      visit({ ...part, type: elementOf(checker, part.type) ?? part.type, isCopy });
      if (isObject) continue;
      for (const name of names) {
        const type = memberType(checker, part.type, name);
        if (type) visit({ ...part, type, isCopy: false });
      }
    }
  };

  visit(from);
  return { couldBe, isOpen };
}

function mayBeCalled(type: ts.Type): boolean {
  return partsOf(type).some(
    (part) =>
      part.getCallSignatures().length > 0 ||
      (part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
  );
}

function eachOf(value: Candidate): Candidate[] {
  return value.type.isUnion() ? value.type.types.map((type) => ({ ...value, type })) : [value];
}

/** Is the type parameter `type` one of a function or class that `node` is in? */
function isDeclaredAround(type: ts.Type, node: ts.Node): boolean {
  const declarations = type.symbol?.declarations ?? [];
  // `this` has the class itself for a declaration.
  const owners = declarations.map((d) => (ts.isTypeParameterDeclaration(d) ? d.parent : d));
  return ts.findAncestor(node, (n) => (owners as ts.Node[]).includes(n)) !== undefined;
}

/** By its members: `ReorderedArray<T>` with an array for `T` is no array type to the checker. */
function elementOf(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  if (isPrimitive(type)) return undefined;
  const known = checker.getApparentType(type);
  return checker.getPropertyOfType(known, "length")
    ? checker.getIndexTypeOfType(known, ts.IndexKind.Number)
    : undefined;
}

/** The type of the property `name`, or what an index signature says of it. */
function memberType(checker: ts.TypeChecker, type: ts.Type, name: string): ts.Type | undefined {
  const known = checker.getApparentType(type);
  const property = checker.getPropertyOfType(known, name);
  if (property) return checker.getTypeOfSymbol(property);
  const element = /^\d+$/.test(name)
    ? checker.getIndexTypeOfType(known, ts.IndexKind.Number)
    : undefined;
  return element ?? checker.getIndexTypeOfType(known, ts.IndexKind.String);
}

/** Those of all the properties, and what an index signature says of others. */
function memberTypes(checker: ts.TypeChecker, type: ts.Type): ts.Type[] {
  const known = checker.getApparentType(type);
  const other = checker.getIndexTypeOfType(known, ts.IndexKind.String);
  const own = checker.getPropertiesOfType(known).map((p) => checker.getTypeOfSymbol(p));
  return other ? [...own, other] : own;
}

/** How many types a value may consist of for {@link hasWithin} to look at them all. */
const MAX_PARTS = 1000;

/** Is `has` true of `value`, or of anything that it consists of: a field, an element, a result? */
export function hasWithin(
  checker: ts.TypeChecker,
  value: BoundType,
  has: (type: ts.Type) => boolean
): boolean {
  const all: BoundType[] = [];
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
  for (const { type, parameters } of all) {
    if (all.length > MAX_PARTS) return true;
    const known = parameters?.get(type);
    if (known) {
      if (known.isOpen) return true;
      known.couldBe.forEach((other) => add(other.parameters, other.type));
    } else if (type.isUnionOrIntersection()) add(parameters, ...type.types);
    else if (has(type)) return true;
    else if (isPrimitive(type)) continue;
    else if (type.flags & ts.TypeFlags.IndexedAccess) {
      add(parameters, (type as ts.IndexedAccessType).objectType);
    } else if (type.flags & ts.TypeFlags.Conditional) {
      if (typesNamedIn(checker, type).some(has)) return true;
      add(parameters, ...(parameters?.keys() ?? []));
    } else if (isArray(checker, type)) {
      add(parameters, ...checker.getTypeArguments(type as ts.TypeReference));
    } else {
      const results = type.getCallSignatures().map((sig) => sig.getReturnType());
      add(parameters, ...memberTypes(checker, type), ...results);
    }
  }
  return false;
}

/** What a conditional type can come to without its being given it: classes, arrays and so on that it names. */
function typesNamedIn(checker: ts.TypeChecker, type: ts.Type): readonly ts.Type[] {
  if (!(type.flags & ts.TypeFlags.Conditional)) return [];
  const { node: root } = (type as ts.ConditionalType).root;
  let found = namedTypes.get(checker);
  if (!found) namedTypes.set(checker, (found = new Map()));
  const known = found.get(root);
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
      if (named.flags & ts.TypeFlags.Object) types.add(named);
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  found.set(root, [...types]);
  return [...types];
}

/** By the conditional type as written. The types are a checker's own. */
const namedTypes = new WeakMap<ts.TypeChecker, Map<ts.Node, readonly ts.Type[]>>();

function aliasesOf(checker: ts.TypeChecker, name: ts.EntityName): ts.TypeAliasDeclaration[] {
  const symbol = checker.getSymbolAtLocation(name);
  const isImport = symbol && symbol.flags & ts.SymbolFlags.Alias;
  const target = isImport ? checker.getAliasedSymbol(symbol) : symbol;
  return (target?.declarations ?? []).filter(ts.isTypeAliasDeclaration);
}

function isMapped(type: ts.Type): boolean {
  return (
    (type.flags & ts.TypeFlags.Object) !== 0 &&
    ((type as ts.ObjectType).objectFlags & ts.ObjectFlags.Mapped) !== 0
  );
}

/** Which members of its source an object has: of `Readonly<T>`, or of `Pick<T, K>`. */
type MadeAs = "all members" | "some members";

/** The members of its source that a mapped type has as they are (`T[P]`), if not others by their names. */
function membersOf(mapped: ts.Type): MadeAs | undefined {
  const declaration = mapped.symbol?.declarations?.[0];
  if (!declaration || !ts.isMappedTypeNode(declaration)) return "all members";
  const reads = (node: ts.Node): boolean =>
    ts.isIndexedAccessTypeNode(node) || (ts.forEachChild(node, reads) ?? false);
  if (declaration.type && !reads(declaration.type)) return undefined;
  const { constraint } = declaration.typeParameter;
  const isAll = constraint && ts.isTypeOperatorNode(constraint) && !declaration.nameType;
  return isAll ? "all members" : "some members";
}

/** Has it members that its source doesn't: under other names (`as `get${K}``), or functions that it declares? */
function hasOtherMembers(checker: ts.TypeChecker, mapped: ts.Type): boolean {
  const declaration = mapped.symbol?.declarations?.[0];
  if (!declaration || !ts.isMappedTypeNode(declaration)) return false;
  const { nameType, typeParameter, type } = declaration;
  const makes = (node: ts.Node): boolean =>
    ts.isFunctionTypeNode(node) || (ts.forEachChild(node, makes) ?? false);
  const key = checker.getTypeAtLocation(typeParameter);
  const isFilter =
    !nameType || checker.isTypeAssignableTo(checker.getTypeFromTypeNode(nameType), key);
  return !isFilter || (type !== undefined && makes(type));
}

function partsOf(type: ts.Type | undefined): readonly ts.Type[] {
  if (!type) return [];
  return type.isUnionOrIntersection() ? type.types.flatMap(partsOf) : [type];
}

/** The property names that `types` consist of, if they are nothing else. */
function namesIn(types: readonly ts.Type[]): readonly string[] | undefined {
  const parts = types.flatMap(partsOf);
  const names = parts.flatMap((type) =>
    type.isStringLiteral() || type.isNumberLiteral() ? String(type.value) : []
  );
  return names.length > 0 && names.length === parts.length ? names : undefined;
}
