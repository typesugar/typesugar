/**
 * TS9232: a removed form of a feature, and the fix that rewrites it where that
 * is a matter of names (PEP-070).
 *
 * Nothing expands these forms any more. What is left of one is this error: from
 * a {@link defineRetiredDecorator} stub, from the macro whose name it shares, or
 * from the transformer where it reads the file's imports and labels.
 */

import * as ts from "typescript";
import { forEachDescendant, isSyntheticNode } from "./ast-utils.js";
import {
  printFixNode,
  removeImportEdit,
  replaceNodeEdit,
  type DiagnosticFix,
  type FixEdit,
} from "./diagnostic-data.js";
import { TS9232 } from "./diagnostics.js";
import { defineAttributeMacro } from "./registry.js";
import type { AttributeMacro, MacroContext } from "./types.js";

export interface RetiredForm {
  /** What is written, as the message shows it: `` `let:` ``. */
  form: string;
  /** What to do instead, the end of the message: `` write `seq:` ``. */
  instead: string;
  /** How to do it by hand, for a use that `typesugar fix` doesn't rewrite. */
  help?: string;
  fix?: DiagnosticFix;
}

/** Report that `at` is a retired form. Not for code that another macro generated. */
export function reportRetiredForm(
  ctx: Pick<MacroContext, "diagnostic">,
  at: ts.Node,
  { form, instead, help, fix }: RetiredForm
): void {
  if (isSyntheticNode(at)) return;
  const error = ctx.diagnostic(TS9232).at(at).withArgs({ form, instead });
  const line = fix?.preferred && fix.safe ? "`typesugar fix` rewrites it in this file." : help;
  if (line) error.help(line);
  error.fix(fix).emit();
}

/**
 * A decorator that is gone: using it, or its tag, is TS9232, and the declaration
 * stays as it is. Its name is registered so that a file's imports still decide
 * what it means.
 */
export function defineRetiredDecorator({
  name,
  module,
  ...retired
}: { name: string; module: string } & Pick<RetiredForm, "instead" | "help">): AttributeMacro {
  return defineAttributeMacro({
    name,
    module,
    description: `Removed: ${retired.instead}`,
    validTargets: ["interface", "class", "type", "function", "method", "property"],
    form: "retired",
    mustExpand: true, // nothing works with it
    expand(ctx, decorator, target) {
      reportRetiredForm(ctx, decorator, { form: `\`@${name}\``, ...retired });
      return target;
    },
  });
}

/** The retired names reported in a file's transform (its context). */
const reportedNames = new WeakMap<object, Set<string>>();

/**
 * {@link reportRetiredForm} for a retired name: once per file, at its first
 * use, since its fix changes them all. `retired` is not called again.
 */
export function reportRetiredName(
  ctx: Pick<MacroContext, "diagnostic">,
  at: ts.Node,
  name: string,
  retired: () => RetiredForm
): void {
  if (isSyntheticNode(at)) return;
  let names = reportedNames.get(ctx);
  if (!names) reportedNames.set(ctx, (names = new Set()));
  if (names.has(name)) return;
  names.add(name);
  reportRetiredForm(ctx, at, retired());
}

/** What a fix reads the file with: `sourceFile` must be the program's own copy. */
type FileContext = Pick<MacroContext, "sourceFile" | "program" | "typeChecker">;

/** Can the checker answer about the file's nodes? Not for a copy made of rewritten text. */
export function isProgramFile({ program, sourceFile }: FileContext): boolean {
  return program.getSourceFile(sourceFile.fileName) === sourceFile;
}

/** The import specifier that the identifier `id` is bound by. */
export function importSpecifierOf(
  { typeChecker }: Pick<MacroContext, "typeChecker">,
  id: ts.Identifier
): ts.ImportSpecifier | undefined {
  return typeChecker.getSymbolAtLocation(id)?.declarations?.find(ts.isImportSpecifier);
}

/** The identifiers bound by the import `specifier`, but for the specifier's own. */
export function usesOfImport(
  ctx: Pick<MacroContext, "sourceFile" | "typeChecker">,
  specifier: ts.ImportSpecifier
): ts.Identifier[] {
  return usesOf(ctx, specifier);
}

/** The identifiers in the file bound by `declaration`, but for those inside it. */
export function usesOf(
  { sourceFile, typeChecker }: Pick<MacroContext, "sourceFile" | "typeChecker">,
  declaration: ts.Declaration & { readonly name: ts.Identifier }
): ts.Identifier[] {
  const symbol = typeChecker.getSymbolAtLocation(declaration.name);
  const symbolOf = (id: ts.Identifier): ts.Symbol | undefined => {
    // `{ summon }` and `export { summon }` name a property and an export too.
    if (ts.isShorthandPropertyAssignment(id.parent)) {
      return typeChecker.getShorthandAssignmentValueSymbol(id.parent);
    }
    if (ts.isExportSpecifier(id.parent) && !id.parent.parent.parent.moduleSpecifier) {
      return typeChecker.getExportSpecifierLocalTargetSymbol(id.parent);
    }
    return typeChecker.getSymbolAtLocation(id);
  };
  const uses: ts.Identifier[] = [];
  forEachDescendant(sourceFile, (n) => {
    if (n === declaration) return false;
    if (ts.isIdentifier(n) && n.text === declaration.name.text && symbolOf(n) === symbol) {
      uses.push(n);
    }
  });
  return uses;
}

/**
 * The edits that give what `specifier` imports as `from` its new name `to`,
 * which the same module exports, at each of `uses` too. The file keeps its own
 * name for it when it has one (`from as mine`), when `to` already means
 * something in the file, or when a use can't simply change its name (`{ from }`,
 * `export { from }`): `import { to as from }`.
 */
export function renameImportEdits(
  sourceFile: ts.SourceFile,
  specifier: ts.ImportSpecifier,
  to: string,
  uses: readonly ts.Identifier[]
): FixEdit[] {
  const { name } = specifier;
  const existing = specifier.parent.elements.find(
    (e) => e !== specifier && !e.isTypeOnly && !e.propertyName && e.name.text === to
  );
  const isRenamed = specifier.propertyName !== undefined;
  const isPlain = (id: ts.Identifier) =>
    !ts.isShorthandPropertyAssignment(id.parent) && !ts.isExportSpecifier(id.parent);
  if (!isRenamed && uses.every(isPlain) && !meansSomethingElse(sourceFile, to, existing)) {
    const own = existing
      ? removeImportEdit(sourceFile, specifier)
      : replaceNodeEdit(name, to, sourceFile);
    if (own) return [own, ...uses.flatMap((id) => replaceNodeEdit(id, to, sourceFile) ?? [])];
  }
  const f = ts.factory;
  const renamed = f.createImportSpecifier(
    specifier.isTypeOnly,
    name.text === to ? undefined : f.createIdentifier(to),
    f.createIdentifier(name.text)
  );
  return [replaceNodeEdit(specifier, printFixNode(renamed, sourceFile), sourceFile)!];
}

/**
 * Is `name` written anywhere in the file as the name of something, other than
 * by the import `known`? With `known`, a declaration of its own hides it.
 */
function meansSomethingElse(
  sourceFile: ts.SourceFile,
  name: string,
  known: ts.ImportSpecifier | undefined
): boolean {
  let found = false;
  forEachDescendant(sourceFile, (n) => {
    if (found || n === known) return false;
    if (!ts.isIdentifier(n) || n.text !== name) return;
    const { parent } = n;
    const isMember =
      (ts.isPropertyAccessExpression(parent) && parent.name === n) ||
      (ts.isPropertyAssignment(parent) && parent.name === n) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent);
    const isUseOfKnown = known && !("name" in parent && parent.name === n);
    if (!isMember && !isUseOfKnown) found = true;
  });
  return found;
}
