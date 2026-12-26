// remove-in 0.7.0: this file, which is TS9054 for derived fields
/**
 * TS9054: a derived field is now handled by an instance that typesugar 0.5
 * ignored. Only for the upgrade (PEP-073, "Moving to the tag").
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import { isSyntheticNode, TS9054 } from "@typesugar/core";
import { adviceFor, alone, type Target, type Use } from "./advice.js";
import { typeOfGoal, type FieldChange, type FieldUse } from "./field-instances.js";
import {
  byInstance,
  declareShipped,
  fieldsAre,
  fieldsGet,
  handledBy,
  isChanged,
  isComparedWhole,
  type FieldReport,
} from "./field-warnings.js";
import { fittingInstances, foundText, nameOf } from "./instance-lookup.js";
import { allOf } from "./instance-messages.js";
import { changeText, type ChangeText } from "./previous-answers.js";
import type { TypeclassRef } from "./typeclass-identity.js";

/** One warning for the derive at `at`, for all the fields that have changed. */
export function reportFieldChanges(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  report: FieldReport
): void {
  const { fieldUses: uses = [] } = report;
  // TS9053 names the instance of the others already.
  const changed = uses.filter((u) => u.isNew && !u.instead);
  const groups = byInstance(changed);
  const by = handledBy(typeclass);
  const replaced = replacedInstances(ctx, typeclass, report, groups.length);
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
    ...groups.flatMap((group) => goBack(ctx, typeclass, group, report) ?? []),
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
  report: FieldReport,
  /** How many other changes the message tells of. */
  others: number
): Replaced[] {
  const { fieldUses: uses = [], fieldChanges = [] } = report;
  const groups = new Map<string, FieldChange[]>();
  for (const change of fieldChanges) {
    const use = uses.find((u) => u.field === change.field);
    const { instead } = use ?? {};
    if (typeof instead === "object" && instead.instance.identity === change.previous.identity) {
      continue;
    }
    if (!isChanged(change, uses)) continue;
    const now = change.now ?? use?.found;
    const by = now ? foundText(now) : (change.nowText ?? "the derive itself");
    const key = `${by}\0${nameOf(change.previous)}`;
    groups.set(key, [...(groups.get(key) ?? []), { ...change, now }]);
  }
  const isAlone = groups.size + others === 1;
  return [...groups].map(([key, fields]) => {
    const [{ type, goal, previous, now, nowText }] = fields;
    // `Money.Eq`, which the derive writes without looking for an instance.
    const own = nowText
      ? fittingInstances(ctx, typeclass, goal).find((f) => nameOf(f.instance) === nowText)
      : undefined;
    const target: Target | undefined = now ?? (own && alone(own.instance));
    const known = [previous, target?.instance];
    const use: Use = {
      typeclass,
      types: [typeOfGoal(ctx, goal, type, known)],
      gets: (wanted) => {
        const other = wanted?.instance.identity === previous.identity ? target : alone(previous);
        return fieldsGet(report, fields, other?.instance.identity, isStillChanged)(wanted);
      },
    };
    return {
      fields,
      answer: `${handledBy(typeclass)} ${key.split("\0")[0]}`,
      before: `used ${nameOf(previous)}`,
      change: changeText(ctx, use, previous, target, { isAlone }),
    };
  });
}

/** Would there still be a warning for `field`? */
function isStillChanged(
  { fieldUses = [], fieldChanges = [] }: FieldReport,
  field: string
): boolean {
  return fieldChanges.some((c) => c.field === field && isChanged(c, fieldUses));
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
function goBack(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  group: readonly FieldUse[],
  report: FieldReport
): string | undefined {
  const [{ instance, type }] = group;
  const isElement = !isComparedWhole(ctx, instance.resolved.declaredFor ?? type);
  const to =
    typeclass.name === "Eq"
      ? `To go back to ${isElement ? "comparing each element" : "==="}`
      : typeclass.name === "Json"
        ? "To go back to the old form"
        : "To go back";
  const gets = fieldsGet(report, group, instance.identity, isStillChanged);
  const untag = adviceFor(ctx, { typeclass, types: [], gets }, undefined, { to, now: instance }, [
    "untag",
  ]);
  return untag?.help ?? declareShipped(ctx, typeclass, instance, to, gets);
}
