/**
 * Names that typesugar no longer has (TS9232), and the fix that changes a name
 * throughout the file, the import included.
 *
 * An attribute macro's older name (`renamedTo`) is reported once per file, where
 * its first use is dispatched. A function's is reported at its import: the
 * module no longer exports it, so nothing else could be meant.
 */

import * as ts from "typescript";
import {
  declaringFiles,
  globalResolutionScope,
  isInOptedOutScope,
  isProgramFile,
  isTypesugarModule,
  removeStatementEdits,
  renameImportEdits,
  replaceNodeEdit,
  reportRetiredForm,
  reportRetiredName,
  tagsNamed,
  usesOfImport,
  type DiagnosticFix,
  type FixEdit,
  type MacroContext,
} from "@typesugar/core";
import { isMacroModuleSpecifier, resolveModuleSpecifier } from "./import-resolution.js";

/** The fix that makes `edits`, if there are any: `from` is called `to` now. */
export function renameFix(from: string, to: string, edits: FixEdit[]): DiagnosticFix | undefined {
  if (edits.length === 0) return undefined;
  const description = `Rename ${from} to ${to} in this file`;
  return { id: "rename-retired", description, preferred: true, safe: true, edits };
}

/**
 * Report that the attribute macro `from`, used at `at` (a decorator or a tag),
 * is now called `to`. Its tags and its import change with it.
 */
export function reportRenamedMacro(
  ctx: Pick<MacroContext, "sourceFile" | "diagnostic" | "program" | "typeChecker">,
  at: ts.Node,
  from: string,
  to: string
): void {
  reportRetiredName(ctx, at, `@${from}`, () => {
    const { sourceFile } = ctx;
    const tags = tagsNamed(sourceFile, from).flatMap(
      (tag) => replaceNodeEdit(tag.tagName, to, sourceFile) ?? []
    );
    const imports = isProgramFile(ctx)
      ? importsNamed(ctx, from).flatMap(({ specifier, module }) =>
          macroPackageOf(ctx.typeChecker, module, to)
            ? renameImportEdits(sourceFile, specifier, to, usesOfImport(ctx, specifier))
            : []
        )
      : [];
    return {
      form: `\`@${from}\``,
      instead: `write \`@${to}\``,
      help: `Write \`@${to}\` as a JSDoc tag: it does the same.`,
      fix: renameFix(`@${from}`, `@${to}`, [...imports, ...tags]),
    };
  });
}

/** The functions that are gone, by the name typesugar exported them under. */
const RETIRED_FUNCTIONS: Readonly<Record<string, { instead: string; help: string; to?: string }>> =
  {
    includeText: {
      to: "includeStr",
      instead: "write `includeStr`",
      help: "Import `includeStr` from the same module: it does the same.",
    },
    registerExtension: {
      instead: "write `/** @extension */` on the declaration",
      help: "Put `/** @extension */` before the function that the call registers, and delete the call.",
    },
    registerExtensions: {
      instead: "write `/** @extension */` on the declaration",
      help: "Put `/** @extension */` before the object that the call registers, and delete the call.",
    },
  };

/**
 * Report the imports of a function that typesugar no longer exports. This goes
 * by the name in a typesugar module that has no such export, which TypeScript
 * reports too (TS2305) without saying what to write.
 */
export function reportRetiredImports(
  ctx: Pick<MacroContext, "sourceFile" | "diagnostic" | "program" | "typeChecker">
): void {
  if (!isProgramFile(ctx)) return;
  const { sourceFile, typeChecker } = ctx;
  for (const [name, { to, ...retired }] of Object.entries(RETIRED_FUNCTIONS)) {
    for (const { specifier, module } of importsNamed(ctx, name)) {
      if (typeChecker.tryGetMemberInModuleExports(name, module)) continue;
      if (isInOptedOutScope(sourceFile, specifier, globalResolutionScope, "macros")) continue;
      const edits =
        to && typeChecker.tryGetMemberInModuleExports(to, module)
          ? renameImportEdits(sourceFile, specifier, to, usesOfImport(ctx, specifier))
          : [];
      reportRetiredForm(ctx, specifier, {
        form: `\`${name}\``,
        ...retired,
        fix: to ? renameFix(name, to, edits) : undefined,
      });
    }
  }
}

/** The file's imports of `name` from a typesugar module, whatever they call it. */
function importsNamed(
  { sourceFile, typeChecker }: Pick<MacroContext, "sourceFile" | "typeChecker">,
  name: string
): { specifier: ts.ImportSpecifier; module: ts.Symbol }[] {
  return sourceFile.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement)) return [];
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) return [];
    if (!isTypesugarModule(moduleName(statement))) return [];
    const module = typeChecker.getSymbolAtLocation(statement.moduleSpecifier);
    const specifier = bindings.elements.find((e) => (e.propertyName ?? e.name).text === name);
    return module && specifier ? [{ specifier, module }] : [];
  });
}

const moduleName = ({ moduleSpecifier }: ts.ImportDeclaration): string =>
  ts.isStringLiteral(moduleSpecifier) ? moduleSpecifier.text : "";

/** The macro package that declares what `module` exports as `name`. */
function macroPackageOf(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  name: string
): string | undefined {
  const exported = checker.tryGetMemberInModuleExports(name, module);
  if (!exported) return undefined;
  const target =
    exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
  const file = declaringFiles(target)[0]?.fileName;
  const packageName = file && resolveModuleSpecifier(file);
  return packageName && isMacroModuleSpecifier(packageName) ? packageName : undefined;
}

/** Report the directive `"use extension"`, which never did anything. */
export function reportRetiredDirective(ctx: Pick<MacroContext, "sourceFile" | "diagnostic">): void {
  const { sourceFile } = ctx;
  const directives = sourceFile.statements.filter(
    (s): s is ts.ExpressionStatement =>
      ts.isExpressionStatement(s) &&
      ts.isStringLiteral(s.expression) &&
      s.expression.text === "use extension"
  );
  if (directives.length === 0) return;
  if (isInOptedOutScope(sourceFile, directives[0], globalResolutionScope, "macros")) return;
  const edits = removeStatementEdits(sourceFile, directives);
  reportRetiredForm(ctx, directives[0], {
    form: '`"use extension"`',
    instead: "delete it, it had no effect",
    fix: edits && {
      id: "remove-directive",
      description: 'Delete "use extension"',
      preferred: true,
      safe: true,
      edits,
    },
  });
}
