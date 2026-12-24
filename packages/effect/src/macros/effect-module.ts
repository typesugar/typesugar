/**
 * Calls of effect's `Effect` and `Schema` modules, for the macros that rewrite
 * them. Which module a name is comes from the file's imports, never from its
 * spelling: `import { Effect as Fx } from "effect"` is effect's, and a `Schema`
 * of the file's own, or of another library, isn't.
 */

import * as ts from "typescript";
import { isSyntheticNode } from "@typesugar/core";

type EffectModule = "Effect" | "Schema";

/** The packages that have (or, before effect 3.10, had) the module. */
const PACKAGES: Record<EffectModule, readonly string[]> = {
  Effect: ["effect"],
  Schema: ["effect", "@effect/schema"],
};

/** The `member` of `Effect.member` or `Schema.member`; undefined for any other expression. */
export function effectMember(
  checker: ts.TypeChecker,
  module: EffectModule,
  expr: ts.Expression
): string | undefined {
  if (!ts.isPropertyAccessExpression(expr) || !ts.isIdentifier(expr.expression)) return undefined;
  return isEffectModule(checker, module, expr.expression) ? expr.name.text : undefined;
}

function isEffectModule(checker: ts.TypeChecker, module: EffectModule, id: ts.Identifier): boolean {
  const written = ts.getOriginalNode(id);
  const symbol = isSyntheticNode(written) ? undefined : checker.getSymbolAtLocation(written);
  // Another macro wrote it, or nothing in the program declares it.
  if (!symbol) return id.text === module;
  if (!(symbol.flags & ts.SymbolFlags.Alias)) return false;
  if (symbol.declarations?.some((d) => importsModule(d, module))) return true;
  // Through a module that passes it on.
  const { declarations = [] } = checker.getAliasedSymbol(symbol);
  return declarations.some((d) => ts.isSourceFile(d) && isFileOf(d.fileName, module));
}

/** `import { Effect as x } from "effect"`, or `import * as x from "effect/Effect"`. */
function importsModule(declaration: ts.Declaration, module: EffectModule): boolean {
  const isFrom = ({ moduleSpecifier: from }: { moduleSpecifier: ts.Expression }, path: string) =>
    ts.isStringLiteral(from) && PACKAGES[module].some((name) => from.text === name + path);
  if (ts.isImportSpecifier(declaration)) {
    const { propertyName, name, parent } = declaration;
    return (propertyName ?? name).text === module && isFrom(parent.parent.parent, "");
  }
  return ts.isNamespaceImport(declaration) && isFrom(declaration.parent.parent, `/${module}`);
}

/** Is `fileName` the declaration file of effect's `module`? */
function isFileOf(fileName: string, module: EffectModule): boolean {
  const path = fileName.replace(/\\/g, "/");
  return (
    path.endsWith(`/${module}.d.ts`) &&
    PACKAGES[module].some((name) => path.includes(`/node_modules/${name}/`))
  );
}
