/**
 * Errors of the expansion about an instance that the macros took for another type.
 *
 * The macros run before a derive has made anything. To them `V(1)` is `any`, `pick(V(1))` is what the
 * first overload of `pick` gives, and they choose an instance by that. In the source with the derived
 * code TypeScript has the real types, so two questions tell such an error:
 *
 * 1. Has what the macros chose the instance by another type there than they saw?
 * 2. Did TypeScript check the call there at all? It doesn't know a derived method, nor which one
 *    `extend(x)` or `summon<Eq<V>>()` stands for. Then only the expansion tells of a wrong argument.
 *
 * An error about a type that the expansion lost is none of these: what a comprehension gives is an
 * `Either<unknown, number>` in it, for an `Either<string, number>`.
 */

import * as ts from "typescript";
import { hasTypeclassTag } from "@typesugar/macros";
import {
  type CheckWithDerivedCodeResult,
  withInstanceAdvice,
  withOperatorAdvice,
} from "@typesugar/transformer-core";
import { deepestNodeAt, isCallee, subjectsOf, widestNodeAt } from "./tree-places.js";

type Call = ts.CallExpression | ts.NewExpression;

/** TypeScript's errors about what a call is given: of an argument, or of a part of an object literal. */
const OF_ARGUMENT = new Set([2322, 2345, 2353, 2561, 2739, 2740, 2741]);
/** TypeScript's "Expected {0} arguments, but got {1}." and "Expected at least …". */
const OF_ARGUMENT_COUNT = new Set([2554, 2555]);

/** An error about what a call is given in the expansion. */
interface AboutArgument extends ts.Diagnostic {
  /** The function that is called there ({@link functionCalled}). */
  readonly called: string | undefined;
  /** The type that the argument has there. Without one, the error is about how many there are. */
  readonly argumentType?: string;
}

const isAboutArgument = (d: ts.Diagnostic): d is AboutArgument => "called" in d;

/** As TypeScript writes it: a type of one program is never one of another. */
function typeText(checker: ts.TypeChecker, node: ts.Node): string {
  const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseFullyQualifiedType;
  const type = checker.getTypeAtLocation(node);
  // After `x?.`, it isn't `undefined`.
  const { parent } = node;
  const isSure = ts.isOptionalChain(parent) && parent.expression === node;
  return checker.typeToString(isSure ? checker.getNonNullableType(type) : type, undefined, flags);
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
  const argumentType = isOfCount || !given ? undefined : typeText(checker, given.argument);
  const about: AboutArgument = { ...d, called: functionCalled(checker, call), argumentType };
  return about;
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

  /** `node` of the source in the program with the derived code. */
  const derived = <N extends ts.Node>(
    node: N
  ): { node: N; checker: ts.TypeChecker } | undefined => {
    const place = placeOf(file, node.getStart(file))!;
    let same = deepestNodeAt(place.file, place.start);
    while (same.kind !== node.kind || same.getText(place.file) !== node.getText(file)) {
      if (!same.parent || ts.isStatement(same)) return undefined;
      same = same.parent;
    }
    return { node: same as N, checker: place.checker };
  };
  const typeOf = (node: ts.Node): string | undefined => {
    const now = derived(node);
    return now && typeText(now.checker, now.node);
  };
  /** Did the macros see another type for `value`, or for what it is read from? */
  const sawAnother = (
    value: ts.Node,
    counts: (value: ts.Node) => boolean = () => true
  ): boolean => {
    const type = typeOf(value);
    if (type !== undefined && type !== typeText(source, value) && counts(value)) return true;
    const isFrom =
      ts.isPropertyAccessExpression(value) ||
      ts.isElementAccessExpression(value) ||
      ts.isCallExpression(value);
    return isFrom && sawAnother(value.expression, counts);
  };
  /** An instance, or a method of one, by the interface it is declared in. */
  const isInstance = (value: ts.Node): boolean => {
    const { node, checker } = derived(value)!;
    const { declarations = [] } = checker.getTypeAtLocation(node).getSymbol() ?? {};
    return declarations.some((of) => ts.findAncestor(of, hasTypeclassTag));
  };
  const startsHere = (n: ts.Node): boolean => n.getStart(file) === start;

  const node = deepestNodeAt(file, start);
  for (let n = node; startsHere(n) && !ts.isSourceFile(n); n = n.parent) {
    if ([n, ...subjectsOf(n)].some((value) => sawAnother(value, isInstance))) {
      return withInstanceAdvice(d);
    }
  }
  if (!isAboutArgument(d)) return undefined;

  const { called, argumentType } = d;
  for (let n = node; n.parent && !ts.isStatement(n); n = n.parent) {
    const { parent } = n;
    if (ts.isBinaryExpression(parent) || ts.isPrefixUnaryExpression(parent)) {
      // It can be about the other one, at the operator's place: the macros put them in variables first.
      const operands = ts.isBinaryExpression(parent) ? [parent.left, parent.right] : [n];
      if (!startsHere(skipParentheses(n)) || !operands.some((o) => typeOf(o) === argumentType)) {
        continue;
      }
      // With an annotation too, it would have that error.
      const at = parent.getStart(file);
      if (diagnostics.some((r) => r.start === at && r.file?.fileName === file.fileName)) continue;
      if (operands.some((o) => sawAnother(o))) return withOperatorAdvice(d);
      continue;
    }
    const isReceiver = ts.isPropertyAccessExpression(parent) && parent.expression === n;
    const call = isReceiver && isCallee(parent) ? parent.parent : parent;
    if (!ts.isCallOrNewExpression(call)) continue;
    const isArgument = parent === call && call.expression !== n;
    if (
      argumentType === undefined ||
      typeOf(n) === argumentType ||
      (isGenerated && call.expression === n)
    ) {
      const now = derived(call);
      if (!now) return undefined;
      const known = functionCalled(now.checker, now.node);
      // One that TypeScript knows took the arguments: the macros chose by them too.
      const chosenBy = [call.expression, ...((known && call.arguments) || [])];
      if (chosenBy.some((value) => sawAnother(value))) return withInstanceAdvice(d);
      if (known !== called) return d;
    }
    if (isArgument) return undefined;
  }
  return undefined;
}

function skipParentheses(node: ts.Node): ts.Node {
  return ts.isParenthesizedExpression(node) ? skipParentheses(node.expression) : node;
}
