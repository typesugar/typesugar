/**
 * `registerExtension("T", f)` and `registerExtensions("T", Obj)` are retired
 * (TS9232): the declaration carries the `@extension` tag instead.
 */

import * as ts from "typescript";
import {
  importSpecifierOf,
  isProgramFile,
  isSyntheticNode,
  joinTouchingEdits,
  jsDocTagEdit,
  removeCodeEdits,
  reportRetiredName,
  usesOfImport,
  type DiagnosticFix,
  type FixEdit,
  type MacroContext,
} from "@typesugar/core";
import {
  extensionObjectProblem,
  hasExtensionMarker,
  isTypesugarRegistrationCallee,
  localExtensionDeclarations,
  type LocalExtensionDeclaration,
} from "./extension-imports.js";

type Registration = "registerExtension" | "registerExtensions";

export function reportRetiredRegistration(
  ctx: MacroContext,
  call: ts.CallExpression,
  name: Registration
): void {
  reportRetiredName(ctx, call.expression, name, () => {
    const arg = call.arguments[1];
    const isImported = arg && !isSyntheticNode(arg) && isImport(declarationOf(ctx, arg));
    return {
      form: `\`${name}\``,
      instead: isImported
        ? "delete the call, it does nothing for an import"
        : "write `/** @extension */` on the declaration",
      help: isImported
        ? "Delete the call. A function that a file imports is an extension method in it " +
          "already, and so are those of an object with `/** @extension */` on its import."
        : "Put `/** @extension */` before the declaration of what this call registers, " +
          "and delete the call. The first declaration in the file wins where two have " +
          "the same method.",
      fix: registrationFix(ctx),
    };
  });
}

function declarationOf(
  { typeChecker }: Pick<MacroContext, "typeChecker">,
  name: ts.Node
): ts.Declaration | undefined {
  return typeChecker.getSymbolAtLocation(name)?.declarations?.[0];
}

function isImport(declaration: ts.Declaration | undefined): boolean {
  return (
    declaration !== undefined &&
    (ts.isImportSpecifier(declaration) ||
      ts.isImportClause(declaration) ||
      ts.isNamespaceImport(declaration))
  );
}

/** Something that gives methods, and the names that say where in the file: `now`, and with the fix. */
interface Provider {
  provider: LocalExtensionDeclaration;
  now: ts.Node;
  then: ts.Node;
}

/**
 * Tags what the file's calls register, and deletes them. One fix for both
 * functions: which provider of a method is first depends on all the calls.
 */
function registrationFix(ctx: MacroContext): DiagnosticFix | undefined {
  if (!isProgramFile(ctx)) return undefined;
  const { sourceFile, typeChecker } = ctx;
  const tags = new Map<ts.Node, FixEdit>();
  const removed = new Set<ts.Node>();
  const calls: ts.Statement[] = [];
  const providers: Provider[] = [];
  for (const provider of localExtensionDeclarations(sourceFile)) {
    const { registeredBy, registeredAs, name: arg } = provider;
    if (registeredBy && !isTypesugarRegistrationCallee(typeChecker, registeredBy, registeredAs!)) {
      continue;
    }
    const declaration = declarationOf(ctx, arg);
    // The call does nothing: a file gets another file's extensions from its imports.
    const isImported = isImport(declaration);
    const entry: Provider = { provider, now: arg, then: arg };
    if (!isImported) providers.push(entry);
    if (!registeredBy || !declaration) continue;
    if (!isImported) {
      const target = taggable(ctx, declaration, arg, registeredAs!);
      if (!target) continue;
      if (!hasExtensionMarker(target)) {
        const edit = jsDocTagEdit(sourceFile, target, ["@extension"]);
        if (!edit) continue;
        tags.set(target, edit);
      }
      entry.then = ts.getNameOfDeclaration(declaration)!;
    }
    removed.add(registeredBy);
    calls.push(registeredBy.parent.parent as ts.Statement);
  }
  // The first provider of a method wins.
  const supplied = providers.map(({ provider }) => methodsOf(typeChecker, provider));
  const isReordered = providers.some((a, i) =>
    providers.some(
      (b, j) =>
        a.now.pos < b.now.pos &&
        a.then.pos > b.then.pos &&
        supplied[i].some((method) => supplied[j].includes(method))
    )
  );
  const specifiers = new Set(
    [...removed].flatMap((callee) => importSpecifierOf(ctx, callee as ts.Identifier) ?? [])
  );
  const unused = [...specifiers].filter((s) => usesOfImport(ctx, s).every((u) => removed.has(u)));
  const removals = removeCodeEdits(sourceFile, calls, unused);
  if (calls.length === 0 || isReordered || !removals) return undefined;
  return {
    id: "registration-to-tag",
    description:
      tags.size > 0
        ? "Replace the registrations with /** @extension */ tags"
        : "Delete the registrations, which do nothing here",
    preferred: true,
    safe: true,
    edits: joinTouchingEdits([...tags.values(), ...removals]),
  };
}

function methodsOf(checker: ts.TypeChecker, provider: LocalExtensionDeclaration): string[] {
  const { isObject, members, name } = provider;
  if (isObject === false) return [name.text];
  if (members) return [...members];
  return [
    name.text,
    ...checker
      .getTypeAtLocation(name)
      .getProperties()
      .map((p) => p.name),
  ];
}

/** The statement on which an `@extension` tag does what registering `arg` does. */
function taggable(
  ctx: MacroContext,
  declaration: ts.Declaration,
  arg: ts.Identifier,
  registeredBy: Registration
): ts.Statement | undefined {
  const checker = ctx.typeChecker;
  const type = checker.getTypeAtLocation(arg);
  const [signature] = type.getCallSignatures();
  if ((signature !== undefined) !== (registeredBy === "registerExtension")) return undefined;
  // A function without a receiver, which the tag's reader refuses.
  if (signature?.getParameters().length === 0) return undefined;
  if (ts.isFunctionDeclaration(declaration)) {
    // Merged with a namespace, the tag would be the namespace's as well.
    const all = checker.getSymbolAtLocation(arg)!.declarations!;
    return all.every(ts.isFunctionDeclaration) ? declaration : undefined;
  }
  if (ts.isModuleDeclaration(declaration)) {
    // The tag covers the functions that this one declaration exports.
    const isCovered = ({ valueDeclaration: member }: ts.Symbol): boolean =>
      member !== undefined &&
      ts.isFunctionDeclaration(member) &&
      member.parent === declaration.body;
    return type.getProperties().every(isCovered) ? declaration : undefined;
  }
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) {
    return undefined;
  }
  if (!signature && extensionObjectProblem(ctx, declaration, type)) return undefined;
  const list = declaration.parent;
  return ts.isVariableDeclarationList(list) &&
    (list.flags & ts.NodeFlags.Const) !== 0 &&
    list.declarations.length === 1 &&
    ts.isVariableStatement(list.parent)
    ? list.parent
    : undefined;
}
