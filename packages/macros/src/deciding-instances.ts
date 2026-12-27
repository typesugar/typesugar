/**
 * The instances that TypeScript needs in a call to know its types (PEP-076): `linksGraph` in
 * `nodeList(links)`, whose `number[]` only `GraphLike<Links, number, Link>` says. They are
 * written into the text that the program is made from (transformer-core's function-calls.ts), and
 * taken out again when the call is transformed.
 *
 * A call is asked about again after each change. The answer then only rests on its arguments and
 * its place, not on the instance that is written there already: the order of the changes doesn't
 * matter.
 *
 * A generic instance is written without its types, `setSink()`, and TypeScript infers them, also from
 * the other arguments: `put(numbers, "a", setSink())` makes one for a set of numbers and strings. It is
 * the one for `numbers` though. So `types` says which one it is, `made` which one is in the call, and
 * where the two differ the types are written too: `setSink<number>()`. From there on it is as good as a
 * constant.
 */

import * as ts from "typescript";
import { createCodePrinter, type MacroContext } from "@typesugar/core";
import type { GenericInstance } from "./generic-instance.js";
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
  valueParameters,
  writtenArguments,
} from "./implicit-params.js";
import { writtenType } from "./instance-emission.js";
import { findDeciding } from "./instance-lookup.js";
import type { ResolvedInstance } from "./instance-resolver.js";
import {
  matchTypeParameters,
  typeclassArguments,
  typesToTry,
  type WantedArgument,
} from "./type-arguments.js";
import { type Bindings, matchHead } from "./type-matching.js";
import { typeclassRefFromTypeName, type TypeclassRef } from "./typeclass-identity.js";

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
  /** Those of the one that is in the call already, as TypeScript has inferred them. */
  readonly made: string | undefined;
}

/** Has a function with one of these signatures an implicit parameter whose typeclass has several types? */
export function takesDecidingInstance(
  checker: ts.TypeChecker,
  signatures: readonly ts.Signature[]
): boolean {
  return signatures.some((signature) => {
    const decl = signature.getDeclaration() as ts.SignatureDeclaration | undefined;
    return !!decl?.parameters?.some((param) => {
      const node = isImplicitParameter(param, checker) && typeclassNodeOf(param, checker);
      if (!node) return false;
      const typeclass = typeclassRefFromTypeName(checker, typeNameOf(node));
      return typeclassArguments(checker, checker.getTypeFromTypeNode(node), typeclass).length > 1;
    });
  });
}

/** One for each parameter after the arguments of `call`, up to the last that has one. */
export function decidingInstances(ctx: MacroContext, call: FillableCall): readonly Deciding[] {
  const checker = ctx.typeChecker;
  const signature = checker.getResolvedSignature(call);
  const decl = signature?.getDeclaration() as ts.SignatureDeclaration | undefined;
  if (!decl?.parameters || !hasImplicitParams(decl, checker)) return [];
  const args = writtenArguments(call);
  const { count, exact } = filledArguments(checker, args);
  if (!exact) return [];
  const requestFor = implicitRequests(ctx, call, decl, args, signature);
  const rest = valueParameters(decl).slice(count);
  const added = decidingArguments(call);
  const found = rest.map((param, i) => {
    const request = isImplicitParameter(param, checker) ? requestFor(count + i) : undefined;
    return request && decidingInstance(ctx, call, decl, request, added[i]);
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
  request: ImplicitRequest,
  added: ts.Expression | undefined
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
  if (!generic) return { instance: resolved };
  const textOf = (bound: Bindings | undefined) => bound && typeArguments(ctx, generic, bound, call);
  return {
    instance: resolved,
    generic: {
      needs: found.needs.length,
      types: textOf(found.bound),
      made: textOf(added && madeFor(checker, generic, typeclass, added)),
    },
  };
}

/** What the type parameters of `generic` stand for in the instance that `added` is. */
function madeFor(
  checker: ts.TypeChecker,
  { head, params }: GenericInstance,
  typeclass: TypeclassRef,
  added: ts.Expression
): Bindings | undefined {
  const [first] = typeclassArguments(checker, checker.getTypeAtLocation(added), typeclass);
  const bound: Bindings = new Map();
  return first && matchHead(checker, head.type, first, params, bound) ? bound : undefined;
}

function typeArguments(
  ctx: MacroContext,
  { params }: GenericInstance,
  bound: Bindings,
  at: ts.Node
): string | undefined {
  const printer = createCodePrinter({ removeComments: true });
  const texts = params.map((parameter) => {
    const type = bound.get(parameter);
    const node = type && writtenType(ctx, type, at);
    return node && printer.printNode(ts.EmitHint.Unspecified, node, ctx.sourceFile);
  });
  return texts.includes(undefined) ? undefined : texts.join(", ");
}

/**
 * What `request` wants, without what it only has from an instance that is in the call. A type that
 * the arguments don't say is the one that the place of the call has, or a default; else it is open.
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
