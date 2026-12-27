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
  operatorTypeclassesIn,
} from "@typesugar/macros";

/** TypeScript's "Property '{0}' does not exist on type '{1}'." */
const NO_SUCH_PROPERTY = 2339;

/** TypeScript's "Operator '{0}' cannot be applied to types '{1}' and '{2}'." */
const CANNOT_BE_APPLIED_TO_TYPES = 2365;

/** TypeScript's "Operator '{0}' cannot be applied to type '{1}'." */
const CANNOT_BE_APPLIED_TO_TYPE = 2736;

/** TypeScript's errors about a value that a method is called on and that may be missing or anything. */
export const NO_SURE_VALUE: ReadonlySet<number> = new Set([
  2531, 2532, 2533, 2571, 18046, 18047, 18048, 18049,
]);

/** An error about a call of an extension that is left as a method. */
export interface LeftAsMethod extends ts.Diagnostic {
  readonly leftAsMethod: true;
}

const TYPE_COMES_LATER = "the value's type is known only once the code before it has been expanded";
const ANNOTATE_IT = "Give the value a type annotation, or put it in a variable that has one.";

/** `d`, about a call of the extension `name` that is left as a method, with what to write. */
export function leftAsMethod(d: ts.Diagnostic, name: string): LeftAsMethod {
  const advice =
    `typesugar didn't call the extension '${name}' here: ${TYPE_COMES_LATER}. Call it as a ` +
    `function, or give the value a type annotation.`;
  return { ...withAdvice(d, advice), leftAsMethod: true };
}

type Operation = ts.BinaryExpression | ts.PrefixUnaryExpression;

/**
 * An error for each operator of `written.file` that the macros left, and wouldn't have with the types
 * of `derived`: the same file with what the derives make in it, which they don't have. `V(1)` is `any`
 * to them, so `V(1) + V(2)` and `V(1) < V(2)` stay as they are, and TypeScript says nothing of the
 * second. Also for one that they rewrote and would have reported: `a + W(2)`.
 *
 * Whether they called the right instance is told by TypeScript, which checks the call in the expansion.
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
  const typeclassOf = operatorTypeclassesIn(derived.program, derived.file);
  if (!typeclassOf || isUnchecked(file, written.program.getCompilerOptions())) return [];
  const typeclassAsWritten = operatorTypeclassesIn(written.program, file);
  const operationsIn = (from: ts.SourceFile): Operation[] => {
    const found: Operation[] = [];
    forEachDescendant(from, (n) => {
      if (ts.isBinaryExpression(n) || ts.isPrefixUnaryExpression(n)) found.push(n);
    });
    return found;
  };
  const typed = operationsIn(derived.file).filter(derived.isWritten);
  const left = operationsIn(file).flatMap((operation, i) => {
    const typeclass = typeclassOf(typed[i]);
    const asWritten = typeclassAsWritten?.(operation);
    if (!typeclass || (asWritten && asWritten.isCall === typeclass.isCall)) return [];
    return [{ operation, ...typeclass }];
  });
  const checker = derived.program.getTypeChecker();
  // As TypeScript does: `number`, not `5`.
  const nameOf = (type: ts.Type) => checker.typeToString(checker.getBaseTypeOfLiteralType(type));
  return left.flatMap(({ operation, operands, isCall }) => {
    const isBinary = ts.isBinaryExpression(operation);
    // Of `a + b + c`, the inner one says it.
    const parts: ts.Node[] = isBinary
      ? [skipWrappers(operation.left), skipWrappers(operation.right)]
      : [];
    if (left.some((l) => parts.includes(l.operation))) return [];
    const operator = isBinary ? operation.operatorToken.kind : operation.operator;
    const types = operands.map((type) => `'${nameOf(type)}'`).join(" and ");
    const start = operation.getStart(file);
    const error = {
      file,
      start,
      length: operation.end - start,
      code: isBinary ? CANNOT_BE_APPLIED_TO_TYPES : CANNOT_BE_APPLIED_TO_TYPE,
      category: ts.DiagnosticCategory.Error,
      messageText:
        `Operator '${ts.tokenToString(operator)}' cannot be applied to ` +
        `type${isBinary ? "s" : ""} ${types}.`,
    };
    // With an annotation too, `a + W(2)` would be an error.
    return [isCall ? withOperatorAdvice(error) : error];
  });
}

/** `d`, about an operator that isn't rewritten as the types of its operands say, with what to write. */
export function withOperatorAdvice(d: ts.Diagnostic): ts.Diagnostic {
  return withAdvice(
    d,
    `typesugar couldn't call the right instance's method for this operator: ${TYPE_COMES_LATER}. ${ANNOTATE_IT}`
  );
}

/** `d`, about a call for which the macros took the instance of another type, with what to write. */
export function withInstanceAdvice(d: ts.Diagnostic): ts.Diagnostic {
  return withAdvice(
    d,
    `typesugar took the instance of another type here: ${TYPE_COMES_LATER}. ${ANNOTATE_IT}`
  );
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
    if (!sourceFile || isUnchecked(sourceFile, A.getCompilerOptions())) continue;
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
