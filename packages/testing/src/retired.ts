/**
 * `@mock` and `@testCases` are retired (TS9232, PEP-070 D2): the functions of
 * the same names do what they do. A fix writes the call after the declaration.
 */

import * as ts from "typescript";
import {
  addStatementAfterEdit,
  decoratorCallee,
  isDecoratorCallable,
  isJSDocTagDecorator,
  isProgramFile,
  isSyntheticNode,
  printFixNode,
  removeDecoratorEdit,
  reportRetiredForm,
  type DiagnosticFix,
  type MacroContext,
} from "@typesugar/core";
import { constStatement } from "./codegen.js";

const f = ts.factory;

/** Report `@mock` on `type`, which makes the const `name`. */
export function reportMockDecorator(
  ctx: MacroContext,
  decorator: ts.Decorator,
  type: ts.InterfaceDeclaration | ts.ClassDeclaration,
  name: string
): void {
  if (isSyntheticNode(decorator)) return;
  // One mock stands for every instantiation of a generic type.
  const typeArguments = type.typeParameters?.map(() =>
    f.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword)
  );
  const mocked = f.createTypeReferenceNode(type.name!.text, typeArguments);
  const call = f.createCallExpression(decoratorCallee(decorator), [mocked], undefined);
  const statement = constStatement(f, name, call);
  const written = printFixNode(statement, ctx.sourceFile);
  reportRetiredForm(ctx, decorator, {
    form: "`@mock`",
    instead: `write \`${written}\``,
    help: `Delete \`@mock\`, and write \`${written}\` where the mock is used.`,
    fix: callAfterFix(ctx, decorator, statement, !typeArguments),
  });
}

/** Report `@testCases(cases)` on `test`. */
export function reportTestCasesDecorator(
  ctx: MacroContext,
  decorator: ts.Decorator,
  test: ts.FunctionDeclaration,
  cases: ts.ArrayLiteralExpression
): void {
  if (isSyntheticNode(decorator)) return;
  reportRetiredForm(ctx, decorator, {
    form: "`@testCases`",
    instead: `write \`testCases(${test.name?.text ?? "test"}, [[…], […]])\` after the function`,
    help:
      "Each case lists the function's arguments, in the order of its parameters. " +
      "The values are computed when the file loads, not inside each test.",
    fix: testCasesFix(ctx, decorator, test, cases),
  });
}

function testCasesFix(
  ctx: MacroContext,
  decorator: ts.Decorator,
  test: ts.FunctionDeclaration,
  { elements }: ts.ArrayLiteralExpression
): DiagnosticFix | undefined {
  if (!test.name) return undefined;
  const names = test.parameters.map((p) =>
    ts.isIdentifier(p.name) && !p.dotDotDotToken ? p.name.text : undefined
  );
  const cases = elements.map((c) => argumentsOf(c, names));
  if (cases.length === 0 || !cases.every((c) => c !== undefined)) return undefined;

  const lists = cases.map((c) => f.createArrayLiteralExpression(c));
  const statement = f.createExpressionStatement(
    f.createCallExpression(decoratorCallee(decorator), undefined, [
      f.createIdentifier(test.name.text),
      f.createArrayLiteralExpression(lists, true),
    ])
  );
  const isSafe =
    isProgramFile(ctx) &&
    !isSyntheticNode(test) &&
    returnsNothing(ctx.typeChecker, test) &&
    !isOverloaded(ctx.typeChecker, test) &&
    // The titles list the values in the order of the parameters.
    elements.every((c, i) => isInOrder(c as ts.ObjectLiteralExpression, cases[i])) &&
    cases.every((c) => c.every((value, i) => isSameThere(ctx, value, test.parameters[i])));
  return callAfterFix(ctx, decorator, statement, isSafe);
}

/** The values of a case, `{ a: 1, b }`, for the parameters `names`; undefined unless it has just those. */
function argumentsOf(
  testCase: ts.Expression,
  names: ReadonlyArray<string | undefined>
): ts.Expression[] | undefined {
  if (!ts.isObjectLiteralExpression(testCase)) return undefined;
  const values = names.map((name) => {
    const property = testCase.properties.find(
      (p) => p.name && ts.isIdentifier(p.name) && p.name.text === name
    );
    return property && valueOf(property);
  });
  const isComplete = values.every((v) => v !== undefined);
  return isComplete && values.length === testCase.properties.length ? values : undefined;
}

function valueOf(property: ts.ObjectLiteralElementLike): ts.Expression | undefined {
  if (ts.isShorthandPropertyAssignment(property)) return property.name;
  return ts.isPropertyAssignment(property) ? property.initializer : undefined;
}

const isInOrder = (testCase: ts.ObjectLiteralExpression, values: readonly ts.Expression[]) =>
  testCase.properties.every((p, i) => valueOf(p) === values[i]);

/** Is `value` the same when the file loads, in a list, and is it of the parameter's type? */
function isSameThere(
  { sourceFile, typeChecker }: MacroContext,
  value: ts.Expression,
  parameter: ts.ParameterDeclaration
): boolean {
  return (
    isLiteral(value) &&
    // A call that passes `undefined` gets the default.
    !(parameter.initializer && value.getText(sourceFile) === "undefined") &&
    // A title shows the value as it is written.
    printFixNode(value, sourceFile) === value.getText(sourceFile) &&
    typeChecker.isTypeAssignableTo(
      typeChecker.getTypeAtLocation(value),
      typeChecker.getTypeAtLocation(parameter)
    )
  );
}

function isLiteral(value: ts.Expression): boolean {
  if (ts.isPrefixUnaryExpression(value)) return isLiteral(value.operand);
  if (ts.isArrayLiteralExpression(value)) return value.elements.every(isLiteral);
  if (ts.isObjectLiteralExpression(value)) {
    return value.properties.every(
      (p) =>
        ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && isLiteral(p.initializer)
    );
  }
  return (
    ts.isLiteralExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(value) && value.text === "undefined")
  );
}

/** Does `test` return `void`, or a promise of it? The call fails a test that returns `false`. */
function returnsNothing(checker: ts.TypeChecker, test: ts.FunctionDeclaration): boolean {
  const signature = checker.getSignatureFromDeclaration(test);
  const returned = signature && checker.getAwaitedType(signature.getReturnType());
  return returned !== undefined && (returned.flags & ts.TypeFlags.Void) !== 0;
}

/** Has `test` signatures without a body? The call checks the cases against one of them. */
function isOverloaded(checker: ts.TypeChecker, test: ts.FunctionDeclaration): boolean {
  const symbol = checker.getSymbolAtLocation(test.name!);
  return (symbol?.declarations ?? []).filter(ts.isFunctionDeclaration).length > 1;
}

/** Deletes `decorator`, and adds `statement` after what it is on. None for a tag. */
function callAfterFix(
  { sourceFile: sf, typeChecker }: MacroContext,
  decorator: ts.Decorator,
  statement: ts.Statement,
  isSafe: boolean
): DiagnosticFix | undefined {
  const removal = isJSDocTagDecorator(decorator) ? undefined : removeDecoratorEdit(sf, decorator);
  if (!removal) return undefined;
  return {
    id: "decorator-to-call",
    description: `Write ${printFixNode(decoratorCallee(decorator), sf)}(…) after the declaration`,
    preferred: true,
    safe: isSafe && isDecoratorCallable(typeChecker, decorator),
    edits: [removal, addStatementAfterEdit(sf, decorator.parent, statement)],
  };
}
