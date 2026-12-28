/**
 * std's extensions as methods of the built-in types and of its `Range` (`@typesugar/std/globals`), for a
 * ts-patched tsc.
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
  extensionIfImported,
  extensionImportHint,
  forEachDescendant,
  globalResolutionScope,
  isInOptedOutScope,
  isUnchecked,
  type MacroContextImpl,
  packageNameOfSourceFile,
  recordProjectRead,
  symbolNamedAt,
  TS9062,
} from "@typesugar/core";
import { isGlobalAugmentationStub } from "@typesugar/macros";
import { isAccess } from "./chain-start.js";
import { isProgramNode } from "./rewriting.js";

const STD = "@typesugar/std";

const isOfStd = (node: ts.Node): boolean => packageNameOfSourceFile(node.getSourceFile()) === STD;

const declaresMethods = new WeakMap<ts.Program, boolean>();

/** Does `statement` declare a global interface with members? (std's `TypesugarRangeMethods` can be empty.) */
const declaresGlobalMembers = (statement: ts.Statement): boolean =>
  ts.isModuleDeclaration(statement) &&
  (statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0 &&
  !!statement.body &&
  ts.isModuleBlock(statement.body) &&
  statement.body.statements.some((s) => ts.isInterfaceDeclaration(s) && s.members.length > 0);

/** Does `program` have the file with std's declarations? */
function hasStdGlobals(program: ts.Program): boolean {
  let answer = declaresMethods.get(program);
  if (answer === undefined) {
    // Its `statements` last: reading those of a declaration file has TypeScript parse it.
    answer = program
      .getSourceFiles()
      .some(
        (f) => f.text.includes("global") && isOfStd(f) && f.statements.some(declaresGlobalMembers)
      );
    declaresMethods.set(program, answer);
  }
  return answer;
}

/** Report `access`, a member that no rewrite took, if only std's declarations have it. */
export function reportOnlyDeclared(
  ctx: MacroContextImpl,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression
): void {
  const { program, sourceFile: file, typeChecker: checker } = ctx;
  if (!hasStdGlobals(program) || !isProgramNode(access)) return;
  if (isUnchecked(file, program.getCompilerOptions())) return;
  const name = ts.isPropertyAccessExpression(access) ? access.name : access.argumentExpression;
  if (!ts.isMemberName(name) && !ts.isStringLiteralLike(name)) return;
  const declared = checker.getSymbolAtLocation(name);
  if (!declared || !isGlobalAugmentationStub(declared) || !declared.declarations!.every(isOfStd)) {
    return;
  }
  const method = name.text;
  const value = checker.getNonNullableType(checker.getTypeAtLocation(access.expression));
  const type = checker.typeToString(checker.getBaseConstraintOfType(value) ?? value);
  const error = ctx.diagnostic(TS9062).at(name).withArgs({ method, type });
  error.note(
    "It is only declared, for a ts-patched tsc: the value has no such method when it runs."
  );

  recordProjectRead(); // The help says what an import would do, and any file can be the one that loads std.
  const isOff = isInOptedOutScope(file, name, globalResolutionScope, "extensions");
  if (!isOff && extensionIfImported(program, access, STD)) {
    error.help(extensionImportHint(method, STD));
    for (const fix of addImportFixes(program, file, [{ name: method, module: STD }]))
      error.fix(fix);
  } else {
    error.help(callInstead(checker, method, name));
  }
  error.emit();
}

/** The advice to call std's function `method` itself, by what the file calls that at `at`. */
function callInstead(checker: ts.TypeChecker, method: string, at: ts.Node): string {
  const here = symbolNamedAt(checker, method, at);
  const target = here && here.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(here) : here;
  if (target && !target.declarations?.some(isOfStd)) {
    return `'${method}' is something else here. Call the function through \`import * as std from "${STD}"\`: \`std.${method}(value)\`.`;
  }
  const isImported = here && !here.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration);
  const first = isImported ? "Call" : `Import '${method}' from "${STD}" and call`;
  return `${first} the function instead: \`${method}(value)\`.`;
}

/** The same for all of a file that opts out as a whole, so that no macro looks at it. */
export function reportOnlyDeclaredIn(ctx: MacroContextImpl): void {
  if (!hasStdGlobals(ctx.program)) return;
  forEachDescendant(ctx.sourceFile, (node) => {
    if (isAccess(node)) reportOnlyDeclared(ctx, node);
  });
}
