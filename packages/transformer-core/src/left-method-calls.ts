/**
 * Calls of extensions that the expansion left as methods: `list.length.plus(1)`, where `list` is what
 * a comprehension gives and so had no type yet when the macros ran. The value has no such method, so
 * the call throws. For most extensions TypeScript says it (TS2339) when it checks the expansion.
 *
 * It doesn't for an extension that is declared on a built-in type as well: `@typesugar/std` has
 * `declare global { interface Number { clamp(...): number } }`, so that `(150).clamp(0, 100)`
 * type-checks as written. Those are found here ({@link leftGlobalCalls}), and so are operators on a
 * value that had no type yet ({@link leftOperators}).
 */

import * as ts from "typescript";
import {
  acceptsArgumentCount,
  forEachDescendant,
  isInOptedOutScope,
  isProjectSource,
  isUnchecked,
  rewrittenArgumentCount,
  skipWrappers,
} from "@typesugar/core";
import {
  findImportedExtensionMatches,
  findLocalExtensionMatches,
  hasExtensionNamed,
  isGlobalAugmentationStub,
  operatorActivation,
  operatorRewritesIn,
} from "@typesugar/macros";

/** TypeScript's "Property '{0}' does not exist on type '{1}'." */
const NO_SUCH_PROPERTY = 2339;

/** TypeScript's "Operator '{0}' cannot be applied to types '{1}' and '{2}'." */
const OPERATOR_CANNOT_BE_APPLIED = 2365;

/** TypeScript's errors about a value that a method is called on and that may be missing or anything. */
export const NO_SURE_VALUE: ReadonlySet<number> = new Set([
  2531, 2532, 2533, 2571, 18046, 18047, 18048, 18049,
]);

/** An error about a call of an extension that is left as a method. */
export interface LeftAsMethod extends ts.Diagnostic {
  readonly leftAsMethod: true;
}

const TYPE_COMES_LATER = "the value's type is known only once the code before it has been expanded";

/** `d`, about a call of the extension `name` that is left as a method, with what to write. */
export function leftAsMethod(d: ts.Diagnostic, name: string): LeftAsMethod {
  const advice =
    `typesugar didn't call the extension '${name}' here: ${TYPE_COMES_LATER}. Call it as a ` +
    `function, or give the value a type annotation.`;
  return { ...withAdvice(d, advice), leftAsMethod: true };
}

/**
 * An error for each operator of `written.file` that has an instance only with the types of `derived`:
 * the same file with what the derives make in it, which the macros don't have. They left `V(1) + V(2)`
 * and `V(1) < V(2)` as they are, and TypeScript says nothing of the second.
 */
export function leftOperators(
  written: { readonly program: ts.Program; readonly file: ts.SourceFile },
  derived: {
    readonly program: ts.Program;
    readonly file: ts.SourceFile;
    /** Is `node` in the file as written too? */
    readonly isWritten: (node: ts.Node) => boolean;
  }
): ts.Diagnostic[] {
  const { file } = written;
  const hasInstance = operatorRewritesIn(derived.program, derived.file);
  if (!hasInstance || isUnchecked(file)) return [];
  const isRewritten = operatorRewritesIn(written.program, file);
  const operationsIn = (from: ts.SourceFile): ts.BinaryExpression[] => {
    const found: ts.BinaryExpression[] = [];
    forEachDescendant(from, (n) => void (ts.isBinaryExpression(n) && found.push(n)));
    return found;
  };
  const operations = operationsIn(file);
  const typed = operationsIn(derived.file).filter(derived.isWritten);
  const isLeft = (_: ts.Node, i: number) => hasInstance(typed[i]) && !isRewritten?.(operations[i]);
  const left = operations.filter(isLeft);
  const checker = derived.program.getTypeChecker();
  const nameOfType = (node: ts.Node) => checker.typeToString(checker.getTypeAtLocation(node));
  const advice =
    `typesugar didn't call the instance's method for this operator: ${TYPE_COMES_LATER}. Give the ` +
    `value a type annotation, or put it in a variable that has one.`;
  return left.flatMap((operation) => {
    // Of `a + b + c`, the inner one says it.
    const parts = [operation.left, operation.right].map((part) => skipWrappers(part));
    if (left.some((l) => parts.includes(l))) return [];
    const { operatorToken, left: a, right: b } = typed[operations.indexOf(operation)];
    const start = operation.getStart(file);
    const error = {
      file,
      start,
      length: operation.end - start,
      code: OPERATOR_CANNOT_BE_APPLIED,
      category: ts.DiagnosticCategory.Error,
      messageText:
        `Operator '${ts.tokenToString(operatorToken.kind)}' cannot be applied to types ` +
        `'${nameOfType(a)}' and '${nameOfType(b)}'.`,
    };
    return [withAdvice(error, advice)];
  });
}

function withAdvice(d: ts.Diagnostic, advice: string): ts.Diagnostic {
  const { code, category, messageText: text } = d;
  const messageText = ts.flattenDiagnosticMessageText(text, "\n");
  const next = [{ messageText: advice, category: ts.DiagnosticCategory.Message, code }];
  return { ...d, messageText: { messageText, category, code, next } };
}

/**
 * The calls left in the expanded program `B` of a method that only a `declare global` has, where an
 * extension of the file is for that value: with the type that the value has now, the call would have
 * been rewritten. `A` is the program as written, as the macros import more than that has. Not a call
 * whose value one of the `reported` errors is about ({@link NO_SURE_VALUE}).
 */
export function leftGlobalCalls(params: {
  readonly A: ts.Program;
  readonly B: ts.Program;
  readonly inScope: (fileName: string) => boolean;
  readonly reported: readonly ts.Diagnostic[];
}): LeftAsMethod[] {
  const { A, B, inScope, reported } = params;
  const checker = B.getTypeChecker();
  const found: LeftAsMethod[] = [];
  for (const file of B.getSourceFiles()) {
    if (!isProjectSource(B, file) || !inScope(file.fileName)) continue;
    const sourceFile = A.getSourceFile(file.fileName);
    if (!sourceFile || isUnchecked(sourceFile)) continue;
    // The expansion asked the same, and says what failed.
    const warn = () => {};
    const written = { checker: A.getTypeChecker(), program: A, sourceFile, warn };
    const expanded = { checker, program: B, sourceFile: file, warn };
    forEachDescendant(file, (node) => {
      if (!ts.isCallExpression(node)) return;
      const callee = skipWrappers(node.expression);
      if (!ts.isPropertyAccessExpression(callee)) return;
      const { name, expression: value } = callee;
      const method = checker.getSymbolAtLocation(name);
      if (!method || !isGlobalAugmentationStub(method)) return;

      const type = checker.getNonNullableType(checker.getTypeAtLocation(value));
      const isFor = (count?: number) =>
        findImportedExtensionMatches(expanded, name.text, type, count).length > 0 ||
        findLocalExtensionMatches(expanded, node, name.text, type, count).length > 0;
      /** With a number of arguments that the method takes, and the extension doesn't, it is the method's. */
      const isMethods = () => {
        const signatures = checker.getTypeOfSymbolAtLocation(method, name).getCallSignatures();
        return signatures.some((sig) => acceptsArgumentCount(sig, node.arguments.length));
      };
      if (!isFor(rewrittenArgumentCount(node)) && (isMethods() || !isFor())) return;
      if (!hasExtensionNamed(written, name.text)) return;
      const { tracker } = operatorActivation(B, file);
      if (isInOptedOutScope(file, node, tracker, "extensions")) return;
      const isSaid = ({ file: at, start, length = 0, code }: ts.Diagnostic) =>
        NO_SURE_VALUE.has(code) &&
        at === file &&
        start === value.getStart(file) &&
        start + length === value.end;
      if (reported.some(isSaid)) return;

      const messageText = `Property '${name.text}' does not exist on type '${checker.typeToString(type, value)}'.`;
      const category = ts.DiagnosticCategory.Error;
      const start = name.getStart(file);
      const length = name.end - start;
      const error = { file, start, length, code: NO_SUCH_PROPERTY, category, messageText };
      found.push(leftAsMethod(error, name.text));
    });
  }
  return found;
}
