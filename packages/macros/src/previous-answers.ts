// remove-in 0.7.0: this file, which is TS9054 for values without a tag, and its calls
/**
 * TS9054: a use gets another instance than typesugar 0.5 gave it, or none. In 0.5
 * a value with only a type annotation was an instance too, and the nearest one was
 * used, not the best match (PEP-073, "Moving to the tag").
 *
 * What 0.5 used is asked of the lookup that it had, `resolveInstance`, with the
 * values without a tag ({@link withoutTags}). That reads what the sources declare,
 * and the live table of the companions that this pass has made. Instances are
 * compared by the declaration they stand for: `const eqText = eqString` is
 * `eqString`.
 */

import * as ts from "typescript";
import type { DiagnosticFix, MacroContext } from "@typesugar/core";
import { packageNameOfSourceFile, TS9054 } from "@typesugar/core";
import type { InstanceType } from "./generic-instance.js";
import { addTagFix } from "./instance-fixes.js";
import {
  choose,
  fittingFor,
  isNearest,
  isReadable,
  foundText,
  nameOf,
  placed,
  type ForArguments,
  type Found,
  type PlacedInstance,
} from "./instance-lookup.js";
import {
  betterMatchNote,
  declarationOf,
  isOfProject,
  lineOf,
  oldPackageOf,
  placeOf,
  soughtText,
} from "./instance-messages.js";
import {
  doInstanceWithoutTags,
  findInstanceForArguments,
  hasUntagged,
  resolveFromTypeclassHome,
  resolveInstance,
  resolveOperatorInstance,
  withoutTags,
  type InstanceMatch,
  type ResolutionResult,
  type ResolvedInstance,
} from "./instance-resolver.js";
import { isAutomatic } from "./instance-scanner.js";
import type { WantedArgument } from "./type-arguments.js";
import type { TypeclassRef } from "./typeclass-identity.js";

// ============================================================================
// What 0.5 used
// ============================================================================

function asPlaced(ctx: MacroContext, tc: TypeclassRef, resolved: ResolvedInstance): PlacedInstance {
  // The old lookup gives the type that was asked for as `forType`.
  const forType = resolved.declaredFor ?? resolved.forType;
  return placed(ctx, tc, { detectedVia: "type-annotation", ...resolved, forType });
}

/** Is `now` what 0.5 used, for sure? Asked first, because it needs no question to the type checker. */
function isSettled(ctx: MacroContext, { typeclass }: InstanceType, now: Found | undefined) {
  if (hasUntagged(ctx, typeclass)) return false;
  // 0.5 also took one for the type itself, but not before a nearer `Eq<number[]>` for a `Color[]`.
  if (now?.fit !== 3 || now.instance.place > 3) return false;
  const { generic, isReread } = now.instance.resolved;
  return !generic && !isReread && isNearest(ctx, typeclass, now.instance);
}

interface PreviousOptions {
  readonly exclude?: string;
  readonly useSite?: ts.Node;
  /** What a derive writes its code in or next to. */
  readonly within?: ts.Node;
  /** 0.5 looked for a `string` too, if nothing was for the literal type: `implicit()` did. */
  readonly isWidened?: boolean;
  /** That the best match is for the type itself doesn't say that 0.5 used it. */
  readonly isUnsettled?: boolean;
  /** 0.5's derived `Clone` took an instance for a similar type too. */
  readonly match?: InstanceMatch;
}

/** The one instance that 0.5 used where `now` is used, if that is another. */
export function previousInstance(
  ...asked: Parameters<typeof previousAnswer>
): PlacedInstance | undefined {
  const answer = previousAnswer(...asked);
  return typeof answer === "object" ? answer : undefined;
}

/**
 * What 0.5 used where `now` is used: the same, another instance, or none. It had
 * none where it called several "Ambiguous" too.
 */
export function previousAnswer(
  ctx: MacroContext,
  sought: InstanceType,
  now: Found | undefined,
  {
    exclude,
    useSite,
    within = useSite,
    isWidened = false,
    isUnsettled = false,
    match,
  }: PreviousOptions = {}
): PlacedInstance | "the same" | "none" {
  if (!isUnsettled && isSettled(ctx, sought, now)) return "the same";
  const { typeclass: tc, type } = sought;
  const look = (t: ts.Type): ResolutionResult =>
    resolveInstance(ctx, tc, t, undefined, exclude, useSite, match) ??
    (tc.symbol && resolveFromTypeclassHome(ctx, tc.symbol, tc, t).result);
  const base = isWidened ? ctx.typeChecker.getBaseTypeOfLiteralType(type) : type;
  const answer = withoutTags(() => look(type) ?? (base === type ? undefined : look(base)));
  if (answer?.kind !== "resolved") return "none";
  // 0.5 also took the companion of a type of another function, which can't be read here.
  if (!isReadable(ctx, answer, within)) return "the same";
  const previous = asPlaced(ctx, tc, answer);
  return previous.identity === now?.instance.identity ? "the same" : previous;
}

// ============================================================================
// The words
// ============================================================================

export interface ChangeText {
  readonly notes: readonly string[];
  readonly helps: readonly string[];
  readonly fix?: DiagnosticFix;
}

/** Why `previous` isn't used any more, and how to have it, or to keep `now`. */
export function changeText(
  ctx: MacroContext,
  sought: InstanceType,
  previous: PlacedInstance,
  now: Found | undefined,
  {
    nowText,
    typeText = ctx.typeChecker.typeToString(sought.type),
    isTagEnough = !now || winsWithTag(ctx, sought, previous, now),
    isAlone = true,
  }: {
    /** For something that isn't found by the lookup of instances: `Money.Eq`. */
    readonly nowText?: string;
    /** For a typeclass that is applied to several types: all of them. */
    readonly typeText?: string;
    /** A tag is all that `previous` lacks to be used. */
    readonly isTagEnough?: boolean;
    /** The message is about this change only, so "it" says which instance is meant. */
    readonly isAlone?: boolean;
  } = {}
): ChangeText {
  const { typeclass } = sought;
  const { resolved } = previous;
  const { origin } = resolved;
  const name = nameOf(previous);
  const used = nowText ?? (now && foundText(now));
  const declare = (value: string): string =>
    declarationOf(ctx, typeclass, typeText, value, [name, ...(used ? [used] : [])]);
  const old = oldPackageOf(ctx, previous);
  if (old) {
    return {
      notes: [
        `${name} in ${old.name} ${old.version} has no @impl tag. This version of typesugar needs one`,
      ],
      helps: [`Update ${old.name} to its latest version`],
    };
  }
  const isTagged = isAutomatic(resolved);
  const isOurs = !!origin && isOfProject(ctx, origin);
  const notes = isTagged
    ? []
    : [
        isOurs
          ? `${name} (${lineOf(origin)}) has no @impl tag`
          : `${name} in ${placeOf(previous)} has no @impl tag, and only its author can add one`,
      ];
  const takesTag = !isTagged && isOurs && isTagEnough;
  if (now && !isTagEnough) notes.push(betterMatchNote(ctx, now));
  const it = isTagged || !isAlone ? name : "it";
  const helps = [
    takesTag
      ? `To use ${it}, add /** @impl */ above it`
      : `To use ${it} here, declare: ${declare(name)}`,
  ];
  if (nowText) helps.push(`To keep ${nowText}, declare: ${declare(nowText)}`);
  if (now) {
    const { instance } = now;
    const isEnough = previous.place > 1 && instance.place > 2 && !instance.resolved.generic;
    const keep = foundText(now);
    helps.push(
      isEnough ? `To keep ${keep}, import it by name` : `To keep ${keep}, declare: ${declare(keep)}`
    );
  }
  return { notes, helps, fix: takesTag ? addTagFix(previous) : undefined };
}

/** Would `previous` be used in place of `now` if it had a tag? */
function winsWithTag(
  ctx: MacroContext,
  sought: InstanceType,
  previous: PlacedInstance,
  now: Found
): boolean {
  const fitting = fittingFor(ctx, sought, previous);
  if (!fitting) return false;
  const { best, tie } = choose(ctx, [fitting, now]);
  return !tie && best.instance === previous;
}

// ============================================================================
// Uses
// ============================================================================

/** What a `summon` or an `implicit()` asked for, and got. */
export interface Asked {
  readonly typeclass: TypeclassRef;
  readonly wanted: readonly WantedArgument[];
  readonly result: ForArguments;
  /** The instances that TS9053 has named as the ones not used. */
  readonly known: readonly PlacedInstance["identity"][];
  readonly exclude?: string;
  readonly target?: ts.Type;
  readonly isWidened?: boolean;
}

/** TS9054 for a `summon` or an `implicit()` at `at`. */
export function reportOtherInstance(
  ctx: MacroContext,
  at: ts.Node,
  { typeclass, wanted, result, known, exclude, target, isWidened }: Asked
): void {
  const { found, whole } = result;
  const type = found?.sought.type ?? wanted[0].type;
  if (!type || (!found && !whole)) return;
  const sought: InstanceType = { typeclass, type };
  const isSeveral = wanted.length > 1;
  const byFirst = (): PlacedInstance | undefined => {
    const isUnsettled = isSeveral || !!whole;
    const options = { exclude, useSite: at, isWidened, isUnsettled };
    const answer = previousInstance(ctx, sought, found, options);
    return whole && answer?.identity === asPlaced(ctx, typeclass, whole).identity
      ? undefined
      : answer;
  };
  const byAll = (): PlacedInstance | undefined =>
    previousForAll(ctx, at, { typeclass, wanted, result, known, exclude, target });
  // Of several types, 0.5's `summon` looked for the first alone, and `implicit()` for all of them
  // before that. A tag that gave no type was only asked for all.
  const previous = isSeveral
    ? ((isWidened ? byAll() : undefined) ?? byFirst())
    : (byFirst() ?? (whole ? byAll() : undefined));
  if (!previous || known.includes(previous.identity)) return;
  const now: Found = found ?? {
    sought,
    instance: asPlaced(ctx, typeclass, whole!),
    fit: 3,
    needs: [],
  };
  const all = wanted.map((w) => (w.type ? ctx.typeChecker.typeToString(w.type) : "unknown"));
  const typeText = found && wanted.length === 1 ? undefined : all.join(", ");
  report(ctx, at, changeText(ctx, sought, previous, now, { typeText }), {
    subject: `This ${typeText ? `${typeclass.name}<${typeText}>` : soughtText(ctx, sought)} is`,
    answer: foundText(now),
    before: `used ${nameOf(previous)}`,
  });
}

/** {@link previousInstance} for a typeclass that is applied to several types. */
function previousForAll(
  ctx: MacroContext,
  at: ts.Node,
  { typeclass: tc, wanted, result, exclude, target }: Asked
): PlacedInstance | undefined {
  const { found } = withoutTags(() =>
    findInstanceForArguments(ctx, tc, wanted, at, target, exclude)
  );
  if (!found || !isReadable(ctx, found.resolved, at)) return undefined;
  const previous = asPlaced(ctx, tc, found.resolved);
  const now = result.whole ? asPlaced(ctx, tc, result.whole) : result.found?.instance;
  return previous.identity === now?.identity ? undefined : previous;
}

function report(
  ctx: MacroContext,
  at: ts.Node,
  { notes, helps, fix }: ChangeText,
  words: Record<"subject" | "answer" | "before", string>
): void {
  const builder = ctx.diagnostic(TS9054).at(at).withArgs(words);
  for (const note of notes) builder.note(note);
  builder
    .help(...helps)
    .fix(fix)
    .emit();
}

/** A use that looks an instance up as 0.5 did, tags aside: an operator, or a method. */
export interface OtherUse {
  /** What is written: `===`, or `show()`. */
  readonly text: string;
  readonly candidates: readonly { readonly typeclass: TypeclassRef }[];
  /** The types to look for, in turn. */
  readonly types: readonly ts.Type[];
  /** What happens without an instance, if it isn't an error: `compares references`. */
  readonly native?: string;
  /** How to say that this is meant. */
  readonly keep?: string;
  /** Could 0.5 use this instance? */
  readonly fits?: (candidate: number, instance: ResolvedInstance) => boolean;
}

/** TS9054 for an operator or a method at `node` that gets another instance than it did, or none. */
export function reportOtherUse(
  ctx: MacroContext,
  at: ts.Node,
  node: ts.Expression,
  { text, candidates, types, native = "has no instance", keep, fits }: OtherUse
): void {
  const isAsked = (tc: TypeclassRef): boolean =>
    types.some((t) => t.flags & ts.TypeFlags.TypeParameter) || hasUntagged(ctx, tc);
  if (!candidates.some((c) => isAsked(c.typeclass))) return;
  const look = (tc: TypeclassRef): { type: ts.Type; answer: NonNullable<ResolutionResult> }[] => {
    for (const type of types) {
      const answer = resolveOperatorInstance(ctx, tc, type, node);
      if (answer) return [{ type, answer }];
    }
    return [];
  };
  const before = withoutTags(() =>
    candidates.flatMap(({ typeclass }, i) => look(typeclass).map((a) => ({ ...a, typeclass, i })))
  );
  // Two typeclasses with an instance, or two instances: 0.5 refused that.
  const [first, ...others] = before;
  if (!first || others.length > 0 || first.answer.kind !== "resolved") return;
  if (fits && !fits(first.i, first.answer)) return;
  const { typeclass, type } = first;
  const previous = asPlaced(ctx, typeclass, first.answer);
  const [now] = look(typeclass);
  if (now?.answer.kind === "ambiguous") return;
  const other = now && asPlaced(ctx, typeclass, now.answer);
  if (other?.identity === previous.identity) return;
  const sought: InstanceType = { typeclass, type };
  const change = changeText(
    ctx,
    sought,
    previous,
    other && { sought, instance: other, fit: 1, needs: [] },
    { isTagEnough: true }
  );
  const helps = [...change.helps, ...(!other && keep ? [keep] : [])];
  report(
    ctx,
    at,
    { ...change, helps },
    {
      subject: `This ${text}`,
      answer: other ? `uses ${nameOf(other)}` : native,
      before: `used ${nameOf(previous)}`,
    }
  );
}

/** TS9054 for a comprehension that combines its steps with another instance than it did, or none.
 * Returns whether there was a warning. */
export function reportOtherInDo(
  ctx: MacroContext,
  at: ts.Node,
  {
    text,
    typeclass,
    brand,
    valueType,
    now,
  }: {
    /** `let:` */
    readonly text: string;
    readonly typeclass: TypeclassRef;
    readonly brand: string;
    readonly valueType?: ts.Type;
    /** The instance that is used now. */
    readonly now?: { readonly exportName: string; readonly resolved?: ResolvedInstance };
  }
): boolean {
  const answer = doInstanceWithoutTags(ctx, typeclass, brand, valueType);
  if (!answer) return false;
  const previous = asPlaced(ctx, typeclass, answer);
  if (now?.resolved && asPlaced(ctx, typeclass, now.resolved).identity === previous.identity) {
    return false;
  }
  const { notes, helps, fix } = changeText(
    ctx,
    { typeclass, type: answer.forType },
    previous,
    undefined
  );
  const keep = `To keep ${now?.exportName ?? "this"}, do nothing. This warning goes in a later release`;
  report(
    ctx,
    at,
    { notes, helps: [...(fix ? helps : []), keep], fix },
    {
      subject: `This ${text}`,
      answer: now ? `uses ${now.exportName}` : `has no ${typeclass.name}`,
      before: `used ${answer.exportName}`,
    }
  );
  return true;
}

/** A `Destructure` for a constructor: `match` finds these by the constructor's name. */
export interface NamedInstance {
  readonly exportName: string;
  readonly declaration: ts.VariableDeclaration;
}

/** TS9054 for a pattern at `at` that reads its value with another instance than it did, or none. */
export function reportOtherNamed(
  ctx: MacroContext,
  at: ts.Expression,
  {
    text,
    typeclass,
    typeText,
    previous,
    now,
    native,
  }: {
    /** `Point(...)` */
    readonly text: string;
    readonly typeclass: TypeclassRef;
    /** What the typeclass is applied to, as the instance's annotation has it. */
    readonly typeText?: string;
    readonly previous: NamedInstance;
    readonly now?: NamedInstance;
    /** What happens without an instance. */
    readonly native: string;
  }
): void {
  const type = ctx.typeChecker.getTypeAtLocation(at);
  const sought: InstanceType = { typeclass, type };
  const asInstance = ({ exportName, declaration }: NamedInstance): PlacedInstance => {
    const file = declaration.getSourceFile();
    return asPlaced(ctx, typeclass, {
      kind: "resolved",
      typeclassName: typeclass.name,
      forType: type,
      forTypeString: typeText ?? text,
      exportName,
      sourceModule: file.fileName,
      source: file === ctx.sourceFile ? "local-scope" : "module-scan",
      importSpecifier: packageNameOfSourceFile(file),
      origin: declaration,
    });
  };
  const { notes, helps, fix } = changeText(ctx, sought, asInstance(previous), undefined, {
    typeText,
  });
  const keep = `To keep ${now?.exportName ?? "this"}, do nothing. This warning goes in a later release`;
  report(
    ctx,
    at,
    { notes, helps: [...helps, keep], fix },
    {
      subject: `This ${text}`,
      answer: now ? `uses ${now.exportName}` : native,
      before: `used ${previous.exportName}`,
    }
  );
}
