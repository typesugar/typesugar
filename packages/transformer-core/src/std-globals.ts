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
  addImportFixes,
  extensionImportHint,
  forEachDescendant,
  globalResolutionScope,
  isInOptedOutScope,
  isSyntheticNode,
  isUnchecked,
  type MacroContextImpl,
  packageNameOfSourceFile,
  TS9062,
} from "@typesugar/core";
import { isGlobalAugmentationStub } from "@typesugar/macros";

const STD = "@typesugar/std";

const isOfStd = (node: ts.Node): boolean => packageNameOfSourceFile(node.getSourceFile()) === STD;

const declaresMethods = new WeakMap<ts.Program, boolean>();

/** Does `program` have the file with std's declarations? */
function hasStdGlobals(program: ts.Program): boolean {
  let answer = declaresMethods.get(program);
  if (answer === undefined) {
    const isGlobal = (s: ts.Statement) => (s.flags & ts.NodeFlags.GlobalAugmentation) !== 0;
    answer = program.getSourceFiles().some((f) => f.statements.some(isGlobal) && isOfStd(f));
    declaresMethods.set(program, answer);
  }
  return answer;
}

/** Report `access`, a member that no rewrite took, if only std's declarations have it. */
export function reportOnlyDeclared(
  ctx: MacroContextImpl,
  { name }: ts.PropertyAccessExpression
): void {
  const { program, sourceFile: file, typeChecker: checker } = ctx;
  if (!hasStdGlobals(program) || isSyntheticNode(name)) return;
  if (isUnchecked(file, program.getCompilerOptions())) return;
  const declared = checker.getSymbolAtLocation(name);
  if (!declared || !isGlobalAugmentationStub(declared) || !declared.declarations!.every(isOfStd)) {
    return;
  }
  const method = name.text;
  const type = declared.declarations!.map((d) => d.parent).find(ts.isInterfaceDeclaration);
  const error = ctx.diagnostic(TS9062).at(name).withArgs({ method, type: type?.name.text });
  error.note(
    "It is only declared, for a ts-patched tsc: the value has no such method when it runs."
  );

  const { Value, Type, Namespace, Alias } = ts.SymbolFlags;
  const here = checker.resolveName(method, name, Value | Type | Namespace | Alias, true);
  const target = here && here.flags & Alias ? checker.getAliasedSymbol(here) : here;
  if (target && !target.declarations?.some(isOfStd)) {
    error.help(
      `Import std's '${method}' under another name, as '${method}' is something else here.`
    );
  } else if (here || isInOptedOutScope(file, name, globalResolutionScope, "extensions")) {
    error.help(`Call the function of "${STD}" instead: \`${method}(value)\`.`);
  } else {
    error.help(extensionImportHint(method, STD));
    for (const fix of addImportFixes(program, file, [{ name: method, module: STD }]))
      error.fix(fix);
  }
  error.emit();
}

/** The same for all of a file that opts out as a whole, so that no macro looks at it. */
export function reportOnlyDeclaredIn(ctx: MacroContextImpl): void {
  if (!hasStdGlobals(ctx.program)) return;
  forEachDescendant(ctx.sourceFile, (node) => {
    if (ts.isPropertyAccessExpression(node)) reportOnlyDeclared(ctx, node);
  });
}
