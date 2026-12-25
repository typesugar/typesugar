// remove-in 0.7.0: this file, which is TS9054 for derived fields
/**
 * TS9054: a derived field is now handled by an instance that typesugar 0.5
 * ignored. Only for the upgrade (PEP-073, "Moving to the tag").
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { isSyntheticNode, TS9054 } from "@typesugar/core";
import type { FieldUse } from "./field-instances.js";
import {
  byInstance,
  declareShipped,
  fieldsAre,
  handledBy,
  isComparedWhole,
} from "./field-warnings.js";
import { nameOf } from "./instance-lookup.js";
import type { TypeclassRef } from "./typeclass-identity.js";

/** One warning for the derive at `at`, for all the fields that have changed. */
export function reportFieldChanges(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  uses: readonly FieldUse[]
): void {
  // TS9053 names the instance of the others already.
  const changed = uses.filter((u) => u.isNew && !u.instead);
  if (changed.length === 0) return;
  const groups = byInstance(changed);
  const by = handledBy(typeclass);
  const builder = ctx
    .diagnostic(TS9054)
    .at(at)
    .withArgs({
      subject: fieldsAre(groups[0]),
      answer: `${by} ${nameOf(groups[0][0].instance)}`,
      before: "ignored it",
    });
  for (const group of groups.slice(1)) {
    builder.note(
      `${fieldsAre(group)} now ${by} ${nameOf(group[0].instance)}, which it ignored too`
    );
  }
  const isJson = typeclass.name === "Json";
  if (isJson) builder.note("JSON stored by an earlier version may no longer be read back");

  const form = isJson ? "form" : typeclass.name === "Eq" ? "comparison" : "behavior";
  const helps = [
    `To keep the new ${form}, do nothing. This warning goes in a later release`,
    ...groups.flatMap((group) => declareAbove(ctx, at, typeclass, group[0]) ?? []),
    ...groups.flatMap((group) => goBack(ctx, typeclass, group) ?? []),
  ];
  builder.help(...helps).emit();
}

/**
 * What to do when the instance stands below the derive in its file: 0.5.0 did
 * without it, and now the derived code reads it, which throws until the file has
 * come to it. PEP-073's Wave 1 finds the uses that run too early.
 */
function declareAbove(
  ctx: MacroContext,
  at: ts.Node,
  { name }: TypeclassRef,
  { instance }: FieldUse
): string | undefined {
  const { origin, source } = instance.resolved;
  const derive = ts.getOriginalNode(at);
  const isBelow =
    source === "local-scope" && !!origin && !isSyntheticNode(derive) && derive.pos < origin.pos;
  if (!isBelow) return undefined;
  // `at` is the name of the type with the derive, or a call: a class around that isn't what is derived.
  const { parent } = derive;
  const isTypeName =
    (ts.isInterfaceDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent)) &&
    parent.name === derive;
  const used = isTypeName ? `\`${parent.name.text}.${name}\`` : "the derived instance";
  return `If ${used} is used while this file loads, declare \`${nameOf(instance)}\` above it`;
}

/** How to have the fields of `group` handled as they were, or undefined if there is no short way. */
function goBack(ctx: MacroContext, typeclass: TypeclassRef, [use]: FieldUse[]): string | undefined {
  const { instance } = use;
  const isElement = !isComparedWhole(ctx, instance.resolved.declaredFor ?? use.type);
  const to =
    typeclass.name === "Eq"
      ? `To go back to ${isElement ? "comparing each element" : "==="}`
      : typeclass.name === "Json"
        ? "To go back to the old form"
        : "To go back";
  const file = instance.resolved.origin?.getSourceFile();
  const isOfProject =
    !!file && !file.isDeclarationFile && !ctx.program.isSourceFileFromExternalLibrary(file);
  if (isOfProject) return `${to}, remove the @impl tag from ${nameOf(instance)}`;
  const declare = declareShipped(ctx, typeclass, instance);
  return declare && `${to}, ${declare}`;
}
