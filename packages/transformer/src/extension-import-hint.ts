/**
 * What to add to TypeScript's "Property 'isEven' does not exist on type 'number'", where a typesugar
 * package has a function `isEven` that takes the value: with an import of it, `n.isEven()` calls it.
 */

import * as ts from "typescript";
import {
  acceptsArgumentCount,
  isInOptedOutScope,
  modulesExporting,
  receiverMatchesFirstParam,
  resolveModuleFileName,
  rewrittenArgumentCount,
  topLevelNames,
} from "@typesugar/core";
import { operatorActivation } from "@typesugar/macros";
import { methodCallAt } from "./untyped-as-written.js";

/** `d` of `program`, with the import that makes the call it is about one of an extension. */
export function withExtensionImport(d: ts.Diagnostic, program: ts.Program): ts.Diagnostic {
  const callee = methodCallAt(d, "name");
  if (!callee) return d;
  const name = callee.name.text;
  const file = callee.getSourceFile();
  // Imported, it doesn't fit the call.
  if (topLevelNames(file).has(name)) return d;
  if (isInOptedOutScope(file, callee, operatorActivation(program, file).tracker, "extensions")) {
    return d;
  }
  const module = modulesExporting(program, file, name).find((m) =>
    hasExtension(program, m, callee)
  );
  if (!module) return d;
  const { code, category, messageText: text } = d;
  const hint = {
    messageText: `Add \`import { ${name} } from "${module}"\` to call its '${name}' as a method.`,
    category: ts.DiagnosticCategory.Message,
    code,
  };
  const chain = typeof text === "string" ? { messageText: text, category, code } : text;
  return { ...d, messageText: { ...chain, next: [...(chain.next ?? []), hint] } };
}

/** Does `module` export a function of `callee`'s name that takes the value and the arguments? */
function hasExtension(
  program: ts.Program,
  module: string,
  callee: ts.PropertyAccessExpression
): boolean {
  const checker = program.getTypeChecker();
  const fileName = resolveModuleFileName(program, module, callee.getSourceFile());
  const file = fileName && program.getSourceFile(fileName);
  const symbol = file && checker.getSymbolAtLocation(file);
  const member = symbol && checker.tryGetMemberInModuleExports(callee.name.text, symbol);
  if (!member) return false;
  const value = checker.getNonNullableType(checker.getTypeAtLocation(callee.expression));
  const call = ts.findAncestor(callee, ts.isCallExpression)!;
  const count = rewrittenArgumentCount(call);
  return checker
    .getTypeOfSymbolAtLocation(member, callee)
    .getCallSignatures()
    .some(
      (signature) =>
        receiverMatchesFirstParam(checker, value, signature, callee) &&
        (count === undefined || acceptsArgumentCount(signature, count))
    );
}
