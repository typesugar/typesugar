/**
 * The instances that TypeScript needs in a call to know its types (PEP-076): `linksGraph` in
 * `nodeList(links)`, whose `number[]` only `GraphLike<Links, number, Link>` says. They are
 * written into the text that the program is made from (transformer-core's function-calls.ts), and
 * taken out again when the call is transformed.
 *
 * Which one a call gets is asked while it has none: TypeScript knows its types from the arguments then.
 * An instance in the call says something of them too. `put(numbers, "a", setSink())` is one of a set of
 * numbers and strings, because TypeScript infers the `A` of `setSink<A>()` also from the `"a"`. The call
 * asks for the one for `numbers` though. So the types are written where TypeScript makes another one of
 * it ({@link madeTypes}): `setSink<number>()`.
 *
 * Whether a call got the right one is asked at the end with it in the call. That can say another one
 * wrongly, for the same reason, so then the call is asked once more without.
 */

import * as ts from "typescript";
import { argumentType, createCodePrinter, type MacroContext } from "@typesugar/core";
import {
  buildImplicitScopeFromDecl,
  findInImplicitScope,
  hasImplicitParams,
  implicitParamSymbol,
  implicitRequests,
  type ImplicitRequest,
  type ImplicitScope,
} from "./implicits.js";
import {
  isImplicitParameter,
  isRequiredArgument,
  typeclassNodeOf,
  typeNameOf,
} from "./implicit-names.js";
import {
  decidingArguments,
  type FillableCall,
  filledArguments,
  partsOfLiteral,
  valueParameters,
  writtenArguments,
} from "./implicit-params.js";
import { writtenType } from "./instance-emission.js";
import { findDeciding } from "./instance-lookup.js";
import type { ResolvedInstance } from "./instance-resolver.js";
import {
  fullTypeText,
  holds,
  matchTypeParameters,
  placesOf,
  typeclassArguments,
  typesToTry,
  type WantedArgument,
} from "./type-arguments.js";
import { typeclassRefFromTypeName } from "./typeclass-identity.js";

/** What goes into a call for a parameter; undefined for one that isn't decided this way. */
export type Deciding =
  | undefined
  /** The enclosing function's own implicit parameter. */
  | { readonly parameter: string }
  | {
      readonly instance: ResolvedInstance;
      /** For a generic one, which a function makes. */
      readonly generic?: GenericDeciding;
    };

export interface GenericDeciding {
  /** How many instances the function takes. */
  readonly needs: number;
  /** Its type arguments, as the call can write them. Undefined if it can't, as for a type that isn't exported. */
  readonly types: string | undefined;
}

/** Has one of these functions an implicit parameter whose typeclass has several types? */
export function takesDecidingInstance(
  checker: ts.TypeChecker,
  functions: readonly (ts.SignatureDeclaration | undefined)[]
): boolean {
  return functions.some((decl) =>
    decl?.parameters?.some((param) => {
      const node = isImplicitParameter(param, checker) && typeclassNodeOf(param, checker);
      if (!node) return false;
      const typeclass = typeclassRefFromTypeName(checker, typeNameOf(node));
      return typeclassArguments(checker, checker.getTypeFromTypeNode(node), typeclass).length > 1;
    })
  );
}

const Unknown = ts.TypeFlags.Any | ts.TypeFlags.Unknown;

/**
 * Where the {@link passedTypes} of `call` have a type that TypeScript doesn't know ({@link placesOf}).
 * What rests on a call that still needs an instance is `unknown`; so can be what the user gives that type.
 */
export function unknownPlaces(checker: ts.TypeChecker, call: FillableCall): readonly string[] {
  return passedTypes(checker, call).flatMap((type, i) =>
    type ? [...placesOf(checker, type, Unknown, `${i}`)] : []
  );
}

/** The {@link passedTypes} of `call`, to compare them with those in another program. */
export function argumentTexts(
  checker: ts.TypeChecker,
  call: FillableCall
): readonly (string | undefined)[] {
  return passedTypes(checker, call).map((type) => type && fullTypeText(checker, type));
}

/**
 * The types that `call` passes for the ones that decide an instance, for a callback the one that it
 * returns. Undefined for a callback that gets what isn't known yet: an instance can still say it.
 */
function passedTypes(
  checker: ts.TypeChecker,
  call: FillableCall
): readonly (ts.Type | undefined)[] {
  const typesOf = (value: ts.Node): readonly (ts.Type | undefined)[] => {
    const parts = partsOfLiteral(value);
    if (parts) return parts.flatMap(typesOf);
    if (!ts.isFunctionLike(value)) return [checker.getTypeAtLocation(value)];
    const waits = value.parameters.some(
      (parameter) => !parameter.type && !isKnown(checker, checker.getTypeAtLocation(parameter))
    );
    return [waits ? undefined : checker.getSignatureFromDeclaration(value)?.getReturnType()];
  };
  const args = writtenArguments(call);
  const decl = checker.getResolvedSignature(call)?.getDeclaration();
  const signature = decl && checker.getSignatureFromDeclaration(decl);
  // After a spread, which parameter an argument is for isn't known.
  if (!signature || args.some(ts.isSpreadElement)) return args.flatMap(typesOf);
  const decides = decidingParameters(checker, signature);
  return args.filter((_, i) => decides(i)).flatMap(typesOf);
}

const decidingParametersOf = new WeakMap<ts.Signature, (index: number) => boolean>();

/**
 * Whether what goes into a parameter of `signature` says a type that an instance is for: `xs` in
 * `log<C, A>(ctx: C, xs: A[], S: Show<A> = implicit())`, and not `ctx`.
 */
function decidingParameters(
  checker: ts.TypeChecker,
  signature: ts.Signature
): (index: number) => boolean {
  let decides = decidingParametersOf.get(signature);
  if (!decides) {
    /** Undefined if TypeScript has to work out which it has. */
    const typeParametersOf = (type: ts.Type): ReadonlySet<ts.Type> | undefined => {
      const found = new Set<ts.Type>();
      let isAll = true;
      const add = (parameter: ts.Type): void => void found.add(parameter);
      const isOther = (): void => void (isAll = false);
      matchTypeParameters(checker, type, undefined, add, false, 0, new Set(), isOther);
      return isAll ? found : undefined;
    };
    const asked = signature.getDeclaration().parameters.flatMap((parameter) => {
      const node = isImplicitParameter(parameter, checker) && typeclassNodeOf(parameter, checker);
      return node ? [typeParametersOf(checker.getTypeFromTypeNode(node))] : [];
    });
    decides = (index) => {
      const type = argumentType(checker, signature, index);
      const has = type && typeParametersOf(type);
      return !has || asked.some((types) => !types || [...types].some((one) => has.has(one)));
    };
    decidingParametersOf.set(signature, decides);
  }
  return decides;
}

function isKnown(checker: ts.TypeChecker, type: ts.Type): boolean {
  return !holds(checker, type, Unknown);
}

/**
 * One for each parameter after the arguments of `call`, up to the last that has one. While `call` has
 * instances in it, what TypeScript has for a type can be from those.
 */
export function decidingInstances(
  ctx: MacroContext,
  call: FillableCall,
  /** Leaves out one for a type that isn't known, as a callback that still waits returns. */
  onlyKnown = false
): readonly Deciding[] {
  const checker = ctx.typeChecker;
  const signature = checker.getResolvedSignature(call);
  const decl = signature?.getDeclaration() as ts.SignatureDeclaration | undefined;
  if (!decl?.parameters || !hasImplicitParams(decl, checker)) return [];
  const args = writtenArguments(call);
  const { count, exact } = filledArguments(checker, args);
  if (!exact) return [];
  const requestFor = implicitRequests(ctx, call, decl, args, signature);
  const rest = valueParameters(decl).slice(count);
  const found = rest.map((param, i): Deciding => {
    const request = isImplicitParameter(param, checker) ? requestFor(count + i) : undefined;
    if (!request) return undefined;
    const { type } = request.wanted[0];
    if (onlyKnown && !(type && isKnown(checker, type))) return undefined;
    return decidingInstance(ctx, call, decl, request);
  });
  while (found.length > 0 && !found[found.length - 1]) found.pop();
  const symbols = signature!.getParameters().slice(count);
  const forgets = found.some((_, i) => isRequiredArgument(checker, call, rest[i], symbols[i]));
  return forgets ? [] : found;
}

function decidingInstance(
  ctx: MacroContext,
  call: FillableCall,
  decl: ts.SignatureDeclaration,
  request: ImplicitRequest
): Deciding {
  const { typeclass, target } = request;
  const wanted = knownWithout(ctx.typeChecker, call, decl, request);
  // For one type, no call gets a type from the instance.
  if (wanted.length < 2) return undefined;
  const { typeChecker: checker } = ctx;
  const { entries, assumed } = findInImplicitScope(checker, implicitScopeAt(checker, call), {
    ...request,
    wanted,
  });
  if (entries.length > 0) {
    const [entry, other] = entries;
    const isMeant = !other && !assumed && implicitParamSymbol(ctx, entry, call) !== "shadowed";
    return isMeant ? { parameter: entry.name } : undefined;
  }
  const types = typesToTry(checker, wanted[0]);
  const how = { target, isQuiet: true };
  const { found, whole } = findDeciding(ctx, typeclass, wanted, types, call, how);
  if (!found) return whole && { instance: whole };
  const { resolved } = found.instance;
  const { generic } = resolved;
  const { bound, needs } = found;
  if (!generic) return { instance: resolved };
  return {
    instance: resolved,
    generic: {
      needs: needs.length,
      types: typeArguments(ctx, generic.params, (parameter) => bound?.get(parameter), call),
    },
  };
}

/** The type arguments that TypeScript has inferred for `setSink()`, the instance at `index` in `call`. */
export function madeTypes(
  ctx: MacroContext,
  call: FillableCall,
  index: number
): string | undefined {
  const { typeChecker: checker } = ctx;
  const added = decidingArguments(call)[index];
  if (!added || !ts.isCallExpression(added)) return undefined;
  const decl = checker.getResolvedSignature(added)?.getDeclaration() as
    | ts.SignatureDeclaration
    | undefined;
  const declared = decl && checker.getSignatureFromDeclaration(decl);
  if (!declared?.typeParameters) return undefined;
  const bound = new Map<ts.Type, ts.Type>();
  const made = checker.getTypeAtLocation(added);
  matchTypeParameters(checker, declared.getReturnType(), made, (parameter, type) => {
    if (type && !bound.has(parameter)) bound.set(parameter, type);
  });
  return typeArguments(ctx, declared.typeParameters, (p) => bound.get(p), call);
}

function typeArguments(
  ctx: MacroContext,
  params: readonly ts.Type[],
  typeFor: (parameter: ts.Type) => ts.Type | undefined,
  at: ts.Node
): string | undefined {
  const printer = createCodePrinter({ removeComments: true });
  const texts = params.map((parameter) => {
    const type = typeFor(parameter);
    const node = type && writtenType(ctx, type, at);
    return node && printer.printNode(ts.EmitHint.Unspecified, node, ctx.sourceFile);
  });
  return texts.includes(undefined) ? undefined : texts.join(", ");
}

/**
 * What `request` wants, by what is known without an instance. A type that the arguments don't say is
 * the one that the place of the call has, or a default; else it is open.
 */
function knownWithout(
  checker: ts.TypeChecker,
  call: FillableCall,
  decl: ts.SignatureDeclaration,
  { wanted, declared }: ImplicitRequest
): ImplicitRequest["wanted"] {
  const [first, ...others] = wanted;
  const inPlace = new Map<ts.Type, ts.Type>();
  const place = checker.getContextualType(call);
  const signature = checker.getSignatureFromDeclaration(decl);
  if (place && signature) {
    matchTypeParameters(checker, signature.getReturnType(), place, (parameter, type) => {
      if (type && !inPlace.has(parameter)) inPlace.set(parameter, type);
    });
  }
  const open = others.map((other, i): WantedArgument => {
    if (other.by !== "nothing") return other;
    const parameter = declared[i + 1];
    return {
      ...other,
      type: inPlace.get(parameter) ?? checker.getDefaultFromTypeParameter(parameter),
    };
  });
  return [first, ...open];
}

/** The implicit parameters of the functions around `node`. */
function implicitScopeAt(checker: ts.TypeChecker, node: ts.Node): ImplicitScope {
  const scopes: ImplicitScope[] = [];
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isFunctionLike(at) && hasImplicitParams(at, checker)) {
      scopes.unshift(buildImplicitScopeFromDecl(at, checker));
    }
  }
  return { entries: scopes.flatMap((scope) => scope.entries) };
}
