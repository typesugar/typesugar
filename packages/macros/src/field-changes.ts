// remove-in 0.7.0: this file, which is TS9054 for derived fields
/**
 * TS9054: a derived field is now handled by an instance that typesugar 0.5
 * ignored. Only for the upgrade (PEP-073, "Moving to the tag").
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { isSyntheticNode, TS9054 } from "@typesugar/core";
import type { FieldChange, FieldUse } from "./field-instances.js";
import {
  byInstance,
  declareShipped,
  fieldsAre,
  handledBy,
  isComparedWhole,
} from "./field-warnings.js";
import { foundText, nameOf } from "./instance-lookup.js";
import { allOf } from "./instance-messages.js";
import { changeText, type ChangeText } from "./previous-answers.js";
import type { TypeclassRef } from "./typeclass-identity.js";

/** One warning for the derive at `at`, for all the fields that have changed. */
export function reportFieldChanges(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  uses: readonly FieldUse[],
  others: readonly FieldChange[]
): void {
  // TS9053 names the instance of the others already.
  const changed = uses.filter((u) => u.isNew && !u.instead);
  const groups = byInstance(changed);
  const by = handledBy(typeclass);
  const replaced = replacedInstances(ctx, typeclass, uses, others, groups.length);
  const [first, ...rest] = [
    ...groups.map((group) => {
      const answer = `${by} ${nameOf(group[0].instance)}`;
      const text = `${fieldsAre(group)} now ${answer}, which it ignored too`;
      return { subject: fieldsAre(group), answer, before: "ignored it", text };
    }),
    ...replaced.map(({ fields, answer, before }) => {
      const subject = fieldsAre(fields);
      return { subject, answer, before, text: `${subject} now ${answer}. It ${before}` };
    }),
  ];
  if (!first) return;
  const { subject, answer, before } = first;
  const builder = ctx.diagnostic(TS9054).at(at).withArgs({ subject, answer, before });
  for (const { text } of rest) builder.note(text);
  for (const note of new Set(replaced.flatMap((r) => r.change.notes))) builder.note(note);
  const isJson = typeclass.name === "Json";
  if (isJson) builder.note("JSON stored by an earlier version may no longer be read back");

  const form = isJson ? "form" : typeclass.name === "Eq" ? "comparison" : "behavior";
  const helps = [
    ...(groups.length > 0
      ? [`To keep the new ${form}, do nothing. This warning goes in a later release`]
      : []),
    ...groups.flatMap((group) => declareAbove(ctx, at, typeclass, group[0]) ?? []),
    ...groups.flatMap((group) => goBack(ctx, typeclass, group) ?? []),
    ...new Set(replaced.flatMap((r) => r.change.helps)),
  ];
  builder
    .help(...helps)
    .fix(allOf(replaced.flatMap((r) => r.change.fix ?? [])))
    .emit();
}

/** Fields that 0.5.0 handled by one instance, and what handles them now. */
interface Replaced {
  readonly fields: readonly FieldChange[];
  readonly answer: string;
  readonly before: string;
  readonly change: ChangeText;
}

/** `changes` by what was used and what is, without those that TS9053 has told of. */
function replacedInstances(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  uses: readonly FieldUse[],
  changes: readonly FieldChange[],
  /** How many other changes the message tells of. */
  others: number
): Replaced[] {
  const groups = new Map<string, FieldChange[]>();
  for (const change of changes) {
    const use = uses.find((u) => u.field === change.field);
    const { instead } = use ?? {};
    if (typeof instead === "object" && instead.instance.identity === change.previous.identity) {
      continue;
    }
    // One for `A | null` gave way to that for `A`.
    const now = change.now ?? use?.found;
    if (now?.instance.identity === change.previous.identity) continue;
    const by = now ? foundText(now) : (change.nowText ?? "the derive itself");
    const key = `${by}\0${nameOf(change.previous)}`;
    groups.set(key, [...(groups.get(key) ?? []), { ...change, now }]);
  }
  const isAlone = groups.size + others === 1;
  return [...groups].map(([key, fields]) => {
    const [{ type, typeText, previous, now, nowText }] = fields;
    return {
      fields,
      answer: `${handledBy(typeclass)} ${key.split("\0")[0]}`,
      before: `used ${nameOf(previous)}`,
      change: changeText(ctx, { typeclass, type }, previous, now, { nowText, typeText, isAlone }),
    };
  });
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
