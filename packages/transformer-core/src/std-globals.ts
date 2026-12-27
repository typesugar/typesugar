/**
 * std's extensions as methods of the built-in types (`@typesugar/std/globals`), for a ts-patched tsc.
 *
 * It checks the source before typesugar runs, so `n.clamp(0, 3)` is an error to it unless `Number` has
 * a `clamp`. The declaration says so whatever the file imports: without the import of `clamp`, the
 * call is no error and stays a method call, and throws when it runs. So a use that the macros leave
 * is an error here. Which method it is goes by the declaration that TypeScript finds for the name,
 * so one that the runtime or a polyfill declares as well is theirs.
 */

import * as ts from "typescript";
import {
  forEachDescendant,
  globalResolutionScope,
  isInOptedOutScope,
  isSyntheticNode,
  isUnchecked,
  type MacroContextImpl,
  packageNameOfSourceFile,
  skipWrappers,
  topLevelNames,
} from "@typesugar/core";

const STD = "@typesugar/std";

const declaredNames = new WeakMap<ts.Program, ReadonlySet<string>>();

/** The names of the methods that std declares; none unless the program has that file. */
function namesDeclaredByStd(program: ts.Program): ReadonlySet<string> {
  let names = declaredNames.get(program);
  if (!names) {
    const found = new Set<string>();
    for (const { statements } of program.getSourceFiles()) {
      for (const block of statements) {
        if (!isGlobal(block) || !isOfStd(block)) continue;
        forEachDescendant(block, (node) => {
          if (ts.isMethodSignature(node)) found.add(node.name.getText());
        });
      }
    }
    names = found;
    declaredNames.set(program, names);
  }
  return names;
}

const isGlobal = (node: ts.Node): node is ts.ModuleDeclaration =>
  ts.isModuleDeclaration(node) && (node.flags & ts.NodeFlags.GlobalAugmentation) !== 0;

const isOfStd = (node: ts.Node): boolean => packageNameOfSourceFile(node.getSourceFile()) === STD;

/** What is wrong with `access`, a member that no rewrite took: only std's declarations have it. */
function onlyDeclared(
  program: ts.Program,
  file: ts.SourceFile,
  { name, expression, parent }: ts.PropertyAccessExpression
): string | undefined {
  if (isSyntheticNode(name) || !namesDeclaredByStd(program).has(name.text)) return undefined;
  if (isUnchecked(file, program.getCompilerOptions())) return undefined;
  const declarations = program.getTypeChecker().getSymbolAtLocation(name)?.declarations ?? [];
  const isStds = (d: ts.Declaration): boolean => isOfStd(d) && !!ts.findAncestor(d, isGlobal);
  if (declarations.length === 0 || !declarations.every(isStds)) return undefined;
  const method = name.text;
  const isLeftToYou =
    topLevelNames(file).has(method) ||
    isInOptedOutScope(file, name, globalResolutionScope, "extensions");
  const value = isSyntheticNode(expression) ? "value" : skipWrappers(expression).getText(file);
  const isAlone = parent && ts.isCallExpression(parent) && parent.arguments.length === 0;
  return (
    `'${method}' is only declared here, for a ts-patched tsc: a value has no such method when it ` +
    `runs. ` +
    (isLeftToYou
      ? `Call the function of "${STD}" instead: ${method}(${value}${isAlone ? "" : ", ..."}).`
      : `Add \`import { ${method} } from "${STD}"\`, and typesugar calls that function.`)
  );
}

/** Report `access`, a member that no rewrite took, if only std's declarations have it. */
export function reportOnlyDeclared(
  ctx: MacroContextImpl,
  access: ts.PropertyAccessExpression
): void {
  const message = onlyDeclared(ctx.program, ctx.sourceFile, access);
  if (message) ctx.reportError(access.name, message);
}

/** The same errors for all of `file`, which opts out as a whole, so that no macro looks at it. */
export function onlyDeclaredIn(program: ts.Program, file: ts.SourceFile): ts.Diagnostic[] {
  const found: ts.Diagnostic[] = [];
  if (namesDeclaredByStd(program).size === 0) return found;
  forEachDescendant(file, (node) => {
    if (!ts.isPropertyAccessExpression(node)) return;
    const message = onlyDeclared(program, file, node);
    if (!message) return;
    const start = node.name.getStart(file);
    found.push({
      file,
      start,
      length: node.name.end - start,
      messageText: `[typesugar] ${message}`,
      category: ts.DiagnosticCategory.Error,
      code: 9999,
      source: "typesugar",
    });
  });
  return found;
}
