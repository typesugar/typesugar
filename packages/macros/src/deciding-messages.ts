/**
 * What is said of a call where the instance that decides its types (deciding-instances.ts) doesn't
 * go with an argument, or couldn't be given to TypeScript.
 */

import * as ts from "typescript";
import { type MacroContext, TS9014, TS9015 } from "@typesugar/core";
import { BindingTypes } from "./binding-types.js";
import type { ImplicitRequest } from "./implicits.js";
import {
  decidingArguments,
  type FillableCall,
  valueParameters,
  writtenArguments,
} from "./implicit-params.js";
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
  readonly at: ts.Expression;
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
  const result = findDeciding(ctx, typeclass, wanted, types, call, { target });
  const index = valueParameters(param.parent).indexOf(param);
  // If TypeScript refuses another argument, its error is about that one, where the source has it.
  const refused = refusedArgument(checker, call, index);
  const atCall = isFound && refused ? { at: call, ...refused } : undefined;
  if (result.kind === "whole" && atCall) {
    otherTypeError(ctx, result.resolved.exportName, atCall).emit();
    return true;
  }
  if (result.kind !== "found") return false;
  const decided = { call, param, request, found: result.found };
  const own = typesOf(ctx, decided);
  const other =
    findOther(checker, decided, own, argumentPlaces(checker, decided), isOther(checker)) ??
    (refused && otherTypeOfCall(ctx, decided, own)) ??
    atCall;
  if (!other) return false;
  emitOtherType(ctx, decided, own, other);
  return true;
}

function emitOtherType(
  ctx: MacroContext,
  { request: { typeclass }, found }: DecidedCall,
  own: readonly OwnType[],
  other: OtherType
): void {
  const text = (type: ts.Type): string => ctx.typeChecker.typeToString(type);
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
 * What a refused call has in the place of a type of the instance, where no argument is of another type
 * by itself: one that TypeScript alone can compare, such as the `Compare<A>` of the instance, at the
 * argument that says it; or else one that the arguments say together.
 */
function otherTypeOfCall(
  ctx: MacroContext,
  decided: DecidedCall,
  own: readonly OwnType[]
): OtherType | undefined {
  const { typeChecker: checker } = ctx;
  const places = argumentPlaces(checker, decided);
  const argument = findOther(checker, decided, own, places, ({ isOpen }) => !!isOpen);
  if (argument) return argument;
  const { call, request } = decided;
  const { wanted } = request;
  const index = own.findIndex((has, i) => {
    const { type, by } = wanted[i] ?? {};
    return !!type && (has.isOpen || (by === "call" && isOther(checker)(has, type, false)));
  });
  return index < 0 ? undefined : { at: call, said: wanted[index].type!, has: own[index].type };
}

/**
 * Is there an instance in `call` that TypeScript doesn't take? Not where it compared the instance with
 * an outer variable that a comprehension's bind hides: the instance is for the type of the bind.
 */
export function isRefusedCall(program: ts.Program, call: FillableCall): boolean {
  const checker = program.getTypeChecker();
  const args: readonly ts.Expression[] = call.arguments ?? [];
  return (
    decidingArguments(call).some((a) => refusedArgument(checker, call, args.indexOf(a))) &&
    !new BindingTypes(program).hidingNameIn(writtenArguments(call))
  );
}

/** The type that argument `index` of `call` has, and the one that it should have, if that isn't it. */
export function refusedArgument(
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

/** Whether an argument is of another type than the instance has: `taken` by a function that it is. */
type IsOther = (own: OwnType, said: ts.Type, taken: boolean) => boolean;

/** Is it one that TypeScript wouldn't take in its place? */
const isOther =
  (checker: ts.TypeChecker): IsOther =>
  ({ type, isOpen }, said, taken) =>
    !isOpen &&
    !(taken ? checker.isTypeAssignableTo(type, said) : checker.isTypeAssignableTo(said, type));

/** A place in a call, with its type in the function's declaration and the one that the call has there. */
interface Place {
  readonly at: ts.Expression;
  readonly declared: ts.Type;
  readonly actual: ts.Type;
}

function argumentPlaces(checker: ts.TypeChecker, { call, param }: DecidedCall): readonly Place[] {
  const params = valueParameters(param.parent);
  const places: Place[] = [];
  for (const [i, at] of writtenArguments(call).entries()) {
    const written = params[i]?.type;
    if (!written || ts.isSpreadElement(at)) break;
    const declared = checker.getTypeFromTypeNode(written);
    places.push({ at, declared, actual: checker.getTypeAtLocation(at) });
  }
  return places;
}

/** The first of `places` with another type than the instance has. */
function findOther(
  checker: ts.TypeChecker,
  { request }: DecidedCall,
  own: readonly OwnType[],
  places: readonly Place[],
  isAnother: IsOther
): OtherType | undefined {
  for (const { at, declared, actual } of places) {
    let other: OtherType | undefined;
    matchTypeParameters(checker, declared, actual, (parameter, said, taken) => {
      const has = own[request.declared.indexOf(parameter)];
      if (said && has && isAnother(has, said, !!taken)) other ??= { at, said, has: has.type };
    });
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
  // TypeScript had it: the `unknown` is the place's own, as in `const x: unknown = …`.
  const passed = call.arguments?.[valueParameters(decl).indexOf(param)];
  if (passed && !(checker.getTypeAtLocation(passed).flags & ts.TypeFlags.Undefined)) return;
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
