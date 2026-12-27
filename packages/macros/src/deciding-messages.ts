/**
 * What is said of a call where the instance that decides its types (deciding-instances.ts) doesn't
 * go with an argument, or couldn't be given to TypeScript.
 */

import * as ts from "typescript";
import { type MacroContext, TS9014, TS9015 } from "@typesugar/core";
import type { ImplicitRequest } from "./implicits.js";
import { type FillableCall, valueParameters, writtenArguments } from "./implicit-params.js";
import { findDeciding, type Found, foundText } from "./instance-lookup.js";
import { knownType } from "./later-types.js";
import { matchTypeParameters, typeclassArguments } from "./type-arguments.js";

/** A call, and the instance found for a parameter of its function. */
export interface DecidedCall {
  readonly call: FillableCall;
  readonly param: ts.ParameterDeclaration;
  readonly request: ImplicitRequest;
  readonly found: Found;
}

/** One of the types that an instance has for a call. */
interface OwnType {
  readonly type: ts.Type;
  /** It has a type parameter in it: the `Compare<A>` of an instance for `Box<A>`, given a `Box<number>`. */
  readonly isOpen?: boolean;
}

/** The types that the instance has. */
function typesOf({ typeChecker: checker }: MacroContext, decided: DecidedCall): readonly OwnType[] {
  const { request, found } = decided;
  const { origin, generic } = found.instance.resolved;
  if (generic && found.bound) {
    const { head, params } = generic;
    const others = head.rest.map((own): OwnType => {
      const known = knownType(checker, own, params, found.bound!);
      return known ? { type: known } : { type: own, isOpen: true };
    });
    return [{ type: found.sought.type }, ...others];
  }
  const types = origin
    ? typeclassArguments(checker, checker.getTypeAtLocation(origin), request.typeclass)
    : [];
  return types.map((type) => ({ type }));
}

/** What a call has in the place of a type of the instance that doesn't go with it. */
interface OtherType {
  readonly at: ts.Node;
  readonly said: ts.Type;
  readonly has: ts.Type;
}

/**
 * Reports why TypeScript refuses `call` ({@link isRefusedCall}), if that is for the instance which
 * was written into it for `param`: its own error is then about text that the source doesn't have.
 * `isFound`: the instance is found for the call's types all the same. If not, that is what to say,
 * unless an argument shows what is wrong.
 */
export function reportRefusedCall(
  ctx: MacroContext,
  call: FillableCall,
  param: ts.ParameterDeclaration,
  request: ImplicitRequest,
  types: readonly ts.Type[],
  isFound: boolean
): boolean {
  const { typeChecker: checker } = ctx;
  const { typeclass, wanted, target } = request;
  const { found, whole } = findDeciding(ctx, typeclass, wanted, types, call, { target });
  const index = valueParameters(param.parent).indexOf(param);
  // If TypeScript refuses another argument, its error is about that one, where the source has it.
  const refused = refusedArgument(checker, call, index);
  const atCall = isFound && refused ? { at: call, ...refused } : undefined;
  if (!found) {
    if (!whole || !atCall) return false;
    otherTypeError(ctx, whole.exportName, atCall).emit();
    return true;
  }
  const decided = { call, param, request, found };
  const own = typesOf(ctx, decided);
  const other =
    otherArgument(ctx, decided, own, false) ??
    (refused && otherOpenType(ctx, decided, own)) ??
    atCall;
  if (!other) return false;
  const text = (type: ts.Type): string => checker.typeToString(type);
  const instance = foundText(found);
  const all = own.map(({ type }) => text(type)).join(", ");
  const builder = otherTypeError(ctx, instance, other).note(
    `${instance} is the ${typeclass.name}<${all}> for this call`
  );
  const params = own.some((o) => o.isOpen) ? found.instance.resolved.generic!.params : [];
  for (const parameter of params) {
    const type = found.bound?.get(parameter);
    if (type) builder.note(`\`${text(parameter)}\` is \`${text(type)}\` there`);
  }
  builder.emit();
  return true;
}

function otherTypeError(ctx: MacroContext, instance: string, { at, said, has }: OtherType) {
  const { typeChecker: checker } = ctx;
  return ctx
    .diagnostic(TS9014)
    .at(at)
    .withArgs({
      said: checker.typeToString(checker.getBaseTypeOfLiteralType(said)),
      instance,
      has: checker.typeToString(has),
    });
}

/**
 * What a refused call has in the place of a type that TypeScript alone can work out, such as the
 * `Compare<A>` of the instance: at the argument that says it, or else at the call, whose place does.
 */
function otherOpenType(
  ctx: MacroContext,
  decided: DecidedCall,
  own: readonly OwnType[]
): OtherType | undefined {
  const argument = otherArgument(ctx, decided, own, true);
  if (argument) return argument;
  const { call, request } = decided;
  const said = request.wanted.map(({ type }) => type);
  const index = own.findIndex(({ isOpen }, i) => isOpen && said[i]);
  return index < 0 ? undefined : { at: call, said: said[index]!, has: own[index].type };
}

/** Is there an argument of `call` that TypeScript doesn't take, one of the instances in it included? */
export function isRefusedCall(checker: ts.TypeChecker, call: FillableCall): boolean {
  return (call.arguments ?? []).some((_, i) => refusedArgument(checker, call, i));
}

/** The type that argument `index` of `call` has, and the one that it should have, if that isn't it. */
function refusedArgument(
  checker: ts.TypeChecker,
  call: FillableCall,
  index: number
): Pick<OtherType, "said" | "has"> | undefined {
  const arg = call.arguments?.[index];
  const param = checker.getResolvedSignature(call)?.getParameters()[index];
  if (!arg || !param) return undefined;
  const has = checker.getTypeAtLocation(arg);
  // In the place of an instance that isn't found yet.
  if (has.flags & ts.TypeFlags.Undefined) return undefined;
  const said = checker.getTypeOfSymbolAtLocation(param, call);
  return checker.isTypeAssignableTo(has, said) ? undefined : { said, has };
}

/**
 * The argument with another type than the instance has: one that surely isn't it, or, `inOpen`, one
 * that is in the place of a type which has a type parameter in it.
 */
function otherArgument(
  { typeChecker: checker }: MacroContext,
  { call, param, request }: DecidedCall,
  own: readonly OwnType[],
  inOpen: boolean
): OtherType | undefined {
  const params = valueParameters(param.parent);
  for (const [i, at] of writtenArguments(call).entries()) {
    const declared = params[i]?.type;
    if (!declared || ts.isSpreadElement(at)) break;
    let other: OtherType | undefined;
    matchTypeParameters(
      checker,
      checker.getTypeFromTypeNode(declared),
      checker.getTypeAtLocation(at),
      (parameter, said, taken) => {
        const has = own[request.declared.indexOf(parameter)];
        if (!said || !has || !!has.isOpen !== inOpen) return;
        const [given, needed] = taken ? [has.type, said] : [said, has.type];
        if (inOpen || !checker.isTypeAssignableTo(given, needed)) {
          other ??= { at, said, has: has.type };
        }
      }
    );
    if (other) return other;
  }
  return undefined;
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
  const types = typesOf(ctx, decided).map(({ type }) => type);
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
