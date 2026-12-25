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
import { outputOf, saidOf } from "./instance-goals.js";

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
  makeNarrowPair: { head: "Pair<A, B>", params: ["A", "B extends A"], needs: ["A"] },
  makeEither: { head: "Either<E, A>", params: ["E", "A"] },
  makeRecord: { head: "Record<string, V>", params: ["V"] },
  makeKeyedRecord: { head: "Record<K, V>", params: ["K extends string", "V"], needs: ["V"] },
  makeTuple: { head: "[A, B]", params: ["A", "B"] },
};

const container = { params: ["A"] };
const record = { head: "Record<K, V>", params: ["V", "K extends string | number"], needs: ["V"] };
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

export const TYPECLASSES = ["Eq", "Clone"] as const;
export type Typeclass = (typeof TYPECLASSES)[number];
/** Whose methods take an `A` and never give one back, so that `Eq<string>` serves an enum of strings too. */
const ONLY_TAKES: ReadonlySet<Typeclass> = new Set(["Eq"]);
const HOME: Record<Typeclass, Record<string, Shape>> = { Eq: home("eq"), Clone: home("clone") };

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
        const fits = isRecord && !/^(Record<|Stock$|\{ \[)/.test(goal) ? "never" : `G${g}`;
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
            `[G${g}] extends [${shape.head}] ? [${shape.head}] extends [G${g}] ? ` +
            `Same<keyof G${g}, keyof ${shape.head.includes(" ") ? `(${shape.head})` : shape.head}> ` +
            `extends true ? 1 : 0 : 0 : 0;`,
          `type K${g}_${s} = IsAny<G${g}> extends true ? 0 : ` +
            `${is("Color")} ? [G${g}] extends [Color] ? "enum" : 0 : ` +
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
  const options: ts.CompilerOptions = { ...given, noEmit: true, target: ts.ScriptTarget.ES2022 };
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
}

interface Part {
  readonly goal: string;
  readonly by: Placed;
  readonly isOwn: boolean;
  readonly needs: readonly Part[];
}
type Verdict = Part | { readonly failed: string };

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

  find(goal: string, tc: Typeclass, all: readonly Placed[]): Verdict {
    const fitting = all.map((by) => ({ by, how: this.fits(goal, by.shape, tc) }));
    const own = fitting.filter((f) => f.how === "own");
    const candidates = (own.length > 0 ? own : fitting.filter((f) => f.how)).map((f) => f.by);
    if (candidates.length === 0) return { failed: `no ${tc}<${goal}>` };
    const best = candidates.filter(
      (a) => !candidates.some((b) => this.beats(b.shape, a.shape, goal, tc))
    );
    const nearest = best.filter((a) => a.place === Math.min(...best.map((b) => b.place)));
    const ids = [...new Set(nearest.map((n) => n.id))].sort();
    if (ids.length > 1) return { failed: `${ids.join(" and ")} both fit ${tc}<${goal}>` };
    const [by] = nearest;
    const bound = this.answers.of(goal, by.shape).own;
    const needs: Part[] = [];
    for (const p of this.needsOf(by.shape)) {
      const need = this.find(bound![p], tc, all);
      if ("failed" in need) return need;
      needs.push(need);
    }
    return { goal, by, isOwn: own.length > 0, needs };
  }

  private needsOf(shape: string): readonly string[] {
    return this.shapes[shape].needs ?? names(this.shapes[shape]);
  }

  /** TS9053: the parts that would be others without what came with an import made for something else. */
  surprises(part: Part, tc: Typeclass, all: readonly Placed[]): string[] {
    const rest = part.needs.flatMap((n) => this.surprises(n, tc, all));
    if (part.by.place !== 3) return rest;
    // One that comes with its type is expected. It only surprises if it beats another for that very type.
    const isExpected = part.by.isBesideItsType;
    const without = all.filter((i) => i.place !== 3 || (i.isBesideItsType && i !== part.by));
    const other = this.find(part.goal, tc, without);
    if ("failed" in other || other.by.id === part.by.id) return rest;
    if (isExpected && !other.isOwn) return rest;
    return [`${part.by.id} not ${other.by.id}`, ...rest];
  }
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
const HEAD = `import type { Eq, Clone } from "@typesugar/std";\nimport { ${TYPES.join(", ")} } from "./types.js";\n`;
const exported = (text: string): string => text.replace(/(\*\/ )?(declare )/, "$1export $2");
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
    write: (i) => ({ modules: held(i), imports: `import { ${i.id} } from "./${i.id}.js";` }),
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
    write: (i) => ({ modules: held(i), imports: `import type { ${i.id} } from "./${i.id}.js";` }),
  },
  reexportedByName: {
    place: 2,
    write: (i) => ({
      modules: { ...held(i), [`barrel_${i.id}.ts`]: `export * from "./${i.id}.js";\n` },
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
    write: (i) => ({ modules: held(i), imports: `import { helper_${i.id} } from "./${i.id}.js";` }),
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
    write: (i) => ({ modules: held(i), imports: `import * as ns_${i.id} from "./${i.id}.js";` }),
  },
  sideEffect: { place: 3, write: (i) => ({ modules: held(i), imports: `import "./${i.id}.js";` }) },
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
      modules: { [`${i.id}.ts`]: `${headFor(i.untagged)}${exported(i.untagged)}\n` },
      imports: `import { ${i.id} } from "./${i.id}.js";`,
    }),
  },
};

export interface Case {
  readonly goal: string;
  readonly typeclass: Typeclass;
  readonly instances: readonly { readonly shape: string; readonly placement: string }[];
  /** An instance of the typeclass's package that the file imports by name. */
  readonly named?: string;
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
    const typeclass = pick(TYPECLASSES);
    const key = `${typeclass}<${goal}>`;
    const shapes =
      concerned.get(key) ?? Object.keys(SHAPES).filter((s) => judge.concerns(goal, s, typeclass));
    concerned.set(key, shapes);
    const own = Object.keys(HOME[typeclass]).filter((s) => judge.concerns(goal, s, typeclass));
    // One in four may have nothing to do with the goal, to see that it isn't used.
    const instances = Array.from({ length: 1 + next(3) }, () => ({
      shape: pick(shapes.length > 0 && next(4) > 0 ? shapes : Object.keys(SHAPES)),
      placement: pick(Object.keys(PLACEMENTS)),
    }));
    return {
      goal,
      typeclass,
      instances,
      named: own.length > 0 && next(8) === 0 ? pick(own) : undefined,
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
    "till.ts": `import type { Eq, Clone } from "@typesugar/std";\n${DERIVED}\n`,
    "purse.ts": PURSE,
  };
  for (const tc of TYPECLASSES) {
    for (const [name, declared] of Object.entries(BESIDE)) {
      files[`${name}.ts`] =
        (files[`${name}.ts`] ?? `import type { Eq, Clone } from "@typesugar/std";\n${declared}\n`) +
        `/** @impl */ export declare const ${name}_${tc}: ${tc}<${HEAD_OF[name]}>;\n`;
    }
  }
  const expected = new Map<string, Record<"summoned" | "implied", string>>();
  cases.forEach((c, n) => {
    const main = `case${n}.ts`;
    const { text, modules, placed } = programOf(c, n);
    Object.assign(files, modules);
    files[main] = text;
    const summoned = verdictOf(judge, c, placed);
    // A call infers `"a"` for `show("a")`, so `implicit()` asks again for `string` if nothing is for `"a"`.
    const base = LITERALS[c.goal];
    const implied =
      base && summoned === `no ${c.typeclass}<${c.goal}>`
        ? verdictOf(judge, { ...c, goal: base }, placed).replace(`<${base}>`, `<${c.goal}>`)
        : summoned;
    expected.set(main, { summoned, implied });
  });
  const mains = [...expected.keys()];
  // The file that derives `Till` comes first for half of the cases, and last for the others.
  const half = mains.length >> 1;
  const order = [...mains.slice(0, half), "till.ts", ...mains.slice(half)];
  const t = transformAll(files, order, judge.options);
  return mains.flatMap((main, n) => {
    const verdicts = expected.get(main)!;
    const output = outputOf(t.code[main]);
    const one = { located: t.located[main], source: files[main].split("\n") };
    return (["summoned", "implied"] as const).flatMap((use) => {
      const { failed, more, raw } = saidOf(one, use);
      const { goal, typeclass } = cases[n];
      const made = output.get(use) ?? "nothing";
      // Deriving a copy, with TS9009, is what a use does when it finds no instance.
      const found = failed ?? (made.startsWith("({") ? `no ${typeclass}<${goal}>` : made);
      const said = plain([found, ...more.sort()].join(" | "));
      // Without `strictNullChecks` TypeScript prints `string` for `string | null`.
      const engine = judge.options.strict
        ? said
        : said.replace(`<${goal.replace(" | null", "")}>`, `<${goal}>`);
      return engine === verdicts[use]
        ? []
        : [{ case: cases[n], use, judge: verdicts[use], engine, file: files[main], said: raw }];
    });
  });
}

/** The engine's words, in the judge's. */
function plain(answer: string): string {
  return answer
    .replace(/ns_\w+?\.(?=\w)/g, "")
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
    .replace(/TS9053 (\S+) is used, not (\S+)/g, "$1 not $2")
    .replace(/^no instance: .*?(?:needs )?(\w+<(?:(?! needs ).)*>)(?= \||$)/, "no $1")
    .replace(/ \| no @impl on \S+/g, "");
}

function verdictOf(judge: Judge, { goal, typeclass: tc }: Case, placed: readonly Placed[]): string {
  const found = judge.find(goal, tc, placed);
  if ("failed" in found) return found.failed;
  const isGeneric = (shape: string): boolean =>
    !!({ ...SHAPES, ...HOME[tc] }[shape] as Shape | undefined)?.params;
  return [
    textOf(found, isGeneric),
    ...[...new Set(judge.surprises(found, tc, placed))].sort(),
  ].join(" | ");
}

/** The files of a case, and where its instances are. */
function programOf(c: Case, n: number) {
  const { goal, typeclass: tc, named } = c;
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
    placed.push({ id: `${name}_${tc}`, shape: name, place: 3, isBesideItsType: true });
  }
  if (/\bTill\b/.test(goal)) imports.push(`import type { Till } from "./till.js";`);
  if (goal === "Purse") imports.push(`import type { Purse } from "./purse.js";`);
  // Another `Purse` file also names `Till`, if an instance is written for it.
  const namesTill = c.instances.some((i) => /\bTill\b/.test(SHAPES[i.shape].head));
  if (goal === "Purse" && namesTill) imports.push(`import type { Till } from "./till.js";`);
  for (const [name, place] of Object.entries(COMPANIONS)) {
    if (!goal.includes(name)) continue;
    const type = name === "Purse" ? "Till" : name;
    placed.push({
      id: `${type}.${tc}`,
      shape: `derived${type}`,
      place: name === "Purse" && namesTill ? 2 : place,
    });
  }
  c.instances.forEach(({ shape, placement }, i) => {
    const id = `${shape}_${n}_${i}`;
    const { place, write } = PLACEMENTS[placement];
    const untagged = declarationOf(SHAPES[shape], tc, id);
    const isLong = (n + i) % 3 === 0;
    const of = SHAPES[shape].head;
    const tag = isLong && !of.includes("any") ? `/** @impl ${tc}<${of}> */ ` : "/** @impl */ ";
    const made = write({ id, tagged: tag + untagged, untagged });
    Object.assign(modules, made.modules);
    if (made.imports) imports.push(made.imports);
    if (made.above) above.push(made.above);
    if (made.below) below.push(made.below);
    if (place) placed.push({ id, shape, place });
  });
  const asked = `function asked(instance: ${tc}<${goal}> = implicit()): ${tc}<${goal}> { return instance; }`;
  const text = [
    `import { implicit, summon } from "typesugar";`,
    HEAD.trimEnd(),
    ...imports,
    ...(goal.includes("Shelf") ? [SHELF] : []),
    ...above,
    asked,
    `export const summoned = summon<${tc}<${goal}>>();`,
    `export const implied = asked();`,
    ...below,
  ].join("\n");
  return { text, modules, placed };
}

/** `declare function makeSet_1_0<A>(a0: Eq<A>): Eq<Set<A>>;` */
function declarationOf(shape: Shape, tc: Typeclass, id: string): string {
  const { head, params } = shape;
  if (!params) return `declare const ${id}: ${tc}<${head}>;`;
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
