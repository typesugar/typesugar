/**
 * Calls of extensions that the expansion left as methods: `list.length.plus(1)`, where `list` is what
 * a comprehension gives and so had no type yet when the macros ran. The value has no such method, so
 * the call throws. For most extensions TypeScript says it (TS2339) when it checks the expansion.
 *
 * It doesn't for an extension that is declared on a built-in type as well: `@typesugar/std` has
 * `declare global { interface Number { clamp(...): number } }`, so that `(150).clamp(0, 100)`
 * type-checks as written. Those are found here ({@link leftGlobalCalls}).
 */

import * as ts from "typescript";
import {
  acceptsArgumentCount,
  forEachDescendant,
  isInOptedOutScope,
  isProjectSource,
  isUnchecked,
  keepFor,
  rewrittenArgumentCount,
  skipWrappers,
  symbolsAtLocations,
} from "@typesugar/core";
import {
  findImportedExtensionMatches,
  findLocalExtensionMatches,
  hasExtensionNamed,
  isGlobalAugmentationStub,
  mayBeGlobalAugmentationStub,
  operatorActivation,
} from "@typesugar/macros";

/** TypeScript's "Property '{0}' does not exist on type '{1}'." */
const NO_SUCH_PROPERTY = 2339;

/** TypeScript's errors about a value that a method is called on and that may be missing or anything. */
export const NO_SURE_VALUE: ReadonlySet<number> = new Set([
  2531, 2532, 2533, 2571, 18046, 18047, 18048, 18049,
]);

/** An error about a call of an extension that is left as a method. */
export interface LeftAsMethod extends ts.Diagnostic {
  readonly leftAsMethod: true;
}

/** `d`, about a call of the extension `name` that is left as a method, with what to write. */
export function leftAsMethod(d: ts.Diagnostic, name: string): LeftAsMethod {
  const advice =
    `typesugar didn't call the extension '${name}' here: the value's type is known only once ` +
    `the code before it has been expanded. Call it as a function, or give the value a type ` +
    `annotation.`;
  const { code, category, messageText: text } = d;
  const messageText = ts.flattenDiagnosticMessageText(text, "\n");
  const next = [{ messageText: advice, category: ts.DiagnosticCategory.Message, code }];
  return { ...d, messageText: { messageText, category, code, next }, leftAsMethod: true };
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
    // Whether it has a call to look at. What is reported about one can rest on other errors.
    const kept = keepFor(B)("methods of a declare global", file.fileName, () => ({
      hasNone: false,
    }));
    if (kept.hasNone) continue;
    let hasCall = false;
    const calls: { node: ts.CallExpression; callee: ts.PropertyAccessExpression }[] = [];
    const sourceFile = A.getSourceFile(file.fileName);
    if (!sourceFile || isUnchecked(sourceFile)) continue;
    // The expansion asked the same, and says what failed.
    const warn = () => {};
    const written = { checker: A.getTypeChecker(), program: A, sourceFile, warn };
    const expanded = { checker, program: B, sourceFile: file, warn };
    const named = new Map<string, boolean>();
    /** Few names are both. That is asked first, and once, as each method is a question to the checker. */
    const canBeLeft = (name: string): boolean => {
      const known = named.get(name);
      if (known !== undefined) return known;
      const can = mayBeGlobalAugmentationStub(B, name) && hasExtensionNamed(written, name);
      named.set(name, can);
      return can;
    };
    forEachDescendant(file, (node) => {
      if (!ts.isCallExpression(node)) return;
      const callee = skipWrappers(node.expression);
      if (!ts.isPropertyAccessExpression(callee)) return;
      if (canBeLeft(callee.name.text)) calls.push({ node, callee });
    });
    const names = calls.map(({ callee }) => callee.name);
    symbolsAtLocations(checker, names).forEach((method, i) => {
      const { node, callee } = calls[i];
      const { name, expression: value } = callee;
      if (!method || !isGlobalAugmentationStub(method)) return;
      hasCall = true;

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
    kept.hasNone = !hasCall;
  }
  return found;
}
