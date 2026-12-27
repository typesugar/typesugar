/**
 * The instances that TypeScript needs in a call to know its types (PEP-076): `linksGraph` in
 * `nodeList(links)`, whose `number[]` only `GraphLike<Links, number, Link>` says. They are
 * written into the text that the program is made from (transformer-core's function-calls.ts), and
 * taken out again when the call is transformed.
 *
 * A call is asked about again after each change. The answer then only rests on its arguments and
 * its place, not on the instance that is written there already: the order of the changes doesn't
 * matter.
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import {
  buildImplicitScopeFromDecl,
  findInImplicitScope,
  hasImplicitParams,
  implicitParamSymbol,
  implicitRequests,
  type ImplicitRequest,
  type ImplicitScope,
} from "./implicits.js";
import { isImplicitParameter, typeclassNodeOf, typeNameOf } from "./implicit-names.js";
import {
  type FillableCall,
  filledArguments,
  valueParameters,
  writtenArguments,
} from "./implicit-params.js";
import { findDeciding } from "./instance-lookup.js";
import type { ResolvedInstance } from "./instance-resolver.js";
import {
  matchTypeParameters,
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
  /** `needs`: how many instances a generic one takes. */
  | { readonly instance: ResolvedInstance; readonly needs: number };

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
  const found = rest.map((param, i) => {
    const request = isImplicitParameter(param, checker) ? requestFor(count + i) : undefined;
    return request && decidingInstance(ctx, call, decl, request);
  });
  while (found.length > 0 && !found[found.length - 1]) found.pop();
  // An `undefined` in its place would hide that the call forgets it.
  const isForgotten = rest
    .slice(0, found.length)
    .some((p) => !isImplicitParameter(p, checker) && !checker.isOptionalParameter(p));
  return isForgotten ? [] : found;
}

function decidingInstance(
  ctx: MacroContext,
  call: FillableCall,
  decl: ts.SignatureDeclaration,
  request: ImplicitRequest
): Deciding {
  const { typeclass, target } = request;
  const wanted = knownWithout(ctx.typeChecker, call, decl, request);
  const [first, ...others] = wanted;
  // Where all are written, an instance has nothing to say: `summon`'s rules hold.
  if (others.every(({ by }) => by === "written")) return undefined;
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
  const types = typesToTry(checker, first);
  const how = { target, isQuiet: true };
  const { found, whole } = findDeciding(ctx, typeclass, wanted, types, call, how);
  if (found) return { instance: found.instance.resolved, needs: found.needs.length };
  return whole && { instance: whole, needs: 0 };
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
