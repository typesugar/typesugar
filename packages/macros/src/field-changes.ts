// remove-in 0.7.0: this file, which is TS9054 for derived fields
/**
 * TS9054: a derived field is now handled by an instance that typesugar 0.5
 * ignored. Only for the upgrade (PEP-073, "Moving to the tag").
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { TS9054 } from "@typesugar/core";
import { nameOf, type FieldInstance, type FieldUse } from "./field-instances.js";
import { declareShipped, handledBy, isComparedWhole } from "./field-warnings.js";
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
  const byInstance = new Map<FieldInstance["identity"], FieldUse[]>();
  for (const use of changed) {
    const { identity } = use.instance;
    byInstance.set(identity, [...(byInstance.get(identity) ?? []), use]);
  }
  const groups = [...byInstance.values()];
  const fieldsOf = (group: FieldUse[]): string => {
    const names = [...new Set(group.map((u) => `\`${u.field}\``))];
    const last = names.pop();
    return names.length > 0 ? `${names.join(", ")} and ${last} are` : `${last} is`;
  };
  const by = handledBy(typeclass);
  const builder = ctx
    .diagnostic(TS9054)
    .at(at)
    .withArgs({
      subject: fieldsOf(groups[0]),
      answer: `${by} ${nameOf(groups[0][0].instance)}`,
      before: "ignored it",
    });
  for (const group of groups.slice(1)) {
    builder.note(`${fieldsOf(group)} now ${by} ${nameOf(group[0].instance)}, which it ignored too`);
  }
  const isJson = typeclass.name === "Json";
  if (isJson) builder.note("JSON stored by an earlier version may no longer be read back");

  const form = isJson ? "form" : typeclass.name === "Eq" ? "comparison" : "behavior";
  const helps = [
    `To keep the new ${form}, do nothing. This warning goes in a later release`,
    ...groups.flatMap((group) => goBack(ctx, typeclass, group) ?? []),
  ];
  builder.help(...helps).emit();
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
