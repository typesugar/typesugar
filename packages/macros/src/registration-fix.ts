/**
 * `registerExtension("T", f)` and `registerExtensions("T", Obj)` are retired
 * (TS9232): the declaration carries the `@extension` tag instead.
 */

import * as ts from "typescript";
import {
  importSpecifierOf,
  isProgramFile,
  joinTouchingEdits,
  jsDocTagEdit,
  removeImportEdit,
  removeStatementEdits,
  reportRetiredName,
  usesOfImport,
  type DiagnosticFix,
  type FixEdit,
  type MacroContext,
} from "@typesugar/core";
import {
  hasExtensionMarker,
  isTypesugarRegistrationCallee,
  localExtensionDeclarations,
} from "./extension-imports.js";

type Registration = "registerExtension" | "registerExtensions";

export function reportRetiredRegistration(
  ctx: MacroContext,
  call: ts.CallExpression,
  name: Registration
): void {
  reportRetiredName(ctx, call.expression, name, () => ({
    form: `\`${name}\``,
    instead: "write `/** @extension */` on the declaration",
    help:
      "Put `/** @extension */` before the declaration of what this call registers, " +
      "and delete the call.",
    fix: registrationFix(ctx, name),
  }));
}

/** Tags what each call of `name` in the file registers, and deletes the calls. */
function registrationFix(ctx: MacroContext, name: Registration): DiagnosticFix | undefined {
  if (!isProgramFile(ctx)) return undefined;
  const { sourceFile, typeChecker } = ctx;
  const edits: FixEdit[] = [];
  const removed = new Set<ts.Node>();
  const calls: ts.Statement[] = [];
  const tagged = new Set<ts.Node>();
  for (const { registeredBy, registeredAs, name: arg } of localExtensionDeclarations(sourceFile)) {
    if (!registeredBy || registeredAs !== name) continue;
    if (!isTypesugarRegistrationCallee(typeChecker, registeredBy, name)) continue;
    const declaration = typeChecker.getSymbolAtLocation(arg)?.declarations?.[0];
    // An imported one: the call does nothing, since a file gets another
    // file's extensions from its imports.
    const isImported =
      !declaration || ts.isImportSpecifier(declaration) || ts.isImportClause(declaration);
    const target = isImported ? undefined : taggable(declaration);
    if (!declaration || (!isImported && !target)) continue;
    if (target && !tagged.has(target) && !hasExtensionMarker(target)) {
      const edit = jsDocTagEdit(sourceFile, target, ["@extension"]);
      if (!edit) continue;
      tagged.add(target);
      edits.push(edit);
    }
    removed.add(registeredBy);
    calls.push(registeredBy.parent.parent as ts.Statement);
  }
  edits.push(...removeStatementEdits(sourceFile, calls));
  const specifiers = new Set(
    [...removed].flatMap((callee) => importSpecifierOf(ctx, callee as ts.Identifier) ?? [])
  );
  for (const specifier of specifiers) {
    if (!usesOfImport(ctx, specifier).every((use) => removed.has(use))) continue;
    const edit = removeImportEdit(sourceFile, specifier);
    if (edit) edits.push(edit);
  }
  if (edits.length === 0) return undefined;
  const description = `Replace ${name}() with /** @extension */ tags`;
  return {
    id: "registration-to-tag",
    description,
    preferred: true,
    safe: true,
    edits: joinTouchingEdits(edits),
  };
}

/** The node an `@extension` tag for `declaration` goes on. */
function taggable(declaration: ts.Declaration): ts.Statement | undefined {
  if (ts.isFunctionDeclaration(declaration) || ts.isModuleDeclaration(declaration)) {
    return declaration;
  }
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) {
    return undefined;
  }
  const list = declaration.parent;
  return ts.isVariableDeclarationList(list) &&
    list.declarations.length === 1 &&
    ts.isVariableStatement(list.parent)
    ? list.parent
    : undefined;
}
