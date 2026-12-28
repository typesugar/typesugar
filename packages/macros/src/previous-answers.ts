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
import { EXACT } from "./type-matching.js";
import type { DiagnosticFix, MacroContext } from "@typesugar/core";
import {
  isSyntheticNode,
  isWrittenChain,
  packageNameOfSourceFile,
  sourceTextOf,
  TS9054,
} from "@typesugar/core";
import {
  adviceFor,
  alone,
  isOfProject,
  isSameTarget,
  type Target,
  type Use,
  type Way,
} from "./advice.js";
import { tryDeriveViaGeneric } from "./auto-derive.js";
import { type InstanceType, soughtText } from "./generic-instance.js";
import {
  fitsBetter,
  fittingFor,
  foundText,
  instanceDeclaredAt,
  isNearest,
  nameOf,
  othersOf,
  placedAs,
  type ForArguments,
  type Found,
  type PlacedInstance,
} from "./instance-lookup.js";
import {
  betterMatchNote,
  isForText,
  lineOf,
  listed,
  oldPackageOf,
  placeOf,
} from "./instance-messages.js";
import {
  baseTypeName,
  brandMatchesForType,
  declaringModule,
  doInstanceWithoutTags,
  findInstanceForArguments,
  hasUntagged,
  isReadable,
  isSameTypeIdentity,
  resolveDoNotationInstance,
  resolveInModules,
  resolveInstance,
  resolveOperatorInstance,
  type InstanceMatch,
  type ResolutionResult,
  type ResolvedInstance,
} from "./instance-resolver.js";
import { isAutomatic } from "./instance-scanner.js";
import type { InstanceUse } from "./instance-use.js";
import { withoutThis } from "./same-type.js";
import { withoutTags } from "./supposed.js";
import { typeFunctionResult } from "./type-declarations.js";
import { sameTypeclassRef, type TypeclassRef } from "./typeclass-identity.js";

// ============================================================================
// What 0.5 used
// ============================================================================

/** Is `now` what 0.5 used, for sure? Asked first, because it needs no question to the type checker. */
function isSettled(
  ctx: MacroContext,
  { typeclass, type }: InstanceType,
  now: Found | undefined
): boolean {
  if (hasUntagged(ctx, typeclass)) return false;
  // 0.5 also took one for the type itself, but not before a nearer `Eq<number[]>` for a `Color[]`.
  if (now?.fit !== EXACT || now.instance.place > 3) return false;
  const { forType, generic, isReread } = now.instance.resolved;
  if (generic || isReread || !isNearest(ctx, typeclass, now.instance)) return false;
  // `type Bag = Record<string, any>` was another type to 0.5, which then took the first that fits.
  return isSameTypeIdentity(ctx.typeChecker, type, forType);
}

interface PreviousOptions {
  readonly exclude?: string;
  readonly at?: ts.Node;
  /** What a derive writes its code in or next to. */
  readonly within?: ts.Node;
  /** 0.5 looked for a `string` too, if nothing was for the literal type: `implicit()` did. */
  readonly isWidened?: boolean;
  /** That the best match is for the type itself doesn't say that 0.5 used it. */
  readonly isUnsettled?: boolean;
  /** 0.5's derived `Clone` took an instance for a similar type too. */
  readonly match?: InstanceMatch;
  /** 0.5 didn't look in the typeclass's package: for a method. */
  readonly isNearOnly?: boolean;
}

/** The one instance that 0.5 used where `now` is used, if that is another. */
function previousInstance(...asked: Parameters<typeof previousAnswer>): PlacedInstance | undefined {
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
    at,
    within = at,
    isWidened = false,
    isUnsettled = false,
    match,
    isNearOnly = false,
  }: PreviousOptions = {}
): PlacedInstance | "the same" | "none" {
  if (!isUnsettled && isSettled(ctx, sought, now)) return "the same";
  const { typeclass: tc, type } = sought;
  const look = (t: ts.Type): ResolutionResult =>
    resolveInstance(ctx, tc, t, undefined, exclude, at, match) ??
    // 0.5 didn't look in the `/instances` of other packages.
    (isNearOnly ? undefined : resolveInModules(ctx, declaringModule(ctx, tc), tc, t));
  const base = isWidened ? ctx.typeChecker.getBaseTypeOfLiteralType(type) : type;
  const answer = withoutTags(
    ctx.program,
    () => look(type) ?? (base === type ? undefined : look(base))
  );
  if (answer?.kind !== "resolved") return "none";
  // 0.5 also took the companion of a type of another function, which can't be read here.
  if (!isReadable(ctx, answer, within)) return "the same";
  const previous = placedAs(ctx, tc, answer);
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

/** Why `previous` isn't used any more, and how to have it, or to keep `now`, where a line does that. */
export function changeText(
  ctx: MacroContext,
  use: Use,
  previous: PlacedInstance,
  now: Target | undefined,
  {
    isAlone = true,
    ways,
    nowOf = use.typeclass,
  }: {
    /** The message is about this change only, so "it" says which instance is meant. */
    readonly isAlone?: boolean;
    /** The ways to have `previous`, if not all can be tried. */
    readonly ways?: readonly Way[];
    /** What `now` is of, if that is another typeclass than the one of `previous`. */
    readonly nowOf?: TypeclassRef;
  } = {}
): ChangeText {
  const { typeclass } = use;
  const { resolved } = previous;
  const { origin } = resolved;
  const name = nameOf(previous);
  const used = now && foundText(now);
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
  const taken = [name, ...(used ? [used] : [])];
  const to = `To use ${isTagged || !isAlone ? name : "it"}`;
  const back = adviceFor(
    ctx,
    use,
    alone(previous),
    { to, where: "here", taken, now: now?.instance },
    ways
  );
  if (!back) {
    // Nothing says what to write, so what each is for has to say why.
    const each = [previous, ...(now ? [now.instance] : [])];
    notes.push(listed(each.map((i) => isForText(ctx, typeclass, i))));
  } else if (now && back.way !== "tag") {
    notes.push(...isBetter(ctx, use, previous, now));
  }
  const kept = { ...use, typeclass: nowOf };
  const keep =
    now && adviceFor(ctx, kept, now, { to: `To keep ${used}`, taken }, ["import", "declare"]);
  return {
    notes,
    helps: [back, keep].flatMap((advice) => advice?.help ?? []),
    fix: back?.fix,
  };
}

/** Says that `now` is a better match than `previous`, if it is. */
function isBetter(
  ctx: MacroContext,
  { typeclass, types: [type], others }: Use,
  previous: PlacedInstance,
  now: Target
): string[] {
  const fits = (i: PlacedInstance) => type && fittingFor(ctx, { typeclass, type, others }, i);
  const [before, after] = [fits(previous), fits(now.instance)];
  return after && (!before || fitsBetter(after, before)) ? [betterMatchNote(ctx, after)] : [];
}

// ============================================================================
// Uses
// ============================================================================

type Asked = Pick<InstanceUse, "typeclass" | "wanted" | "again" | "before">;

/** TS9054 for what is `asked` at `at`, which got `result`. */
export function reportOtherInstance(
  ctx: MacroContext,
  at: ts.Node,
  asked: Asked,
  result: ForArguments,
  /** The instances that TS9053 has named as the ones not used. */
  known: readonly PlacedInstance["identity"][] = []
): void {
  const { typeclass, wanted, before: { target, isWidened } = {} } = asked;
  const { previous, now } = previousFor(ctx, at, asked, result);
  const [{ type }] = wanted;
  if (now && type && withoutThis(ctx.typeChecker, type) !== type) {
    // `summon<Show<this>>()` was an error.
    if (!isWidened || !isDerivable(ctx, typeclass, type)) return;
    const [subject, before] = [`This ${soughtText(ctx, now.sought)} is`, "derived one here"];
    report(ctx, at, { notes: [], helps: [] }, { subject, answer: foundText(now), before });
    return;
  }
  if (!previous || !now || known.includes(previous.identity)) return;
  const all = wanted.map((w) => (w.type ? ctx.typeChecker.typeToString(w.type) : "unknown"));
  const typeText = result.kind === "found" && wanted.length === 1 ? undefined : all.join(", ");
  const use: Use = {
    typeclass,
    types: [now.sought.type, ...wanted.slice(1).map((w) => w.type)],
    others: othersOf(ctx, typeclass, wanted, target),
    gets: (one) => {
      const then = previousFor(ctx, at, asked, asked.again());
      return !!one && !!then.now && !then.previous && isSameTarget(then.now, one);
    },
  };
  const what = typeText ? `${typeclass.name}<${typeText}>` : soughtText(ctx, now.sought);
  report(ctx, at, changeText(ctx, use, previous, now), {
    subject: `This ${what} is`,
    answer: foundText(now),
    before: `used ${nameOf(previous)}`,
  });
}

/** Could 0.5 derive a `typeclass` for `this`? It found no instance for that type, and derived one. */
function isDerivable(ctx: MacroContext, typeclass: TypeclassRef, { symbol }: ts.Type): boolean {
  const { name } = symbol;
  return !!tryDeriveViaGeneric(ctx, typeclass, name, undefined, undefined, symbol).expression;
}

/** What the lookup of `asked` found, and what 0.5 did, if that is another. */
function previousFor(
  ctx: MacroContext,
  at: ts.Node,
  { typeclass, wanted, before: { exclude, target, isWidened } = {} }: Asked,
  result: ForArguments
): { readonly now?: Found; readonly previous?: PlacedInstance } {
  const now = foundOf(ctx, { typeclass, type: wanted[0].type }, result);
  if (!now) return {};
  const { sought } = now;
  const found = result.kind === "found" ? now : undefined;
  const whole = !found;
  const isSeveral = wanted.length > 1;
  const byFirst = (): PlacedInstance | undefined => {
    const isUnsettled = isSeveral || !!whole;
    const options = { exclude, at, isWidened, isUnsettled };
    const answer = previousInstance(ctx, sought, found, options);
    return whole && answer?.identity === now.instance.identity ? undefined : answer;
  };
  const byAll = (): PlacedInstance | undefined => {
    const before = withoutTags(ctx.program, () =>
      findInstanceForArguments(ctx, typeclass, wanted, { target, exclude })
    );
    if (before.kind !== "whole" || !isReadable(ctx, before.resolved, at)) return undefined;
    const previous = placedAs(ctx, typeclass, before.resolved);
    return previous.identity === now.instance.identity ? undefined : previous;
  };
  // Of several types, 0.5's `summon` looked for the first alone, and `implicit()` for all of them
  // before that. A tag that gave no type was only asked for all.
  const previous = isSeveral
    ? ((isWidened ? byAll() : undefined) ?? byFirst())
    : (byFirst() ?? (whole ? byAll() : undefined));
  return { now, previous };
}

/** What `result` found, or undefined for an error. */
export function foundOf(
  ctx: MacroContext,
  { typeclass, type }: { readonly typeclass: TypeclassRef; readonly type: ts.Type | undefined },
  result: ForArguments
): Found | undefined {
  if (result.kind === "found") return result.found;
  if (result.kind !== "whole" || !type) return undefined;
  const instance = placedAs(ctx, typeclass, result.resolved);
  return { sought: { typeclass, type }, instance, fit: EXACT, needs: [] };
}

export function report(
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

/** An operator, which looks an instance up as 0.5 did, tags aside. */
interface OtherUse {
  /** What is written: `===`. */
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

/** TS9054 for an operator at `node` that gets another instance than it did, or none. */
export function reportOtherUse(
  ctx: MacroContext,
  at: ts.Node,
  node: ts.Expression,
  asked: OtherUse
): void {
  const { text, candidates, types, native = "has no instance", keep } = asked;
  const isAsked = (tc: TypeclassRef): boolean =>
    types.some((t) => t.flags & ts.TypeFlags.TypeParameter) || hasUntagged(ctx, tc);
  if (!candidates.some((c) => isAsked(c.typeclass))) return;
  const { typeclass, type, previous, now } = usedBy(ctx, node, asked) ?? {};
  if (!typeclass || !type || !previous || now?.identity === previous.identity) return;
  const use: Use = {
    typeclass,
    types: [type],
    gets: (one) => {
      const answer = resolveOperatorInstance(ctx, typeclass, type, node);
      if (answer?.kind !== "resolved") return false;
      const then = placedAs(ctx, typeclass, answer).identity;
      const before = usedBy(ctx, node, asked)?.previous.identity ?? then;
      return then === one?.instance.identity && before === then;
    },
  };
  const change = changeText(ctx, use, previous, now && alone(now));
  const helps = [...change.helps, ...(!now && keep ? [keep] : [])];
  report(
    ctx,
    at,
    { ...change, helps },
    {
      subject: `This ${text}`,
      answer: now ? `uses ${nameOf(now)}` : native,
      before: `used ${nameOf(previous)}`,
    }
  );
}

/** What an operator uses, and what it did. Undefined where either is refused. */
function usedBy(
  ctx: MacroContext,
  node: ts.Expression,
  { candidates, types, fits }: OtherUse
):
  | {
      readonly typeclass: TypeclassRef;
      readonly type: ts.Type;
      readonly previous: PlacedInstance;
      readonly now?: PlacedInstance;
    }
  | undefined {
  const look = (tc: TypeclassRef): { type: ts.Type; answer: NonNullable<ResolutionResult> }[] => {
    for (const type of types) {
      const answer = resolveOperatorInstance(ctx, tc, type, node);
      if (answer) return [{ type, answer }];
    }
    return [];
  };
  const before = withoutTags(ctx.program, () =>
    candidates.flatMap(({ typeclass }, i) => look(typeclass).map((a) => ({ ...a, typeclass, i })))
  );
  // Two typeclasses with an instance, or two instances: 0.5 refused that.
  const [first, ...others] = before;
  if (!first || others.length > 0 || first.answer.kind !== "resolved") return undefined;
  if (fits && !fits(first.i, first.answer)) return undefined;
  const { typeclass, type } = first;
  const [now] = look(typeclass);
  if (now?.answer.kind === "ambiguous") return undefined;
  const previous = placedAs(ctx, typeclass, first.answer);
  return { typeclass, type, previous, now: now && placedAs(ctx, typeclass, now.answer) };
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
    byName = false,
    now,
  }: {
    /** `let:` */
    readonly text: string;
    readonly typeclass: TypeclassRef;
    readonly brand: string;
    readonly valueType?: ts.Type;
    /** 0.5 compared no types here: what it used has the brand's name. */
    readonly byName?: boolean;
    /** The instance that is used now. */
    readonly now?: { readonly exportName: string; readonly resolved?: ResolvedInstance };
  }
): boolean {
  const answer = doInstanceWithoutTags(ctx, typeclass, brand, valueType)?.resolved;
  if (!answer) return false;
  // 0.5 took a `ResultF` by its name only: it didn't compare the type that it makes with `Ok`.
  const isNamed = brandMatchesForType(baseTypeName(answer.forTypeString), brand);
  if (!isNamed && (byName || typeFunctionResult(answer.forType))) return false;
  const previous = placedAs(ctx, typeclass, answer);
  if (now?.resolved && placedAs(ctx, typeclass, now.resolved).identity === previous.identity) {
    return false;
  }
  const use: Use = {
    typeclass,
    types: [answer.forType],
    gets: (one) => {
      const then = resolveDoNotationInstance(
        ctx,
        typeclass,
        brand,
        undefined,
        undefined,
        valueType
      );
      const { resolved } = (then && "resolved" in then && then) || {};
      return !!resolved && placedAs(ctx, typeclass, resolved).identity === one?.instance.identity;
    },
  };
  const { notes, helps, fix } = changeText(ctx, use, previous, undefined, { ways: ["tag"] });
  const keep = `To keep ${now?.exportName ?? "this"}, do nothing. This warning goes in a later release`;
  report(
    ctx,
    at,
    { notes, helps: [...helps, keep], fix },
    {
      subject: `This ${text}`,
      answer: now ? `uses ${now.exportName}` : `has no ${typeclass.name}`,
      before: `used ${answer.exportName}`,
    }
  );
  return true;
}

/** A `Destructure` for a constructor: `match` finds these by the constructor's name. */
interface NamedInstance {
  readonly exportName: string;
  readonly declaration: ts.VariableDeclaration;
}

/** `instance`, a constant that was found without a lookup, for a value of type `forType`. */
export function placedConstant(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  { exportName, declaration }: NamedInstance,
  forType: ts.Type
): PlacedInstance {
  // The file can import it under another name.
  const own = instanceDeclaredAt(ctx, typeclass, declaration);
  if (own) return own;
  const file = declaration.getSourceFile();
  return placedAs(ctx, typeclass, {
    kind: "resolved",
    typeclassName: typeclass.name,
    forType,
    forTypeString: ctx.typeChecker.typeToString(forType),
    exportName,
    sourceModule: file.fileName,
    source: file === ctx.sourceFile ? "local-scope" : "module-scan",
    importSpecifier: packageNameOfSourceFile(file),
    origin: declaration,
    detectedVia: "type-annotation",
  });
}

/** TS9054 for a pattern at `at` that reads its value with another instance than it did, or none. */
export function reportOtherNamed(
  ctx: MacroContext,
  at: ts.Expression,
  {
    text,
    typeclass,
    previous,
    now,
    native,
  }: {
    /** `Point(...)` */
    readonly text: string;
    readonly typeclass: TypeclassRef;
    /** The first that there is, with a tag or without. */
    readonly previous: NamedInstance;
    /** The first with a tag. */
    readonly now?: NamedInstance;
    /** What happens without an instance. */
    readonly native: string;
  }
): void {
  const { exportName } = previous;
  const forType = ctx.typeChecker.getTypeAtLocation(at);
  const instance = placedConstant(ctx, typeclass, previous, forType);
  // With a tag it is the first that has one. No other line can be tried from here.
  const use: Use = { typeclass, types: [forType], gets: () => true };
  const { notes, helps, fix } = changeText(ctx, use, instance, undefined, { ways: ["tag"] });
  const keep = `To keep ${now?.exportName ?? "this"}, do nothing. This warning goes in a later release`;
  report(
    ctx,
    at,
    { notes, helps: [...helps, keep], fix },
    {
      subject: `This ${text}`,
      answer: now ? `uses ${now.exportName}` : native,
      before: `used ${exportName}`,
    }
  );
}
