/**
 * What is said of a call where the instance that decides its types (deciding-instances.ts) doesn't
 * go with an argument, or couldn't be given to TypeScript.
 */

import * as ts from "typescript";
import { type MacroContext, TS9014, TS9015 } from "@typesugar/core";
import type { ImplicitRequest } from "./implicits.js";
import {
  decidingArguments,
  type FillableCall,
  valueParameters,
  writtenArguments,
} from "./implicit-params.js";
import { findDeciding, type Found, foundText, otherTypesOf } from "./instance-lookup.js";
import { matchTypeParameters, typeclassArguments } from "./type-arguments.js";

/** A call, and the instance found for a parameter of its function. */
export interface DecidedCall {
  readonly call: FillableCall;
  readonly param: ts.ParameterDeclaration;
  readonly request: ImplicitRequest;
  readonly found: Found;
}

/** The types that the instance has: undefined for one that isn't known. */
function typesOf(
  ctx: MacroContext,
  { request: { typeclass }, found }: DecidedCall
): readonly (ts.Type | undefined)[] {
  const { origin, generic } = found.instance.resolved;
  if (generic) return [found.sought.type, ...otherTypesOf(ctx, found)];
  const { typeChecker: checker } = ctx;
  return origin ? typeclassArguments(checker, checker.getTypeAtLocation(origin), typeclass) : [];
}

/**
 * Reports the argument that has another type than the instance which was written into `call` for
 * `param`, where TypeScript refuses the call with it.
 */
export function reportRefusedCall(
  ctx: MacroContext,
  call: FillableCall,
  param: ts.ParameterDeclaration,
  request: ImplicitRequest,
  types: readonly ts.Type[]
): boolean {
  if (decidingArguments(call).length === 0 || !isRefusedCall(ctx.typeChecker, call)) return false;
  const { typeclass, wanted, target } = request;
  const { found } = findDeciding(ctx, typeclass, wanted, types, call, { target });
  return !!found && reportOtherArgument(ctx, { call, param, request, found });
}

/** Doesn't TypeScript take an argument of `call`, with the instances that are written in it? */
function isRefusedCall(checker: ts.TypeChecker, call: FillableCall): boolean {
  const params = checker.getResolvedSignature(call)?.getParameters() ?? [];
  return (call.arguments ?? []).some((arg, i) => {
    const type = checker.getTypeAtLocation(arg);
    // In the place of an instance that isn't found yet.
    if (!params[i] || type.flags & ts.TypeFlags.Undefined) return false;
    return !checker.isTypeAssignableTo(type, checker.getTypeOfSymbolAtLocation(params[i], call));
  });
}

/** TypeScript's own error is about any of the arguments, the instance too. */
function reportOtherArgument(ctx: MacroContext, decided: DecidedCall): boolean {
  const { typeChecker: checker } = ctx;
  const { call, param, request, found } = decided;
  const types = typesOf(ctx, decided);
  const params = valueParameters(param.parent);
  for (const [i, arg] of writtenArguments(call).entries()) {
    const declared = params[i]?.type;
    if (!declared || ts.isSpreadElement(arg)) break;
    let other: { readonly said: ts.Type; readonly has: ts.Type } | undefined;
    matchTypeParameters(
      checker,
      checker.getTypeFromTypeNode(declared),
      checker.getTypeAtLocation(arg),
      (parameter, said, taken) => {
        const has = types[request.declared.indexOf(parameter)];
        if (!said || !has) return;
        const fits = taken
          ? checker.isTypeAssignableTo(has, said)
          : checker.isTypeAssignableTo(said, has);
        if (!fits) other ??= { said, has };
      }
    );
    if (!other) continue;
    const text = (type: ts.Type | undefined): string =>
      type ? checker.typeToString(type) : "unknown";
    const instance = foundText(found);
    ctx
      .diagnostic(TS9014)
      .at(arg)
      .withArgs({
        said: text(checker.getBaseTypeOfLiteralType(other.said)),
        instance,
        has: text(other.has),
      })
      .note(
        `${instance} is the ${request.typeclass.name}<${types.map(text).join(", ")}> for this call`
      )
      .emit();
    return true;
  }
  return false;
}

function isUnknown(type: ts.Type | undefined): boolean {
  return !!type && !!(type.flags & ts.TypeFlags.Unknown);
}

/**
 * Reports a type of the call that stays `unknown`, because the instance that says it isn't in the
 * text that TypeScript read.
 */
export function reportUnknownResult(ctx: MacroContext, decided: DecidedCall): void {
  const { typeChecker: checker } = ctx;
  const { call, param, request, found } = decided;
  const decl = param.parent;
  const types = typesOf(ctx, decided);
  const open = request.wanted.flatMap(({ type, by }, i) => {
    const isOpen = by === "nothing" && isUnknown(type);
    return isOpen && types[i] && !isUnknown(types[i]) ? [request.declared[i]] : [];
  });
  // `E` of `nodeList<G, N, E>(g: G, GL: GraphLike<G, N, E>): N[]` is nowhere else.
  const elsewhere = [
    checker.getSignatureFromDeclaration(decl)?.getReturnType(),
    ...decl.parameters.map((p) => (p === param ? undefined : checker.getTypeAtLocation(p))),
  ];
  let isShown = false;
  for (const type of elsewhere) {
    if (!type) continue;
    matchTypeParameters(checker, type, undefined, (parameter) => {
      isShown ||= open.includes(parameter);
    });
  }
  if (!isShown) return;
  ctx
    .diagnostic(TS9015)
    .at(call)
    .withArgs({ instance: foundText(found) })
    .emit();
}
