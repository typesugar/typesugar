/**
 * Errors of the expansion about an instance that the macros took for another type.
 *
 * The macros run before a derive has made anything. To them `V(1)` is `any`, `pick(V(1))` is what the
 * first overload of `pick` gives, and they choose an instance by that. In the source with the derived
 * code TypeScript has the real types, so two questions tell such an error:
 *
 * 1. Has what the macros chose the instance by another type there than they saw?
 * 2. Did TypeScript check the call there, so did it find the function that the macros call? It doesn't
 *    know a derived method, nor which one `extend(x)` or `summon<Eq<V>>()` stands for. Then only the
 *    expansion tells of a wrong argument.
 *
 * An error about a type that the expansion lost is none of these: what a comprehension gives is an
 * `Either<unknown, number>` in it, for an `Either<string, number>`.
 */

import * as ts from "typescript";
import {
  decidingArguments,
  getOperatorString,
  hasTypeclassTag,
  operatorTypeclassesIn,
} from "@typesugar/macros";
import {
  type CheckWithDerivedCodeResult,
  withInstanceAdvice,
  withOperatorAdvice,
} from "@typesugar/transformer-core";
import { deepestNodeAt, isCallee, subjectsOf, widestNodeAt } from "./tree-places.js";

type Call = ts.CallExpression | ts.NewExpression;
type Operation = ts.BinaryExpression | ts.PrefixUnaryExpression;

/** TypeScript's errors about what a call is given: of an argument, or of a part of an object literal. */
const OF_ARGUMENT = new Set([2322, 2345, 2353, 2375, 2379, 2559, 2560, 2561, 2739, 2740, 2741]);
/** TypeScript's "Expected {0} arguments, but got {1}." and "Expected at least …". */
const OF_ARGUMENT_COUNT = new Set([2554, 2555]);

/** An error about what a call is given in the expansion. */
interface AboutArgument extends ts.Diagnostic {
  /** The function that is called there ({@link functionCalled}). */
  readonly called: string | undefined;
  /** The type that the argument has there. Undefined: the error is about how many there are. */
  readonly argumentType: string | undefined;
  /** The argument's place in the call. */
  readonly index: number | undefined;
}

const isAboutArgument = (d: ts.Diagnostic): d is AboutArgument => "argumentType" in d;

/** The type of `node` as TypeScript writes it: a type of one program is never one of another. */
function typeText(checker: ts.TypeChecker, node: ts.Node): string {
  const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType;
  const type = checker.getTypeAtLocation(node);
  // What follows `x?.` only runs with an `x` that is there.
  const { parent } = node;
  const isThere = ts.isOptionalChain(parent) && parent.expression === node;
  return checker.typeToString(isThere ? checker.getNonNullableType(type) : type, undefined, flags);
}

/**
 * The function that TypeScript found for `call`, by the file and the names it is declared in: a
 * declaration of one program is never one of another. Undefined where it found none.
 */
function functionCalled(checker: ts.TypeChecker, call: Call): string | undefined {
  const decl = checker.getResolvedSignature(call)?.declaration;
  if (!decl) return undefined;
  const names: string[] = [];
  for (let node: ts.Node = decl; !ts.isSourceFile(node); node = node.parent) {
    const name = ts.getNameOfDeclaration(node as ts.Declaration);
    if (name) names.unshift(name.getText());
  }
  return [decl.getSourceFile().fileName, ...names].join("\0");
}

/** An operator that a typeclass can have. */
function isOperation(node: ts.Node): node is Operation {
  return ts.isBinaryExpression(node)
    ? getOperatorString(node.operatorToken.kind) !== undefined
    : ts.isPrefixUnaryExpression(node);
}

/** The call that has `node` in its arguments, and the argument. */
function givenIn(node: ts.Node): { call: Call; argument: ts.Node } | undefined {
  for (let n = node; n.parent && !ts.isStatement(n); n = n.parent) {
    if (ts.isCallOrNewExpression(n.parent) && n.parent.expression !== n) {
      return { call: n.parent, argument: n };
    }
  }
  return undefined;
}

/** `d` of the expansion, with what {@link adviseOnWrongInstance} has to know from there. */
export function withArgumentType(d: ts.Diagnostic, checker: ts.TypeChecker): ts.Diagnostic {
  const { file, start, length = 0, code } = d;
  const isOfCount = OF_ARGUMENT_COUNT.has(code);
  if (!(isOfCount || OF_ARGUMENT.has(code)) || !file || start === undefined) return d;
  const node = widestNodeAt(file, start, start + length);
  // Of too few, TypeScript says it at the function's name.
  const callee = isOfCount ? ts.findAncestor(node, isCallee) : undefined;
  const isOfTooFew = callee?.end === node.end;
  const given = isOfTooFew ? undefined : givenIn(node);
  const call = isOfTooFew ? ts.findAncestor(callee, ts.isCallOrNewExpression) : given?.call;
  if (!call) return d;
  const argument = isOfCount ? undefined : given?.argument;
  const about: AboutArgument = {
    ...d,
    called: functionCalled(checker, call),
    argumentType: argument && typeText(checker, argument),
    index: argument && call.arguments?.indexOf(argument as ts.Expression),
  };
  return about;
}

type PlaceOf = CheckWithDerivedCodeResult["placeOf"];

/** `node` of the source in the program with the derived code. In an expression, that can be longer. */
function withDerivedCode<N extends ts.Expression>(node: N, placeOf: PlaceOf) {
  const file = node.getSourceFile();
  const { file: sf, start: from, program } = placeOf(file, node.getStart(file))!;
  const to = placeOf(file, node.end)!.start;
  let same = deepestNodeAt(sf, from);
  while (same.end < to) same = same.parent;
  return { node: same as N, program, checker: program.getTypeChecker() };
}

/**
 * Is `d` of the expansion, at its place in the source, about an instance that typesugar wrote into
 * the call there too? The source check has that one with all its types, and says what is wrong with
 * it, at another place.
 */
export function isAboutWrittenInstance(d: ts.Diagnostic, placeOf: PlaceOf): boolean {
  const { file, start } = d;
  if (!file || start === undefined || !placeOf(file, start) || !isAboutArgument(d)) return false;
  const { called, index = -1 } = d;
  for (let n = deepestNodeAt(file, start); n.parent && !ts.isStatement(n); n = n.parent) {
    if (!ts.isCallOrNewExpression(n)) continue;
    const written = n.arguments?.[index];
    if (!written || !decidingArguments(n).includes(written)) continue;
    const { node: call, checker } = withDerivedCode(n, placeOf);
    const { flags } = checker.getTypeAtLocation(call.arguments![index]);
    // In the place of an instance that wasn't found yet.
    if (flags & ts.TypeFlags.Undefined) continue;
    if (functionCalled(checker, call) === called) return true;
  }
  return false;
}

/**
 * `d`, at its place in the source, if it is about an instance of another type or about a call that
 * only the expansion checks: with what to write in the first case.
 */
export function adviseOnWrongInstance(
  d: ts.Diagnostic,
  isGenerated: boolean,
  source: ts.TypeChecker,
  { placeOf, diagnostics }: Pick<CheckWithDerivedCodeResult, "diagnostics" | "placeOf">
): ts.Diagnostic | undefined {
  const { file, start } = d;
  if (!file || start === undefined || !placeOf(file, start)) return undefined;

  const derived = <N extends ts.Expression>(node: N) => withDerivedCode(node, placeOf);
  /** Did the macros see another type for `value`, or for what it is read from? */
  const sawAnother = (
    value: ts.Expression,
    counts: (value: ts.Expression) => boolean = () => true
  ): boolean => {
    const { node, checker } = derived(value);
    if (typeText(checker, node) !== typeText(source, value) && counts(value)) return true;
    const isFrom =
      ts.isPropertyAccessExpression(value) ||
      ts.isElementAccessExpression(value) ||
      ts.isCallExpression(value);
    return isFrom && sawAnother(value.expression, counts);
  };
  /** An instance, or a method of one, by the interface it is declared in. */
  const isInstance = (value: ts.Expression): boolean => {
    const { node, checker } = derived(value);
    const { declarations = [] } = checker.getTypeAtLocation(node).getSymbol() ?? {};
    return declarations.some((of) => ts.findAncestor(of, hasTypeclassTag));
  };
  const startsHere = (n: ts.Node): boolean => n.getStart(file) === start;

  const node = deepestNodeAt(file, start);
  for (let n = node; startsHere(n) && !ts.isSourceFile(n); n = n.parent) {
    if (subjectsOf(n).some((value) => ts.isExpression(value) && sawAnother(value, isInstance))) {
      return withInstanceAdvice(d);
    }
  }
  if (!isAboutArgument(d)) return undefined;

  /** With annotated operands, would the macros have an error for it, as for `a + W(2)`? */
  const isWrongAnyway = (operation: Operation): boolean => {
    const { node, program } = derived(operation);
    return operatorTypeclassesIn(program, node.getSourceFile())?.(node)?.isCall === false;
  };
  const { called, argumentType } = d;
  /** Is it the argument? Not one of a type that got lost. */
  const isArgumentOfError = (n: ts.Expression): boolean => {
    const { node, checker } = derived(n);
    return typeText(checker, node) === argumentType;
  };
  for (let n = node; n.parent && !ts.isStatement(n); n = n.parent) {
    const { parent } = n;
    if (isOperation(parent)) {
      const operands = ts.isBinaryExpression(parent)
        ? [parent.left, parent.right]
        : [parent.operand];
      // It can be about the other one, at the operator's place: the macros put them in variables first.
      if (!operands.some(isArgumentOfError)) continue;
      // TypeScript can say it of the operator.
      const at = parent.getStart(file);
      if (diagnostics.some((r) => r.start === at && r.file?.fileName === file.fileName)) continue;
      const isMendable = operands.some((o) => sawAnother(o)) && !isWrongAnyway(parent);
      return isMendable ? withOperatorAdvice(d) : d;
    }
    const isReceiver = ts.isPropertyAccessExpression(parent) && parent.expression === n;
    const call = isReceiver && isCallee(parent) ? parent.parent : parent;
    if (!ts.isCallOrNewExpression(call) || !ts.isExpression(n)) continue;
    const isArgument = parent === call && call.expression !== n;
    if (
      argumentType === undefined ||
      isArgumentOfError(n) ||
      (isGenerated && call.expression === n)
    ) {
      const now = derived(call);
      const known = functionCalled(now.checker, now.node);
      // `extend`, or a function with an `= implicit()` parameter: the macros chose by the arguments.
      const chosenBy = [call.expression, ...((known && call.arguments) || [])];
      if (chosenBy.some((value) => sawAnother(value))) return withInstanceAdvice(d);
      if (known !== called) return d;
    }
    if (isArgument) return undefined;
  }
  return undefined;
}
