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
    otherArgument(ctx, decided, own, isOther(checker)) ??
    (refused && otherOpenType(ctx, decided, own)) ??
    atCall;
  if (!other) return false;
  emitOtherType(ctx, decided, own, other);
  return true;
}

/**
 * Reports a type that a generic instance isn't for, in a call that TypeScript takes. In
 * `put(numbers, "a", setSink())` it makes a `Sink<Set<string | number>, …>` of the instance, and that
 * goes for a set of numbers, as the parameters of methods are compared both ways. The instance is the
 * one for `Set<number>` though, and `setSink<number>()` is an error there. This finds what that would.
 */
export function reportOtherType(ctx: MacroContext, decided: DecidedCall): boolean {
  const { typeChecker: checker } = ctx;
  const { call, found, request } = decided;
  if (!found.instance.resolved.generic) return false;
  const own = typesOf(ctx, decided);
  const canGo = (a: ts.Type, b: ts.Type) => checker.isTypeAssignableTo(a, b);
  /** TypeScript adds a `null` to the type, and takes a wider one, as it does with a constant. */
  const isUnrelated = (type: ts.Type, given: ts.Type): boolean => {
    const said = checker.getNonNullableType(checker.getBaseTypeOfLiteralType(given));
    return !canGo(said, type) && !canGo(type, said);
  };
  const isAnother: IsOther = ({ type, isOpen }, said) => {
    if (!isOpen) return isUnrelated(type, said);
    let isAnother = false;
    matchTypeParameters(checker, type, said, (parameter, part) => {
      const bound = found.bound?.get(parameter);
      isAnother ||= !!part && !!bound && isUnrelated(bound, part);
    });
    return isAnother;
  };
  let other =
    otherArgument(ctx, decided, own, isAnother) ?? otherPlace(ctx, decided, own, isAnother);
  if (!other) {
    // So can a type argument.
    const said = request.wanted.map(({ type }) => type);
    const index = own.findIndex((has, i) => i > 0 && said[i] && isAnother(has, said[i], false));
    if (index > 0) other = { at: call, said: said[index]!, has: own[index].type };
  }
  if (!other) return false;
  const args: readonly ts.Expression[] = call.arguments ?? [];
  // An error of TypeScript's already.
  if (refusedArgument(checker, call, args.indexOf(other.at))) return false;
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
 * What a refused call has in the place of a type that TypeScript alone can work out, such as the
 * `Compare<A>` of the instance: at the argument that says it, or else at the call, whose place does.
 */
function otherOpenType(
  ctx: MacroContext,
  decided: DecidedCall,
  own: readonly OwnType[]
): OtherType | undefined {
  const argument = otherArgument(ctx, decided, own, ({ isOpen }) => !!isOpen);
  if (argument) return argument;
  const { call, request } = decided;
  const said = request.wanted.map(({ type }) => type);
  const index = own.findIndex(({ isOpen }, i) => isOpen && said[i]);
  return index < 0 ? undefined : { at: call, said: said[index]!, has: own[index].type };
}

/** Is there an instance in `call` that TypeScript doesn't take? */
export function isRefusedCall(checker: ts.TypeChecker, call: FillableCall): boolean {
  const args: readonly ts.Expression[] = call.arguments ?? [];
  return decidingArguments(call).some((a) => refusedArgument(checker, call, args.indexOf(a)));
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

/** Whether an argument is of another type than the instance has: `taken` by a function that it is. */
type IsOther = (own: OwnType, said: ts.Type, taken: boolean) => boolean;

/** Is it one that TypeScript wouldn't take in its place? */
const isOther =
  (checker: ts.TypeChecker): IsOther =>
  ({ type, isOpen }, said, taken) =>
    !isOpen &&
    !(taken ? checker.isTypeAssignableTo(type, said) : checker.isTypeAssignableTo(said, type));

/** The argument with another type than the instance has. */
function otherArgument(
  { typeChecker: checker }: MacroContext,
  { call, param, request }: DecidedCall,
  own: readonly OwnType[],
  isAnother: IsOther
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
        if (said && has && isAnother(has, said, !!taken)) other ??= { at, said, has: has.type };
      }
    );
    if (other) return other;
  }
  return undefined;
}

/** The place that the result goes to, if that has another type than the instance (`const n: number = …`). */
function otherPlace(
  { typeChecker: checker }: MacroContext,
  { call, param, request }: DecidedCall,
  own: readonly OwnType[],
  isAnother: IsOther
): OtherType | undefined {
  const place = checker.getContextualType(call);
  const result = checker.getSignatureFromDeclaration(param.parent)?.getReturnType();
  if (!place || !result) return undefined;
  let other: OtherType | undefined;
  matchTypeParameters(checker, result, place, (parameter, said, taken) => {
    const has = own[request.declared.indexOf(parameter)];
    if (said && has && isAnother(has, said, !!taken)) other ??= { at: call, said, has: has.type };
  });
  return other;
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
