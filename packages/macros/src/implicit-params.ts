/**
 * How a call's arguments line up with a function's `= implicit()` parameters.
 * Apart from implicits.ts (the macro), which resolves instances, so that code
 * the resolver depends on can ask.
 */

import * as ts from "typescript";
import { isSyntheticNode, type MacroContext, skipErasures } from "@typesugar/core";
import { addedInstances } from "./added-instances.js";
import { mayTakeImplicits } from "./implicit-files.js";
import { isImplicitParameter, nameOf } from "./implicit-names.js";

/** A call whose `= implicit()` parameters are filled in. */
export type FillableCall = ts.CallExpression | ts.NewExpression;

export function isFillableCall(node: ts.Node): node is FillableCall {
  return ts.isCallExpression(node) || ts.isNewExpression(node);
}

/** Is `decl` the signature in a comment of a JavaScript file: `function(string): number`, `@callback`? */
export function isInComment(decl: ts.SignatureDeclaration): boolean {
  return ts.isJSDocFunctionType(decl) || ts.isJSDocSignature(decl);
}

/**
 * The parameters a call's arguments line up with: the declared parameters
 * without a leading `this` parameter, which is a type annotation and takes no
 * argument (`function f(this: T, x: A)` is called as `f(x)`). None for a
 * signature in a JavaScript file's comment (`function(string): number`,
 * `@callback`, `@overload`): calls fill none of its parameters in, and they may
 * have no names.
 */
export function valueParameters(decl: ts.SignatureDeclaration): readonly ts.ParameterDeclaration[] {
  if (isInComment(decl)) return [];
  const first = decl.parameters[0];
  return first && ts.isIdentifier(first.name) && first.name.escapedText === "this"
    ? decl.parameters.slice(1)
    : decl.parameters;
}

/** The name of the function that `call` calls: `nodeList`, or that of `graphs.nodeList`. */
export function calledFunctionName(call: FillableCall): ts.Identifier | undefined {
  const callee = skipErasures(call.expression);
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
  return ts.isIdentifier(name) ? name : undefined;
}

/** The arguments of `call` without the instances that typesugar wrote. */
export function writtenArguments(call: FillableCall): readonly ts.Expression[] {
  const args = call.arguments ?? [];
  const source = ts.getParseTreeNode(call) as FillableCall | undefined;
  const file = source?.getSourceFile();
  const name = file && calledFunctionName(source!);
  return args.slice(0, args.length - (name ? addedInstances(file, name) : 0));
}

/**
 * What `value` is put together from where it is written: `f` and `1` in `{ on: f, at: 1 }`. Each gets
 * its type from the place of `value`, as `value` does. Undefined for one that isn't.
 */
export function writtenParts(value: ts.Node): readonly ts.Node[] | undefined {
  if (ts.isObjectLiteralExpression(value)) return value.properties;
  if (ts.isPropertyAssignment(value)) return [value.initializer];
  if (ts.isArrayLiteralExpression(value)) return value.elements;
  if (ts.isConditionalExpression(value)) return [value.whenTrue, value.whenFalse];
  if (ts.isParenthesizedExpression(value) || ts.isSpreadAssignment(value)) {
    return [value.expression];
  }
  return undefined;
}

/** Those that {@link writtenArguments} leaves out. */
export function decidingArguments(call: FillableCall): readonly ts.Expression[] {
  return (call.arguments ?? []).slice(writtenArguments(call).length);
}

/**
 * For `f.call(thisArg, ...args)`, the declaration of `f`. The checker resolves
 * such a call to `Function.prototype.call`, whose declaration has no
 * `= implicit()` parameters, so without this `f`'s stay unfilled. Only an `f`
 * with one call signature, called through the standard library's `call` (not
 * an object's own `call` method), and with no spread arguments. Throws where
 * the checker does.
 */
export function implicitCallTarget(
  { typeChecker, program }: Pick<MacroContext, "typeChecker" | "program">,
  callExpr: FillableCall
): ts.SignatureDeclaration | undefined {
  const callee = callExpr.expression;
  if (!ts.isCallExpression(callExpr) || !ts.isPropertyAccessExpression(callee)) return undefined;
  if (callee.name.text !== "call") return undefined;
  if (isSyntheticNode(callee) || callExpr.arguments.some(ts.isSpreadElement)) return undefined;
  const signatures = typeChecker.getTypeAtLocation(callee.expression).getCallSignatures();
  if (signatures.length !== 1) return undefined;
  const target = signatures[0].getDeclaration() as ts.SignatureDeclaration | undefined;
  if (!target?.parameters) return undefined;
  const call = typeChecker.getSymbolAtLocation(callee.name)?.declarations?.[0];
  if (!call || !program.isSourceFileDefaultLibrary(call.getSourceFile())) return undefined;
  return target;
}

/**
 * What `call` calls (`sortWith()`, `new Sorter()`), when it leaves an implicit parameter unfilled:
 * the transformer adds the argument at the call, so a copy of the call would have none.
 */
export function unfilledImplicitCallee(
  host: Pick<MacroContext, "typeChecker" | "program">,
  call: FillableCall
): string | undefined {
  const checker = host.typeChecker;
  const through = implicitCallTarget(host, call);
  const signature = through ? undefined : checker.getResolvedSignature(call);
  if (signature && !mayTakeImplicits(host.program, signature)) return undefined;
  const decl = through ?? (signature?.getDeclaration() as ts.SignatureDeclaration | undefined);
  if (!decl?.parameters) return undefined;
  const { count: filled } = filledArguments(checker, writtenArguments(call));
  // `f.call(thisArg, x)` fills f's first parameter with its second argument.
  if (!firstImplicitFrom(checker, decl, through ? Math.max(filled - 1, 0) : filled))
    return undefined;
  const callee = through
    ? (call.expression as ts.PropertyAccessExpression).expression
    : call.expression;
  const name = nameOf(callee);
  return name ? `${ts.isNewExpression(call) ? "new " : ""}${name.text}()` : "a function";
}

/** Can `e` be written twice: a variable, `this`, or a property of one that isn't a getter? */
function isSameEachTime(checker: ts.TypeChecker, e: ts.Expression): boolean {
  if (isSyntheticNode(e)) return false;
  if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return true;
  if (!ts.isPropertyAccessExpression(e) || e.questionDotToken) return false;
  const property = checker.getSymbolAtLocation(e.name);
  return (
    property !== undefined &&
    !(property.flags & ts.SymbolFlags.Accessor) &&
    isSameEachTime(checker, e.expression)
  );
}

/**
 * `args` with each spread of a tuple variable, or a property that holds one,
 * written out: `f(args[0], args[1])` for `f(...args)`. An element the tuple doesn't have is `undefined`, which
 * takes the parameter's default as a missing argument does. Undefined when a
 * spread is anything else: its elements can't be named without running it twice.
 */
export function spreadWrittenOut(
  { typeChecker, factory }: Pick<MacroContext, "typeChecker" | "factory">,
  args: readonly ts.Expression[]
): ts.Expression[] | undefined {
  const out: ts.Expression[] = [];
  for (const arg of args) {
    if (!ts.isSpreadElement(arg)) {
      out.push(arg);
      continue;
    }
    const { expression } = arg;
    if (!isSameEachTime(typeChecker, expression)) return undefined;
    const type = typeChecker.getTypeAtLocation(expression);
    if (!typeChecker.isTupleType(type)) return undefined;
    const tuple = (type as ts.TypeReference).target as ts.TupleType;
    if (tuple.hasRestElement) return undefined;
    for (let i = 0; i < tuple.fixedLength; i++) {
      out.push(factory.createElementAccessExpression(expression, i));
    }
  }
  return out;
}

/** Has a function-like declaration any parameters that calls fill in? */
export function hasImplicitParams(
  decl: ts.SignatureDeclaration,
  checker?: ts.TypeChecker
): boolean {
  return valueParameters(decl).some((param) => isImplicitParameter(param, checker));
}

/** Can a call leave out the parameter that `d` declares, with nothing to fill it in? */
export function canBeLeftOut(checker: ts.TypeChecker, d: ts.Declaration): boolean {
  if (ts.isJSDocParameterTag(d)) {
    const type = d.typeExpression?.type;
    return d.isBracketed || (!!type && ts.isJSDocOptionalType(type)) || isRest(d);
  }
  if (!ts.isParameter(d)) return false;
  return (isRest(d) || checker.isOptionalParameter(d)) && !isImplicitParameter(d, checker);
}

/** Does `d` declare a rest parameter: `...r: T[]`, or `...T` in a comment? */
function isRest(d: ts.Declaration): boolean {
  if (!ts.isParameter(d) && !ts.isJSDocParameterTag(d)) return false;
  const type = ts.isParameter(d) ? d.type : d.typeExpression?.type;
  return (ts.isParameter(d) && !!d.dotDotDotToken) || (!!type && ts.isJSDocVariadicType(type));
}

/** Has the function with `signature` any? */
export function takesInstance(
  { program, typeChecker }: Pick<MacroContext, "program" | "typeChecker">,
  signature: ts.Signature
): boolean {
  if (!mayTakeImplicits(program, signature)) return false;
  const decl = signature.getDeclaration() as ts.SignatureDeclaration | undefined;
  return !!decl?.parameters && hasImplicitParams(decl, typeChecker);
}

/**
 * The first implicit parameter that a call of a function with `signature` leaves for typesugar to
 * fill, where its first `before` arguments aren't in `call` (`same(p, q)` for
 * `p.same(q)`).
 */
export function implicitLeft(
  checker: ts.TypeChecker,
  signature: ts.Signature,
  before: number,
  call: ts.CallExpression
): ts.ParameterDeclaration | undefined {
  const decl = signature.getDeclaration() as ts.SignatureDeclaration | undefined;
  if (!decl?.parameters) return undefined;
  const filled = filledArguments(checker, call.arguments).count;
  return firstImplicitFrom(checker, decl, before + filled);
}

/** The first implicit parameter of `decl` that a call leaves out, which fills `filled`. */
function firstImplicitFrom(
  checker: ts.TypeChecker,
  decl: ts.SignatureDeclaration,
  filled: number
): ts.ParameterDeclaration | undefined {
  return valueParameters(decl)
    .slice(filled)
    .find((parameter) => isImplicitParameter(parameter, checker));
}

/**
 * How many leading parameters a call's arguments are sure to fill, and
 * whether they fill no more than that. A spread argument (`f(...args)`) fills
 * as many as its tuple type's required elements, not one: TypeScript only
 * accepts a spread into non-rest parameters when it is a tuple. An argument
 * after one with optional elements fills the parameter TypeScript checks it
 * against, which is the one after all of them. A spread of anything else (an
 * array into a rest parameter) ends the count, so later parameters count as
 * unfilled: the cautious answer, which keeps dictionary passing.
 */
export function filledArguments(
  checker: ts.TypeChecker,
  args: readonly ts.Expression[]
): { count: number; exact: boolean } {
  let count = 0;
  let most = 0;
  for (const arg of args) {
    if (!ts.isSpreadElement(arg)) {
      count = ++most;
      continue;
    }
    if (isSyntheticNode(arg.expression)) return { count, exact: false };
    const type = checker.getTypeAtLocation(arg.expression);
    if (!checker.isTupleType(type)) return { count, exact: false };
    const tuple = (type as ts.TypeReference).target as ts.TupleType;
    if (count === most) count += tuple.minLength;
    most += tuple.fixedLength;
    if (tuple.hasRestElement) return { count, exact: false };
  }
  return { count, exact: count === most };
}
