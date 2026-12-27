/**
 * The import that makes `n.isEven()` a call of an extension, where TypeScript says that a number has
 * no `isEven`: of a typesugar package's function `isEven` that takes the value and the arguments.
 */

import * as ts from "typescript";
import {
  acceptsArgumentCount,
  forEachDescendant,
  isInOptedOutScope,
  modulesExporting,
  receiverMatchesFirstParam,
  resolveModuleFileName,
  rewrittenArgumentCount,
  topLevelNames,
} from "@typesugar/core";
import { operatorActivation } from "@typesugar/macros";
import { callOf } from "./untyped-as-written.js";

/** TypeScript's "Property '{0}' does not exist on type '{1}'.", and the same with a suggestion. */
export const NO_SUCH_PROPERTY: ReadonlySet<number> = new Set([2339, 2551]);

export const importHint = (name: string, module: string): string =>
  `Add \`import { ${name} } from "${module}"\` to call its '${name}' as a method.`;

/**
 * The module to import the method `name` from, a node of the text as written. The program has another
 * text, with function calls for the extension calls that the file has imports for. `name` has none,
 * so its calls are all there, in the same order.
 */
export function moduleForMethod(name: ts.Node, program: ts.Program): string | undefined {
  const callee = name.parent;
  if (!ts.isPropertyAccessExpression(callee) || callee.name !== name) return undefined;
  const written = callee.getSourceFile();
  const file = program.getSourceFile(written.fileName);
  if (!file) return undefined;
  const callsIn = (sf: ts.SourceFile): ts.PropertyAccessExpression[] => {
    const found: ts.PropertyAccessExpression[] = [];
    forEachDescendant(sf, (n) => {
      if (ts.isPropertyAccessExpression(n) && n.name.text === callee.name.text) found.push(n);
    });
    return found;
  };
  const calls = callsIn(written);
  const inProgram = callsIn(file);
  if (calls.length !== inProgram.length) return undefined;
  return moduleOfExtension(inProgram[calls.indexOf(callee)], program);
}

/** The module with an extension for the call of `callee`, that its file has no import of. */
function moduleOfExtension(
  callee: ts.PropertyAccessExpression,
  program: ts.Program
): string | undefined {
  const file = callee.getSourceFile();
  const call = callOf(callee);
  if (!call || !ts.isCallExpression(call)) return undefined;
  // Imported, it doesn't fit the call.
  if (topLevelNames(file).has(callee.name.text)) return undefined;
  if (isInOptedOutScope(file, callee, operatorActivation(program, file).tracker, "extensions")) {
    return undefined;
  }
  const checker = program.getTypeChecker();
  const value = checker.getNonNullableType(checker.getTypeAtLocation(callee.expression));
  // As written, it has no type yet: any function would do.
  if (value.flags & ts.TypeFlags.Any) return undefined;
  const count = rewrittenArgumentCount(call);
  return modulesExporting(program, file, callee.name.text).find((module) => {
    const fileName = resolveModuleFileName(program, module, file);
    const from = fileName && program.getSourceFile(fileName);
    const symbol = from && checker.getSymbolAtLocation(from);
    const member = symbol && checker.tryGetMemberInModuleExports(callee.name.text, symbol);
    if (!member) return false;
    const signatures = checker.getTypeOfSymbolAtLocation(member, callee).getCallSignatures();
    return signatures.some(
      (signature) =>
        receiverMatchesFirstParam(checker, value, signature, callee) &&
        (count === undefined || acceptsArgumentCount(signature, count))
    );
  });
}
