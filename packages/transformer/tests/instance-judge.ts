/**
 * A judge for the instance that a use gets (PEP-073), and the programs to put
 * before it.
 *
 * The judge uses none of the engine's code. TypeScript says which instances fit
 * a type, by its own inference and its own identity of types
 * (`(<X>() => X extends A ? 1 : 2)`), and the few lines of {@link Judge.find}
 * say which of those wins, as the PEP's "Which one wins" does.
 *
 * TypeScript compares interfaces by their fields, and the PEP by their
 * declarations. So the judge asks in two worlds: in `Named` each interface has
 * a field that no other has, and there a type fits only itself. In `Fields` it
 * hasn't, and two names for the same fields can stand in for each other.
 */
import * as path from "node:path";
import * as ts from "typescript";
import { createSharedSourceFile } from "../src/virtual-host.js";
import { ROOT, transformAll, type Files } from "./external-types-harness.js";
import { outputOf, saidOf, usesIn } from "./instance-goals.js";

// ============================================================================
// The types, and the instances for them
// ============================================================================

/** The types that the goals are made of. `types.ts` in the programs. */
const INTERFACES: Record<string, string> = {
  Money: "n: number",
  Coin: "n: number",
  // A `Money` can be passed for it and back, and its `more` goes unread.
  Memo: "n: number; more?: string",
  "Box<T>": "value: T",
  "Bin<T>": "value: T",
  "Pair<A, B>": "a: A; b: B",
  "Left<E, A>": "left: E; a?: A",
  "Right<E, A>": "right: A; e?: E",
};
const OTHERS = `
export enum Color { Red, Blue }
export type Sku = string & { readonly __sku: true };
export type Either<E, A> = Left<E, A> | Right<E, A>;
export type Outcome = Either<string, number>;
export type Swap<A, B> = Either<B, A>;
export type Tags = Set<string>;
export type Stock = Record<string, number>;
export type Rates = { [day: string]: number };
`;
/** Typeclasses that say what they do with their `A` in another type: the name of a function, or a base. */
const CLASSES = `type Sink<T> = (value: T) => void;
interface Source<A> { get(): A }
interface Taker<A> { take(a: A): void }
/** @typeclass */ export interface Feed<A> { each(sink: Sink<A>): void }
/** @typeclass */ export interface Both<A> extends Source<A> { put(a: A): void }
/** @typeclass */ export interface Near<A> extends Taker<A> { near(a: A, b: A): boolean }
/** @typeclass */ export interface Conv<A, B = number> { to(a: A): B; from(b: B): A }
/** @typeclass */ export interface Make<A, B = number> { make(a: A): B }
`;
/** Modules that declare a type and the instance for it, side by side. */
const BESIDE: Record<string, string> = {
  gem: "export interface Gem { g: number }",
  suit: "export enum Suit { Spades, Hearts }",
};
const HEAD_OF: Record<string, string> = { gem: "Gem", suit: "Suit" };
/**
 * Types that derive their instances: the companion `Till.Eq` is as near as the
 * file's name for the type is. `Purse` is a type that is made of one that the
 * file has no name for, and `Shelf` is in the file itself.
 */
const DERIVED = `/** @derive(Eq, Clone) */ export interface Till { t: number }`;
const PURSE = `import type { Till } from "./till.js";\nexport type Purse = Set<Till>;`;
const SHELF = `/** @derive(Eq, Clone) */ export interface Shelf { s: number }`;
/** The type of each derived companion, and how near it is for a goal that names it. */
const COMPANIONS = { Till: 2, Purse: 4, Shelf: 1 } as const;

const typeModule = (isNamed: boolean): string =>
  Object.entries(INTERFACES)
    .map(([name, fields]) => {
      const own = isNamed ? `; readonly __${name.replace(/<.*/, "")}: 1` : "";
      return `export interface ${name} { ${fields}${own} }`;
    })
    .join("\n") + OTHERS;

export const GOALS = [
  "string",
  "number",
  "boolean",
  "Date",
  `"s" | "m"`,
  "`a${string}`",
  "Sku",
  "Color",
  "Color.Red",
  "Money",
  "Coin",
  "{ n: number }",
  "any",
  "string | number",
  "string | null",
  "Money | null",
  "Tags",
  "Set<number>",
  "Set<Sku>",
  `Set<"s" | "m">`,
  "Set<Money>",
  "Set<any>",
  "ReadonlySet<string>",
  "Map<string, Set<number>>",
  "string[]",
  "Color[]",
  "readonly string[]",
  "string[][]",
  "[string, number]",
  "[key: string, count: number]",
  "readonly [string, number]",
  "Stock",
  "Rates",
  "Set<Rates>",
  "{ [key: string]: number }",
  `Record<"x" | "y", number>`,
  "Box<number>",
  "Box<Set<string>>",
  `Box<"a">`,
  "Bin<number>",
  "Box<Box<Money>>",
  "Pair<string, string>",
  "Pair<number, string>",
  "Pair<Date, number>",
  `Pair<string, "a">`,
  "Outcome",
  "Swap<number, string>",
  "Set<Outcome>",
  "Gem",
  "Set<Gem>",
  "Suit",
  "Set<Suit>",
  "Memo",
  "Till",
  "Set<Till>",
  "Purse",
  "Shelf",
  "Set<Shelf>",
];

/** What `implicit()` takes a literal for, if there is no instance for the literal. */
const LITERALS: Record<string, string> = {
  [`"s" | "m"`]: "string",
  "`a${string}`": "string",
  "Color.Red": "Color",
};

interface Shape {
  readonly head: string;
  /** Type parameters, with a constraint: `["A", "B extends A"]`. */
  readonly params?: readonly string[];
  /** The parameters that it takes an instance for. All, if not said. */
  readonly needs?: readonly string[];
}

/** What the generated instances are for. */
const SHAPES: Record<string, Shape> = {
  forString: { head: "string" },
  forNumber: { head: "number" },
  forColor: { head: "Color" },
  forSku: { head: "Sku" },
  forSizes: { head: `"s" | "m"` },
  forAny: { head: "any" },
  forMoney: { head: "Money" },
  forCoin: { head: "Coin" },
  forTextOrNull: { head: "string | null" },
  forMemo: { head: "Memo" },
  forTill: { head: "Till" },
  forTills: { head: "Set<Till>" },
  forFields: { head: "{ n: number }" },
  forEitherOf: { head: "string | number" },
  forTags: { head: "Set<string>" },
  forAnySet: { head: "Set<any>" },
  forList: { head: "string[]" },
  forNumbers: { head: "number[]" },
  forColors: { head: "Color[]" },
  forReadonlyList: { head: "readonly string[]" },
  forTuple: { head: "[string, number]" },
  forStock: { head: "Record<string, number>" },
  forBox: { head: "Box<number>" },
  forOutcome: { head: "Either<string, number>" },
  makeSet: { head: "Set<A>", params: ["A"] },
  makeTextSet: { head: "Set<A>", params: ["A extends string"], needs: [] },
  makeList: { head: "A[]", params: ["A"] },
  makeReadonlyList: { head: "readonly A[]", params: ["A"] },
  makeBox: { head: "Box<A>", params: ["A"] },
  makeAnyBox: { head: "Box<A>", params: ["A"], needs: [] },
  makeSetBox: { head: "Box<Set<A>>", params: ["A"] },
  makePair: { head: "Pair<A, B>", params: ["A", "B"] },
  makeTextPair: { head: "Pair<A, string>", params: ["A"] },
  makePairOfText: { head: "Pair<string, B>", params: ["B"] },
  makeTwin: { head: "Pair<A, A>", params: ["A"] },
  makeNarrowPair: {
    head: "Pair<A, B>",
    params: ["A", "B extends A"],
    needs: ["A"],
  },
  makeEither: { head: "Either<E, A>", params: ["E", "A"] },
  makeRecord: { head: "Record<string, V>", params: ["V"] },
  makeKeyedRecord: {
    head: "Record<K, V>",
    params: ["K extends string", "V"],
    needs: ["V"],
  },
  makeTuple: { head: "[A, B]", params: ["A", "B"] },
};

const container = { params: ["A"] };
const record = {
  head: "Record<K, V>",
  params: ["V", "K extends string | number"],
  needs: ["V"],
};
/** Has the program a call that infers the goal? */
const isInferred = ({ goal, isDeclared }: Case): boolean => goal in LITERALS && !isDeclared;

/** Has the program a call that is given an empty value for what a `Make` gives? */
const isGiven = ({ goal, to = "", isDeclared }: Case): boolean =>
  EMPTY.has(to) && !(goal in LITERALS) && !isDeclared;

/**
 * Where else the second type of a `Make` can come from. Nobody gives an empty value here, so
 * a `null` is wanted as if it were written in a `summon`. It only chooses between several: the one
 * instance for the first type is in the call when TypeScript checks it (PEP-076). `declare` is the
 * text of a function for the second type `to`, and `call` that of a constant for it.
 */
const ORIGINS = {
  byDefault: {
    declare: (to: string) =>
      `function fall<A, B = ${to}>(value: A, instance: Make<A, B> = implicit()) { return instance; }`,
    call: (_: string, value: string) => `export const byDefault = fall(${value});`,
  },
  byResult: {
    declare: () =>
      `function gives<A, B>(value: A, instance: Make<A, B> = implicit()): B { return null!; }`,
    call: (to: string, value: string) => `export const byResult: ${to} = gives(${value});`,
  },
  byCallback: {
    declare: () =>
      `function tell<A, B>(value: A, f: (b: B) => void, instance: Make<A, B> = implicit()) { return instance; }`,
    call: (to: string, value: string) =>
      `export const byCallback = tell(${value}, (b: ${to}) => {});`,
  },
} as const;
type Origin = keyof typeof ORIGINS;
const ORIGIN_NAMES = Object.keys(ORIGINS) as Origin[];
/** Has the program a call for each of {@link ORIGINS}? */
const hasOrigins = ({ goal, to, isDeclared }: Case): boolean =>
  to !== undefined && !(goal in LITERALS) && !isDeclared;

/** What std declares beside `Eq` and `Clone`, of what fits a goal. */
const home = (tc: string): Record<string, Shape> => ({
  [`${tc}String`]: { head: "string" },
  [`${tc}Number`]: { head: "number" },
  [`${tc}Boolean`]: { head: "boolean" },
  [`${tc}Date`]: { head: "Date" },
  [`${tc}Array`]: { head: "A[]", ...container },
  [`${tc}ReadonlyArray`]: { head: "readonly A[]", ...container },
  [`${tc}Set`]: { head: "Set<A>", ...container },
  [`${tc}ReadonlySet`]: { head: "ReadonlySet<A>", ...container },
  // A copy of a Map keeps its keys.
  [`${tc}Map`]: {
    head: "Map<K, V>",
    params: ["K", "V"],
    needs: tc === "clone" ? ["V"] : ["K", "V"],
  },
  [`${tc}Record`]: record,
  ...(tc === "eq"
    ? {
        eqTuple: { head: "[A, B]", params: ["A", "B"] },
        eqPair: { head: "readonly [A, B]", params: ["A", "B"] },
      }
    : {}),
});

export const TYPECLASSES = ["Eq", "Clone", "Feed", "Both", "Near", "Conv", "Make"] as const;
export type Typeclass = (typeof TYPECLASSES)[number];
/** The typeclasses that a type can derive here. */
const DERIVES: readonly string[] = ["Eq", "Clone"];
/** The typeclasses that are applied to two types. */
const OF_TWO: ReadonlySet<Typeclass> = new Set(["Conv", "Make"]);
/** `Eq<Money>`. The programs ask for a `Conv` to a number. */
const applied = (tc: Typeclass, type: string, to = "number"): string =>
  OF_TWO.has(tc) ? `${tc}<${type}, ${to}>` : `${tc}<${type}>`;
/** What the programs ask a `Make` to give. A call can infer the last two from an empty value. */
const GIVEN = ["number", "void", "null", "undefined"] as const;
/** The second type of a `Make` that nothing says. */
const ANY = "?";
const EMPTY: ReadonlySet<string> = new Set(["null", "undefined"]);
/** Whose methods take an `A` and never give one back, so that `Eq<string>` serves an enum of strings too. */
const ONLY_TAKES: ReadonlySet<Typeclass> = new Set(["Eq", "Near", "Make"]);
const HOME: Record<Typeclass, Record<string, Shape>> = {
  Eq: home("eq"),
  Clone: home("clone"),
  Feed: {},
  Both: {},
  Near: {},
  Conv: {},
  Make: {},
};

// ============================================================================
// Which shapes fit a type: TypeScript's answer
// ============================================================================

interface Fits {
  /** For the type itself, with what each type parameter stands for. */
  readonly own?: Readonly<Record<string, string>>;
  /** For a type with the same fields. */
  readonly fields?: boolean;
  /** For the primitive that the type is part of: "enum" for the enum that it is a member of. */
  readonly wider?: "enum" | "primitive";
}

const SAME = `type Same<A, B> = (<X>() => X extends A ? 1 : 2) extends (<X>() => X extends B ? 1 : 2) ? true : false;
type IsAny<T> = 0 extends 1 & T ? true : false;`;

/** Types that stand for the parameters of a head, for asking whether another fits it whatever they are. */
const rigid = ({ params = [] }: Shape): string[] =>
  params.map((p, i) => {
    const [, limit] = p.split(" extends ");
    const at = params.findIndex((q) => q.split(" ")[0] === limit);
    const base = at >= 0 ? `Rigid${at}` : limit;
    return base ? `(${base}) & { readonly __r${i}: 1 }` : `Rigid${i}`;
  });
const RIGID = [0, 1].map((i) => `interface Rigid${i} { readonly __rigid${i}: 1 }`).join("\n");

const names = ({ params = [] }: Shape): string[] => params.map((p) => p.split(" ")[0]);

function filled(shape: Shape, by: readonly string[]): string {
  const own = names(shape);
  return shape.head.replace(/\b[A-Z]\b/g, (n) => (own.includes(n) ? `(${by[own.indexOf(n)]})` : n));
}

class TypeScriptsAnswers {
  private readonly known = new Map<string, Fits>();

  constructor(
    private readonly shapes: Readonly<Record<string, Shape>>,
    private readonly options: ts.CompilerOptions
  ) {}

  of(goal: string, shape: string): Fits {
    const found = this.known.get(`${goal}\0${shape}`);
    if (!found) throw new Error(`TypeScript wasn't asked about ${goal} and ${shape}`);
    return found;
  }

  /** Asks about `goals`, and about each part of them that a shape needs an instance for. */
  ask(goals: readonly string[]): void {
    const asked = new Set<string>();
    let next = [...new Set(goals)];
    while (next.length > 0) {
      for (const goal of next) asked.add(goal);
      const parts = this.askOnce(next);
      next = [...new Set(parts)].filter((p) => !asked.has(p));
    }
  }

  private askOnce(goals: readonly string[]): string[] {
    const shapes = Object.entries(this.shapes);
    const own: string[] = [];
    const fields: string[] = [];
    goals.forEach((goal, g) => {
      own.push(`type G${g} = ${goal};`);
      fields.push(`type G${g} = ${goal};`);
      shapes.forEach(([, shape], s) => {
        const params = names(shape);
        // The keys of an index signature are `string | number`: PEP rule 4 makes that a `Record<string, V>`.
        const isRecord = shape.head === "Record<K, V>";
        const fits = isRecord && !/^(Record<|(Stock|Rates)$|\{ \[)/.test(goal) ? "never" : `G${g}`;
        // What each parameter is, and then whether the head with those is the goal. In two steps: TypeScript would
        // compare a head that still has the `infer` in it.
        const by = params.map((p, i) => {
          const bound = `I${g}_${s}[${i}]`;
          return isRecord && p === "K" ? `string extends ${bound} ? string : ${bound}` : bound;
        });
        const limits = (shape.params ?? [])
          .map((p) => p.split(" extends "))
          .filter(([, limit]) => limit)
          .map(([p, limit]) => {
            const other = params.indexOf(limit);
            return `[${by[params.indexOf(p)]}] extends [${other < 0 ? limit : by[other]}] ? `;
          });
        const pattern = filled(
          shape,
          params.map((p) => `infer ${p}`)
        );
        own.push(
          `type I${g}_${s} = [${fits}] extends [never] ? never : ` +
            `[${fits}] extends [${pattern}] ? [${params.join(", ")}] : never;`,
          `type P${g}_${s} = [I${g}_${s}] extends [never] ? 0 : ` +
            `Same<${filled(shape, by)}, G${g}> extends true ? ` +
            `${limits.join("")}[${by.join(", ")}]${limits.map(() => " : 0").join("")} : 0;`
        );
        if (params.length > 0) return;
        const is = (type: string): string => `Same<${shape.head}, ${type}> extends true`;
        const isKind = ["string", "number", "boolean"].map(
          (k) => `${is(k)} ? [G${g}] extends [${k}]`
        );
        fields.push(
          `type F${g}_${s} = true extends IsAny<G${g}> | IsAny<${shape.head}> ? 0 : ` +
            // `Clone<number>` serves an enum of numbers, and `Clone<Color>` no other number.
            `Same<G${g}, number> extends true ? 0 : ` +
            `[G${g}] extends [${shape.head}] ? [${shape.head}] extends [G${g}] ? ` +
            `Same<keyof G${g}, keyof ${shape.head.includes(" ") ? `(${shape.head})` : shape.head}> ` +
            `extends true ? 1 : 0 : 0 : 0;`,
          `type K${g}_${s} = IsAny<G${g}> extends true ? 0 : ` +
            `${is("Color")} ? Same<G${g}, number> extends true ? 0 : [G${g}] extends [Color] ? "enum" : 0 : ` +
            `${isKind.join(" ? 1 : 0 : ")} ? 1 : 0 : 0;`
        );
      });
    });
    const beside = [...Object.values(BESIDE), DERIVED, SHELF, "type Purse = Set<Till>;"];
    const world = (isNamed: boolean): string =>
      [typeModule(isNamed), RIGID, SAME, ...beside].join("\n");
    const answer = typesIn(this.options, {
      "named.ts": `${world(true)}\n${own.join("\n")}`,
      "fields.ts": `${world(false)}\n${fields.join("\n")}`,
    });
    const parts: string[] = [];
    goals.forEach((goal, g) =>
      shapes.forEach(([name, shape], s) => {
        const bound = answer("named.ts", `P${g}_${s}`);
        const args = bound.elements;
        const params = names(shape);
        const stands = args && Object.fromEntries(params.map((p, i) => [p, args[i]]));
        for (const need of shape.needs ?? params) if (stands) parts.push(stands[need]);
        const wide = params.length === 0 ? answer("fields.ts", `K${g}_${s}`).text : "0";
        this.known.set(`${goal}\0${name}`, {
          own: stands,
          fields:
            params.length === 0 &&
            // An `any` can be assigned to and from everything, and says nothing of the fields.
            ![goal, shape.head].some((t) => /\bany\b/.test(t)) &&
            answer("fields.ts", `F${g}_${s}`).text === "1",
          wider: wide === "1" ? "primitive" : wide === `"enum"` ? "enum" : undefined,
        });
      })
    );
    return parts;
  }
}

/** The types that aliases of these files stand for, as text. */
function typesIn(given: ts.CompilerOptions, files: Files) {
  const options: ts.CompilerOptions = {
    ...given,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
  };
  const byName = new Map(
    Object.entries(files).map(([f, text]) => [path.join(ROOT, "judge", f), text])
  );
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (f, version) => {
    const text = byName.get(f) ?? ts.sys.readFile(f);
    return text === undefined ? undefined : createSharedSourceFile(f, text, version, options);
  };
  const program = ts.createProgram([...byName.keys()], options, host);
  const checker = program.getTypeChecker();
  const aliases = new Map<string, ts.TypeAliasDeclaration>();
  for (const f of byName.keys()) {
    const file = program.getSourceFile(f)!;
    for (const s of file.statements) {
      if (ts.isTypeAliasDeclaration(s)) aliases.set(`${path.basename(f)} ${s.name.text}`, s);
    }
    const [error] = program.getSyntacticDiagnostics(file);
    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  }
  const text = (t: ts.Type): string =>
    checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation);
  return (file: string, name: string): { text: string; elements?: string[] } => {
    const type = checker.getTypeFromTypeNode(aliases.get(`${file} ${name}`)!.type);
    const elements = checker.isTupleType(type)
      ? checker.getTypeArguments(type as ts.TypeReference).map(text)
      : undefined;
    return { text: text(type), elements };
  };
}

// ============================================================================
// Which one wins: the PEP's answer
// ============================================================================

/** An instance as a file has it. */
export interface Placed {
  readonly id: string;
  readonly shape: string;
  /** 1: the file. 2: a name it imports. 3: another export of a module it imports. 4: the typeclass's package. */
  readonly place: 1 | 2 | 3 | 4;
  /** Its module declares the type that it is for. */
  readonly isBesideItsType?: boolean;
  /** What a `Make` gives. */
  readonly to?: string;
}

interface Part {
  readonly goal: string;
  readonly by: Placed;
  readonly isOwn: boolean;
  readonly needs: readonly Part[];
}
type Verdict = Part | { readonly failed: string };

/** What a derive does itself with a type that nothing fits. */
const APART: Placed = { id: "in place", shape: "apart", place: 4 };
const PRIMITIVE = /^(string|number|boolean|Sku|Color(\.\w+)?|"\w+"( \| "\w+")*|`.*`)$/;
const isList = (goal: string): boolean => /\[\]$|^(readonly )?\[.*\]$/.test(goal);
/** A type that the judge has no answer for in a derive: a union that isn't of one kind. */
const NOT_JUDGED = /\bany\b|string \| number|\b(Outcome|Either|Swap)\b/;

/** `Money, Set<string>` as `["Money", "Set<string>"]`. */
function splitTypes(list: string): string[] {
  const out = [""];
  let depth = 0;
  for (const c of list) {
    if (/[<[{]/.test(c)) depth++;
    if (/[>\]}]/.test(c)) depth--;
    if (c === "," && depth === 0) out.push("");
    else out[out.length - 1] += c;
  }
  return out.map((t) => t.trim());
}

/** The parts of `goal` that a derive of `tc` handles by themselves, with the names of the fields. */
function partsOf(goal: string, tc: Typeclass): (readonly [string, string])[] | undefined {
  if (PRIMITIVE.test(goal)) return [];
  if (goal.endsWith(" | null")) return [["", goal.slice(0, -" | null".length)]];
  const [, tuple] = /^(?:readonly )?\[(.*)\]$/.exec(goal) ?? [];
  if (tuple) return splitTypes(tuple).map((e) => ["", e.replace(/^\w+: /, "")]);
  if (tc !== "Clone") return undefined;
  const [, name, args = ""] = /^(\w+)(?:<(.*)>)?$/.exec(goal) ?? [];
  const declared = Object.entries(INTERFACES).find(([n]) => n.replace(/<.*/, "") === name);
  const fields = declared?.[1] ?? /^\{ (n: number) \}$/.exec(goal)?.[1];
  if (!fields) return undefined;
  const by = splitTypes(args);
  const params = /<(.*)>/.exec(declared?.[0] ?? "")?.[1].split(", ") ?? [];
  return fields.split("; ").map((f) => {
    const [field, type] = f.split(/\??: /);
    return [field, params.includes(type) ? by[params.indexOf(type)] : type];
  });
}

const ALL_SHAPES: Record<string, Shape> = {
  ...SHAPES,
  ...HOME.Eq,
  ...HOME.Clone,
  ...Object.fromEntries(Object.entries(HEAD_OF).map(([m, head]) => [m, { head }])),
  derivedTill: { head: "Till" },
  derivedShelf: { head: "Shelf" },
};

export class Judge {
  private readonly shapes = ALL_SHAPES;
  private readonly answers: TypeScriptsAnswers;

  /** Without `strict`, `string | null` is `string` to TypeScript. */
  constructor(
    readonly options: ts.CompilerOptions = { strict: true },
    goals: readonly string[] = GOALS
  ) {
    this.answers = new TypeScriptsAnswers(ALL_SHAPES, options);
    const heads = Object.values(this.shapes).map((s) => filled(s, rigid(s)));
    this.answers.ask([...goals, ...heads]);
  }

  /** Does an instance of this shape fit, or cover, the goal or a part of it? */
  concerns(goal: string, shape: string, tc: Typeclass, seen = new Set<string>()): boolean {
    if (seen.has(goal)) return false;
    seen.add(goal);
    if (this.fits(goal, shape, tc)) return true;
    return Object.entries(this.shapes).some(([other, { needs, ...s }]) => {
      const own = this.answers.of(goal, other).own;
      return own && (needs ?? names(s)).some((p) => this.concerns(own[p], shape, tc, seen));
    });
  }

  private fits(goal: string, shape: string, tc: Typeclass): "own" | "covers" | undefined {
    const { own, fields, wider } = this.answers.of(goal, shape);
    if (own) return "own";
    return fields || (wider && ONLY_TAKES.has(tc)) ? "covers" : undefined;
  }

  /** The more specific head: the other fits it too, and not the reverse. An enum is part of its primitive. */
  private beats(a: string, b: string, goal: string, tc: Typeclass): boolean {
    if (this.fits(goal, a, tc) === "covers") {
      const enumOf = (s: string) => this.answers.of(goal, s).wider === "enum" && ONLY_TAKES.has(tc);
      return enumOf(a) && !enumOf(b);
    }
    const isFor = (head: string, by: string): boolean =>
      !!this.answers.of(filled(this.shapes[head], rigid(this.shapes[head])), by).own;
    return isFor(a, b) && !isFor(b, a);
  }

  /** The instance for `goal`. In a derive, what nothing fits is taken apart. */
  find(goal: string, tc: Typeclass, all: readonly Placed[], inDerive = false): Verdict {
    const fitting = all.map((by) => ({
      by,
      how: this.fits(goal, by.shape, tc),
    }));
    const own = fitting.filter((f) => f.how === "own");
    const candidates = (own.length > 0 ? own : fitting.filter((f) => f.how)).map((f) => f.by);
    if (candidates.length === 0) {
      const parts = inDerive ? partsOf(goal, tc) : undefined;
      if (!parts) return { failed: `no ${applied(tc, goal)}` };
      const needs: Part[] = [];
      for (const [, part] of parts) {
        const need = this.find(part, tc, all, true);
        if ("failed" in need) return need;
        needs.push(need);
      }
      return { goal, by: APART, isOwn: false, needs };
    }
    const best = candidates.filter(
      (a) => !candidates.some((b) => this.beats(b.shape, a.shape, goal, tc))
    );
    const nearest = best.filter((a) => a.place === Math.min(...best.map((b) => b.place)));
    const ids = [...new Set(nearest.map((n) => n.id))].sort();
    if (ids.length > 1) return { failed: `${ids.join(" and ")} both fit ${applied(tc, goal)}` };
    const [by] = nearest;
    const bound = this.answers.of(goal, by.shape).own;
    const needs: Part[] = [];
    for (const p of this.needsOf(by.shape)) {
      const need = this.find(bound![p], tc, all, inDerive);
      if ("failed" in need) return need;
      needs.push(need);
    }
    return { goal, by, isOwn: own.length > 0, needs };
  }

  /**
   * The instance of `Make` for `goal` that gives a `to`. With two types, one is better if it is at
   * least as good for each and better for one.
   */
  findMaker(goal: string, to: string, all: readonly Placed[], isInferred: boolean): Verdict {
    // A method that gives a number can stand for one that gives nothing. What gives a number
    // doesn't give a null, but serves a call that was only given one, as `parseOr("a b", [])` is.
    const serves = to === "void" || to === ANY || (isInferred && EMPTY.has(to));
    const fitting = all.filter((i) => this.fits(goal, i.shape, "Make") && (i.to === to || serves));
    const isBetterFor = (a: Placed, b: Placed): boolean => {
      const [x, y] = [a, b].map((i) => this.fits(goal, i.shape, "Make") === "own");
      return x !== y ? x : this.beats(a.shape, b.shape, goal, "Make");
    };
    const isBetter = (a: Placed, b: Placed): boolean => {
      if (isBetterFor(b, a) || (b.to === to && a.to !== to)) return false;
      return isBetterFor(a, b) || (a.to === to && b.to !== to);
    };
    const best = fitting.filter((a) => !fitting.some((b) => isBetter(b, a)));
    const nearest = best.filter((a) => a.place === Math.min(...best.map((b) => b.place)));
    const what = applied("Make", goal, to);
    if (nearest.length === 0) return { failed: `no ${what}` };
    const ids = [...new Set(nearest.map((n) => n.id))].sort();
    if (ids.length > 1) return { failed: `${ids.join(" and ")} both fit ${what}` };
    const [by] = nearest;
    const isOwn = by.to === to && this.fits(goal, by.shape, "Make") === "own";
    return { goal, by, isOwn, needs: [] };
  }

  /** TS9053 for a `Make`, as {@link surprises}. */
  makerSurprises(found: Part, to: string, all: readonly Placed[], isInferred: boolean): string[] {
    const { goal, by } = found;
    if (by.place !== 3) return [];
    const without = all.filter((i) => i.place !== 3 || (i.isBesideItsType && i !== by));
    const other = this.findMaker(goal, to, without, isInferred);
    if ("failed" in other || other.by.id === by.id) return [];
    return by.isBesideItsType && !other.isOwn ? [] : [`${by.id} not ${other.by.id}`];
  }

  private needsOf(shape: string): readonly string[] {
    return this.shapes[shape].needs ?? names(this.shapes[shape]);
  }

  /** TS9053: the parts that would be others without what came with an import made for something else. */
  surprises(part: Part, tc: Typeclass, all: readonly Placed[], inDerive = false): string[] {
    // At most one instance of `Conv` fits in these programs.
    if (tc === "Conv") return [];
    const rest = part.needs.flatMap((n) => this.surprises(n, tc, all, inDerive));
    if (part.by.place !== 3) return rest;
    // One that comes with its type is expected. It only surprises if it beats another for that very type.
    const isExpected = part.by.isBesideItsType;
    const without = all.filter((i) => i.place !== 3 || (i.isBesideItsType && i !== part.by));
    const other = this.find(part.goal, tc, without, inDerive);
    // A copy of an object is always made, though a part of it may need a choice first.
    const isCopied = inDerive && tc === "Clone" && !!partsOf(part.goal, tc)?.length;
    if ("failed" in other) {
      const fits = without.some((i) => this.fits(part.goal, i.shape, tc));
      return isCopied && !fits && !isExpected ? [`${part.by.id} not ${APART.id}`, ...rest] : rest;
    }
    if (other.by.id === part.by.id) return rest;
    // Without one for `Money | null`, the one for `Money` is used beside a test for null.
    const [present] = part.goal.endsWith(" | null") && other.by === APART ? other.needs : [];
    if (present && !(present.by.id in HOME[tc]))
      return [`${part.by.id} not ${present.by.id}`, ...rest];
    if (isExpected && !other.isOwn) return rest;
    return [`${part.by.id} not ${other.by.id}`, ...rest];
  }
}

/** What the derived code does with a value of a field, in the words of `usesIn` (instance-goals.ts). */
function fieldText(part: Part, tc: Typeclass): string {
  const { by, needs } = part;
  // Std's `Eq<string>` takes a `string | null` only where the project doesn't check for null.
  const goal = part.goal.replace(/^(\w+) \| null$/, "$1");
  const isStd = by.id in HOME[tc];
  const elements = (): string[] => needs.map((n) => fieldText(n, tc));
  const inPlace = APART.id;
  // The first instance in the code that makes the copy.
  if (tc === "Clone") {
    return by === APART || isStd
      ? (elements().find((e) => e !== inPlace) ?? inPlace)
      : instanceText(part, tc);
  }
  if (by === APART || (isStd && (PRIMITIVE.test(goal) || isList(goal)))) {
    const each = elements();
    if (each.every((e) => e === inPlace)) return inPlace;
    if (goal.endsWith("[]")) return each[0].startsWith("[") ? each[0] : `eqArray(${each[0]})`;
    if (!isList(goal)) return each[0];
    return new Set(each).size === 1 ? `eqArray(${each[0]})` : `[${each.join(", ")}]`;
  }
  return instanceText(part, tc);
}

/** An instance in the derived code, with those that it is made of. */
function instanceText(part: Part, tc: Typeclass): string {
  const { by, goal, needs } = part;
  if (by === APART) {
    const names = partsOf(goal, tc)!.map(([name]) => name);
    const uses = needs.map((n) => fieldText(n, tc));
    if (uses.every((u) => u === APART.id)) return APART.id;
    if (!names[0]) return `{ ${fieldText(part, tc)} }`;
    const own = uses.flatMap((u, i) => (u === APART.id ? [] : [`${names[i]}: ${u}`]));
    return `{ ${own.join(", ")} }`;
  }
  const isGeneric = !!ALL_SHAPES[by.shape].params;
  return isGeneric ? `${by.id}(${needs.map((n) => instanceText(n, tc)).join(", ")})` : by.id;
}

const textOf = ({ by, needs }: Part, isGeneric: (shape: string) => boolean): string =>
  isGeneric(by.shape) ? `${by.id}(${needs.map((n) => textOf(n, isGeneric)).join(", ")})` : by.id;

// ============================================================================
// Programs
// ============================================================================

interface Placement {
  readonly place?: 1 | 2 | 3;
  /** The modules that hold it, and what the file writes. */
  readonly write: (i: Written) => {
    modules?: Files;
    imports?: string;
    above?: string;
    below?: string;
  };
}
interface Written {
  readonly id: string;
  /** With the tag and without `export`. */
  readonly tagged: string;
  readonly untagged: string;
}

const TYPES = [
  ...Object.keys(INTERFACES).map((n) => n.replace(/<.*/, "")),
  ...[...OTHERS.matchAll(/export (?:type|enum) (\w+)/g)].map((m) => m[1]),
];
const CLASS_NAMES = TYPECLASSES.filter((tc) => !DERIVES.includes(tc)).join(", ");
const HEAD = `import type { Eq, Clone } from "@typesugar/std";\nimport type { ${CLASS_NAMES} } from "./classes.js";\nimport { ${TYPES.join(", ")} } from "./types.js";\n`;
const exported = (text: string): string => text.replace(/(\*\/ )?(declare|const) /, "$1export $2 ");
/** What a module needs to name the types of an instance. */
const headFor = (text: string): string =>
  HEAD + (/\bTill\b/.test(text) ? `import type { Till } from "./till.js";\n` : "");
const held = ({ id, tagged }: Written, more = "") => ({
  [`${id}.ts`]: `${headFor(tagged)}${exported(tagged)}\nexport const helper_${id} = 1;\nexport type Helper_${id} = 1;\n${more}`,
});

/** Where an instance can be, and how a file gets it. */
export const PLACEMENTS: Record<string, Placement> = {
  above: { place: 1, write: (i) => ({ above: i.tagged }) },
  below: { place: 1, write: (i) => ({ below: i.tagged }) },
  named: {
    place: 2,
    write: (i) => ({
      modules: held(i),
      imports: `import { ${i.id} } from "./${i.id}.js";`,
    }),
  },
  renamed: {
    place: 2,
    write: (i) => ({
      modules: held(i),
      imports: `import { ${i.id} as ${i.id}_as } from "./${i.id}.js";`,
    }),
  },
  default: {
    place: 2,
    write: (i) => ({
      modules: {
        [`${i.id}.ts`]: `${headFor(i.tagged)}${i.tagged}\nexport { ${i.id} as default };\n`,
      },
      imports: `import ${i.id}_as from "./${i.id}.js";`,
    }),
  },
  typeOnly: {
    place: 2,
    write: (i) => ({
      modules: held(i),
      imports: `import type { ${i.id} } from "./${i.id}.js";`,
    }),
  },
  reexportedByName: {
    place: 2,
    write: (i) => ({
      modules: {
        ...held(i),
        [`barrel_${i.id}.ts`]: `export * from "./${i.id}.js";\n`,
      },
      imports: `import { ${i.id} } from "./barrel_${i.id}.js";`,
    }),
  },
  published: {
    place: 2,
    write: (i) => ({
      modules: {
        [`${i.id}.d.ts`]: Object.values(held(i))[0].replace(
          /const (helper_\w+) = 1/,
          "declare const $1: 1"
        ),
      },
      imports: `import { ${i.id} } from "./${i.id}.js";`,
    }),
  },
  beside: {
    place: 3,
    write: (i) => ({
      modules: held(i),
      imports: `import { helper_${i.id} } from "./${i.id}.js";`,
    }),
  },
  besideType: {
    place: 3,
    write: (i) => ({
      modules: held(i),
      imports: `import type { Helper_${i.id} } from "./${i.id}.js";`,
    }),
  },
  namespace: {
    place: 3,
    write: (i) => ({
      modules: held(i),
      imports: `import * as ns_${i.id} from "./${i.id}.js";`,
    }),
  },
  sideEffect: {
    place: 3,
    write: (i) => ({ modules: held(i), imports: `import "./${i.id}.js";` }),
  },
  reexported: {
    place: 3,
    write: (i) => ({
      modules: {
        ...held(i),
        [`barrel_${i.id}.ts`]: `export * from "./${i.id}.js";\nexport const more_${i.id} = 1;\n`,
      },
      imports: `import { more_${i.id} } from "./barrel_${i.id}.js";`,
    }),
  },
  twoRoutes: {
    place: 3,
    write: (i) => ({
      modules: {
        ...held(i),
        [`barrel_${i.id}.ts`]: `export * from "./${i.id}.js";\nexport const more_${i.id} = 1;\n`,
      },
      imports: `import { more_${i.id} } from "./barrel_${i.id}.js";\nimport { helper_${i.id} } from "./${i.id}.js";`,
    }),
  },
  publishedBeside: {
    place: 3,
    write: (i) => ({
      modules: {
        [`${i.id}.d.ts`]: Object.values(held(i))[0].replace(
          /const (helper_\w+) = 1/,
          "declare const $1: 1"
        ),
      },
      imports: `import { helper_${i.id} } from "./${i.id}.js";`,
    }),
  },
  untagged: { write: (i) => ({ above: i.untagged }) },
  untaggedByName: {
    write: (i) => ({
      modules: {
        [`${i.id}.ts`]: `${headFor(i.untagged)}${exported(i.untagged)}\n`,
      },
      imports: `import { ${i.id} } from "./${i.id}.js";`,
    }),
  },
};

export interface Case {
  readonly goal: string;
  readonly typeclass: Typeclass;
  readonly instances: readonly {
    readonly shape: string;
    readonly placement: string;
    /** For a `Conv` to something else than what is asked for. */
    readonly toOther?: boolean;
    /** What a `Make` gives. */
    readonly to?: string;
  }[];
  /** What a `Make` has to give. */
  readonly to?: string;
  /** An instance of the typeclass's package that the file imports by name. */
  readonly named?: string;
  /** The type is asked for by an alias of the typeclass, or without what is the default. */
  readonly isAliased?: boolean;
  /** The file has only a constant for the goal, which asks for the instance itself. */
  readonly isDeclared?: boolean;
}

/** A generator of numbers that gives the same ones for the same seed (mulberry32). */
function numbers(seed: number): (below: number) => number {
  let a = seed;
  return (below) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** `count` cases for the seed: a goal, and up to three instances, each somewhere. */
export function casesFor(judge: Judge, count: number, seed: number): Case[] {
  const next = numbers(seed);
  const pick = <T>(from: readonly T[]): T => from[next(from.length)];
  const concerned = new Map<string, readonly string[]>();
  return Array.from({ length: count }, () => {
    const goal = pick(GOALS);
    const typeclass = pick(next(4) > 0 ? TYPECLASSES.slice(0, 2) : TYPECLASSES.slice(2));
    const key = `${typeclass}<${goal}>`;
    const isWhole = (shape: string): boolean => !OF_TWO.has(typeclass) || !SHAPES[shape].params;
    const all = Object.keys(SHAPES).filter(isWhole);
    const shapes = concerned.get(key) ?? all.filter((s) => judge.concerns(goal, s, typeclass));
    concerned.set(key, shapes);
    const own = Object.keys(HOME[typeclass]).filter((s) => judge.concerns(goal, s, typeclass));
    const isMaker = typeclass === "Make";
    // Without `strict`, a null is of every type.
    const to = isMaker ? pick(judge.options.strict ? GIVEN : GIVEN.slice(0, 1)) : undefined;
    // One in four may have nothing to do with the goal, to see that it isn't used.
    const instances = Array.from({ length: 1 + next(3) }, (_, i) => ({
      shape: pick(shapes.length > 0 && next(4) > 0 ? shapes : all),
      placement: pick(Object.keys(PLACEMENTS)),
      // No order is said for those of two types, so there is at most one to find.
      toOther: typeclass === "Conv" && (i > 0 || next(3) === 0),
      to: isMaker ? pick([to!, "number", "boolean"]) : undefined,
    }));
    return {
      goal,
      typeclass,
      to,
      instances,
      named: own.length > 0 && next(8) === 0 ? pick(own) : undefined,
      isDeclared: next(4) === 0,
      isAliased: next(4) === 0,
    };
  });
}

export interface Disagreement {
  readonly case: Case;
  readonly use: string;
  readonly judge: string;
  readonly engine: string;
  readonly file: string;
  readonly said: readonly string[];
}

/** Transforms a file for each case, as one program, and compares each use in it with the judge. */
export function disagreements(judge: Judge, cases: readonly Case[]): Disagreement[] {
  const files: Files = {
    "types.ts": typeModule(false),
    "classes.ts": CLASSES,
    "till.ts": `import type { Eq, Clone } from "@typesugar/std";\n${DERIVED}\n`,
    "purse.ts": PURSE,
  };
  for (const tc of TYPECLASSES) {
    for (const [name, declared] of Object.entries(BESIDE)) {
      files[`${name}.ts`] =
        (files[`${name}.ts`] ?? `${HEAD}${declared}\n`) +
        `/** @impl */ export declare const ${name}_${tc}: ${applied(tc, HEAD_OF[name])};\n`;
    }
  }
  type Use = "summoned" | "implied" | "inferred" | "given" | Origin | "Derived" | "Optional";
  const expected = new Map<string, Partial<Record<Use, string>>>();
  cases.forEach((c, n) => {
    const main = `case${n}.ts`;
    const { text, modules, placed } = programOf(c, n);
    Object.assign(files, modules);
    files[main] = text;
    const summoned = verdictOf(judge, c, placed);
    // A call infers `"a"` for `show("a")`, so `implicit()` asks again for `string` if nothing is for `"a"`.
    const base = LITERALS[c.goal];
    const inferred =
      base && summoned === `no ${applied(c.typeclass, c.goal, c.to)}`
        ? verdictOf(judge, { ...c, goal: base }, placed).replace(
            applied(c.typeclass, base, c.to),
            applied(c.typeclass, c.goal, c.to)
          )
        : summoned;
    const derived = DERIVES.includes(c.typeclass)
      ? {
          Derived: derivedVerdictOf(judge, c, placed),
          Optional: derivedVerdictOf(judge, c, placed),
        }
      : {};
    expected.set(main, {
      summoned,
      ...(c.isDeclared
        ? {}
        : {
            implied: summoned,
            ...(isInferred(c) ? { inferred } : {}),
            ...(isGiven(c) ? { given: verdictOf(judge, c, placed, true) } : {}),
            ...(hasOrigins(c)
              ? Object.fromEntries(
                  ORIGIN_NAMES.map((o) => [o, originVerdictOf(judge, c, placed, o, summoned)])
                )
              : {}),
            ...derived,
          }),
    });
  });
  const mains = [...expected.keys()];
  // The file that derives `Till` comes first for half of the cases, and last for the others.
  const half = mains.length >> 1;
  const order = [...mains.slice(0, half), "till.ts", ...mains.slice(half)];
  const t = transformAll(files, order, judge.options);
  return mains.flatMap((main, n) => {
    const verdicts = expected.get(main)!;
    const output = outputOf(t.code[main]);
    const usesOf = usesIn(t.code[main]);
    const one = { located: t.located[main], source: files[main].split("\n") };
    return (Object.keys(verdicts) as Use[]).flatMap((use) => {
      const isDerived = use === "Derived" || use === "Optional";
      const { failed, more, raw } = saidOf(one, use, isDerived ? "interface" : "const");
      const { goal, typeclass, to } = cases[n];
      if (isDerived && NOT_JUDGED.test(goal)) return [];
      const made = isDerived
        ? usesOf(use, typeclass, ["f"]).replace(/^f: /, "")
        : (output.get(use) ?? "nothing");
      // Deriving a copy, with TS9009, is what a use does when it finds no instance. What it says is of the copy.
      const isCopy = made.startsWith("({");
      const isRefused = raw.some((message) => message.includes("[TS9014]"));
      const found = isRefused
        ? REFUSED
        : (failed ?? (isCopy ? `no ${applied(typeclass, goal, to)}` : made));
      const said = plain([found, ...(isCopy ? [] : more.sort())].join(" | "));
      // Without `strictNullChecks` TypeScript prints `string` for `string | null`.
      const text = (t: string): string =>
        judge.options.strict ? t : t.replace(/<(.*) \| null(?=[>,])/, "<$1");
      const engine = text(said);
      const judged = text(verdicts[use]!);
      return engine === judged
        ? []
        : [
            {
              case: cases[n],
              use,
              judge: judged,
              engine,
              file: files[main],
              said: raw,
            },
          ];
    });
  });
}

/** TS9014, in the judge's words. */
const REFUSED = "an argument of another type";

/** The engine's words, in the judge's. */
function plain(answer: string): string {
  return (
    answer
      .replace(/ns_\w+?\.(?=\w)/g, "")
      // What a call was given: `take(null! as Money, forMoney)`.
      .replace(/^(?:take|give|fall|gives|tell)\(null! as .*, ([\w.]+)\)/, "$1")
      .replace(/(\w)_as\b/g, "$1")
      .replace(/__(\w+?)_ts\d+__/g, "$1")
      .replace(/; }/g, " }")
      .replace(
        /^TS9052 (.*?) (?:both|all) fit: /,
        (_, all: string) =>
          `${all
            .split(/, | and /)
            .sort()
            .join(" and ")} both fit `
      )
      .replace(
        /not (?:element by element|===|the derive itself|one that the derive writes)/g,
        "not in place"
      )
      .replace(/TS9053 (\S+) is used, not (in place|\S+)/g, "$1 not $2")
      .replace(/^no instance: .*?(?:needs )?(\w+<(?:(?! needs ).)*>)(?= \||$)/, "no $1")
      .replace(/ \| no @impl on \S+/g, "")
      // remove-in 0.7.0: this line, with TS9054, which says what typesugar 0.5 used
      .replace(/ \| TS9054 (?:0\.5\.0 used \S+|\w+(?:, \w+)*)/g, "")
  );
}

function verdictOf(
  judge: Judge,
  { goal, typeclass: tc, to }: Case,
  placed: readonly Placed[],
  isInferred = false
): string {
  const found = to ? judge.findMaker(goal, to, placed, isInferred) : judge.find(goal, tc, placed);
  if ("failed" in found) return found.failed;
  const isGeneric = (shape: string): boolean =>
    !!({ ...SHAPES, ...HOME[tc] }[shape] as Shape | undefined)?.params;
  const surprises = to
    ? judge.makerSurprises(found, to, placed, isInferred)
    : judge.surprises(found, tc, placed);
  return [textOf(found, isGeneric), ...[...new Set(surprises)].sort()].join(" | ");
}

/** What a call for `origin` gets, where a `summon` of the same type gets `summoned`. */
function originVerdictOf(
  judge: Judge,
  c: Case,
  placed: readonly Placed[],
  origin: Origin,
  summoned: string
): string {
  if (!summoned.startsWith("no ")) return summoned;
  const open = verdictOf(judge, { ...c, to: ANY }, placed);
  // Only one that is the best for the first type is in the call.
  if (open.startsWith("no ") || open.includes(" both fit ")) return summoned;
  // The callback is an argument, which can be of another type than the instance.
  return origin === "byCallback" ? REFUSED : open;
}

function derivedVerdictOf(
  judge: Judge,
  { goal, typeclass: tc }: Case,
  placed: readonly Placed[]
): string {
  const found = judge.find(goal, tc, placed, true);
  if ("failed" in found) return found.failed;
  const surprises = new Set(judge.surprises(found, tc, placed, true));
  return [fieldText(found, tc), ...[...surprises].sort()].join(" | ");
}

/** The files of a case, and where its instances are. */
function programOf(c: Case, n: number) {
  const { goal, typeclass: tc, named } = c;
  const derives = DERIVES.includes(tc) && !c.isDeclared;
  const modules: Files = {};
  const imports: string[] = [];
  const [above, below]: string[][] = [[], []];
  const placed: Placed[] = Object.keys(HOME[tc]).map((shape) => ({
    id: shape,
    shape,
    place: shape === named ? 2 : 4,
  }));
  if (named) imports.push(`import { ${named} } from "@typesugar/std";`);
  for (const [name, type] of Object.entries(HEAD_OF)) {
    if (!goal.includes(type)) continue;
    imports.push(`import type { ${type} } from "./${name}.js";`);
    placed.push({
      id: `${name}_${tc}`,
      shape: name,
      place: 3,
      isBesideItsType: true,
      to: "number",
    });
  }
  const isTillAsked = /\bTill\b/.test(goal);
  if (isTillAsked) imports.push(`import type { Till } from "./till.js";`);
  if (goal === "Purse") imports.push(`import type { Purse } from "./purse.js";`);
  // Another `Purse` file also names `Till`, if an instance is written for it.
  const namesTill = c.instances.some(
    (i) =>
      /\bTill\b/.test(SHAPES[i.shape].head) && ["above", "below", "untagged"].includes(i.placement)
  );
  if (!isTillAsked && namesTill) imports.push(`import type { Till } from "./till.js";`);
  for (const [name, place] of Object.entries(COMPANIONS)) {
    if (!goal.includes(name) || !DERIVES.includes(tc)) continue;
    const type = name === "Purse" ? "Till" : name;
    placed.push({
      id: `${type}.${tc}`,
      shape: `derived${type}`,
      place: name === "Purse" && namesTill ? 2 : place,
    });
  }
  c.instances.forEach(({ shape, placement, toOther, to: gives }, i) => {
    const id = `${shape}_${n}_${i}`;
    const of = SHAPES[shape].head;
    const to = gives ?? (toOther ? "boolean" : "number");
    const { place, write } = PLACEMENTS[placement];
    const untagged = declarationOf(SHAPES[shape], tc, id, to);
    const isLong = (n + i) % 3 === 0 && !of.includes("any");
    const tag = isLong ? `/** @impl ${applied(tc, of, to)} */ ` : "/** @impl */ ";
    // Then a constant needs no annotation: its members have the types. It has a value,
    // which a use above it can't read, and a `.d.ts` can't hold.
    const canHold = !/^below$|^published/.test(placement);
    const isBare = isLong && n % 2 > 0 && !SHAPES[shape].params && canHold;
    const value = `const ${id} = { ...(null! as ${applied(tc, of, to)}) };`;
    const made = write({ id, tagged: tag + (isBare ? value : untagged), untagged });
    Object.assign(modules, made.modules);
    if (made.imports) imports.push(made.imports);
    if (made.above) above.push(made.above);
    if (made.below) below.push(made.below);
    if (place && !toOther) placed.push({ id, shape, place, to: gives });
  });
  // `Flipped<number, Money>` and `Conv<Money>` for a `Conv<Money, number>`.
  const type = !c.isAliased
    ? applied(tc, goal, c.to)
    : tc !== "Conv"
      ? "Applied<boolean>"
      : n % 2 > 0
        ? `Flipped<number, ${goal}>`
        : `Conv<${goal}>`;
  const alias = type.startsWith("Flipped")
    ? "type Flipped<B, A> = Conv<A, B>;"
    : `type Applied<A> = ${applied(tc, goal, c.to)};`;
  const asked = `function asked(instance: ${type} = implicit()): ${type} { return instance; }`;
  const take = `function take<A>(value: A, instance: ${applied(tc, "A", c.to)} = implicit()) { return instance; }`;
  const give = `function give<A, B>(value: A, other: B, instance: Make<A, B> = implicit()) { return instance; }`;
  const text = [
    `import { derive, implicit, summon } from "typesugar";`,
    HEAD.trimEnd(),
    ...(c.isAliased ? [alias] : []),
    ...imports,
    ...(goal.includes("Shelf") ? [SHELF] : []),
    ...above,
    ...(c.isDeclared
      ? [`/** @impl */ export const summoned: ${type} = summon<${type}>();`]
      : [asked, `export const summoned = summon<${type}>();`, `export const implied = asked();`]),
    ...(isInferred(c) ? [take, `export const inferred = take(null! as ${goal});`] : []),
    ...(isGiven(c) ? [give, `export const given = give(null! as ${goal}, ${c.to});`] : []),
    ...(hasOrigins(c)
      ? ORIGIN_NAMES.flatMap((origin) => {
          const { declare, call } = ORIGINS[origin];
          return [declare(c.to!), call(c.to!, `null! as ${goal}`)];
        })
      : []),
    ...(derives
      ? [
          `/** @derive(${tc}) */ interface Derived { f: ${goal} }`,
          `/** @derive(${tc}) */ interface Optional { f?: ${goal} }`,
        ]
      : []),
    ...below,
  ].join("\n");
  return { text, modules, placed };
}

/** `declare function makeSet_1_0<A>(a0: Eq<A>): Eq<Set<A>>;` */
function declarationOf(shape: Shape, tc: Typeclass, id: string, to: string): string {
  const { head, params } = shape;
  if (!params) return `declare const ${id}: ${applied(tc, head, to)};`;
  const takes = (shape.needs ?? names(shape)).map((p, i) => `a${i}: ${tc}<${p}>`);
  return `declare function ${id}<${params.join(", ")}>(${takes.join(", ")}): ${tc}<${head}>;`;
}

/** What the judge says of a case, in kinds: to see that a run has some of each. */
export function kindsOf(judge: Judge, c: Case): string[] {
  const verdict = verdictOf(judge, c, programOf(c, 0).placed);
  if (verdict.includes(" both fit ")) return ["TS9052"];
  if (verdict.startsWith("no ")) return ["no instance"];
  return [
    verdict.includes("(") ? "generic" : "one instance",
    ...(verdict.includes(" | ") ? ["TS9053"] : []),
    ...(/^(eq|clone)[A-Z]/.test(verdict) ? ["std's own"] : []),
    ...(verdict.includes("Till.") || verdict.includes("Shelf.") ? ["companion"] : []),
  ];
}
