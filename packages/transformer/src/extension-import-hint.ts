/**
 * The import that makes `n.isEven()` a call of an extension, where TypeScript says that a number has
 * no `isEven`: of a typesugar package's function `isEven` that takes the value and the arguments.
 */

import * as ts from "typescript";
import {
  extensionIfImported,
  forEachDescendant,
  isInOptedOutScope,
  modulesExporting,
  receiverMatchesFirstParam,
} from "@typesugar/core";
import { operatorActivation } from "@typesugar/macros";

/** TypeScript's "Property '{0}' does not exist on type '{1}'.", and the same with a suggestion. */
export const NO_SUCH_PROPERTY: ReadonlySet<number> = new Set([2339, 2551]);

/** A module with an extension for a call that its file has no import of. */
export interface ExtensionModule {
  readonly module: string;
  /** Its function takes any object, so that it takes this one doesn't say that it is meant. */
  readonly takesAnything: boolean;
}

/**
 * The module to import the method `name` from, a node of the text as written. The program has another
 * text, with function calls for the extension calls that the file has imports for. `name` has none,
 * so its calls are all there, in the same order.
 */
export function extensionForMethod(
  name: ts.Node,
  program: ts.Program
): ExtensionModule | undefined {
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

function moduleOfExtension(
  callee: ts.PropertyAccessExpression,
  program: ts.Program
): ExtensionModule | undefined {
  const file = callee.getSourceFile();
  if (isInOptedOutScope(file, callee, operatorActivation(program, file).tracker, "extensions")) {
    return undefined;
  }
  const checker = program.getTypeChecker();
  for (const module of modulesExporting(program, file, callee.name.text)) {
    const { signature } = extensionIfImported(program, callee, module) ?? {};
    if (!signature) continue;
    const object = checker.getNonPrimitiveType();
    const takesAnything = receiverMatchesFirstParam(checker, object, signature, callee);
    return { module, takesAnything };
  }
  return undefined;
}
