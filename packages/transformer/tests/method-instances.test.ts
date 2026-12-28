/**
 * Which instance a method runs (PEP-073): `x.show()`, `extend(x).show()` and
 * `summon<Show<T>>().show(x)` run the same one, or give the same error. The tables run what
 * the build writes: each instance shows its own name.
 */
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import * as syntax from "@typesugar/std/syntax/show";
import { CLI_TIMEOUT, cliProjects, foundLines, hasBuild } from "./cli-project.js";
import {
  ALWAYS_EQUAL,
  mainOf,
  ran,
  run,
  saidIn,
  transformAll,
  typecheck,
  type Files,
} from "./external-types-harness.js";

const PACKAGES = { "@typesugar/std": std, "@typesugar/std/syntax/show": syntax };

/** A constant that shows `name` for a `type`. */
const show = (tag: string, name: string, type: string): string =>
  `${tag}export const ${name}: Show<${type}> = { show: () => "${name}" };\n`;
/** A function that makes a `Show<type>` of a `Show<A>`: it shows both names. */
const showOf = (name: string, type: string): string =>
  `/** @impl */ export function ${name}<A>(A: Show<A>): Show<${type}> {
  return { show: () => "${name}(" + A.show(null!) + ")" };
}\n`;
const BARE = "/** @impl */ ";
const long = (type: string): string => `/** @impl Show<${type}> */ `;

const TYPES = `export interface P { x: number }
export interface Box<T> { value: T }
export type Id = number & { readonly __id: "id" };
export enum Color { Red, Blue }
`;

interface Row {
  type: string;
  value: string;
  /** What the instance shows, or the code of the error. */
  is: string;
}
interface Case {
  name: string;
  /** `lib.ts`, which main.ts imports by name what `imports` says of. */
  lib?: string;
  imports?: string;
  /** Beside the types, in types.ts. */
  home?: string;
  /** In main.ts, above the uses. */
  own?: string;
  /** In main.ts, below them. */
  below?: string;
  rows: Row[];
  /** Has `x.show()` the method without `syntax/show`: does an import offer it? */
  isOffered: boolean;
}

const P = { type: "P", value: "{ x: 1 } as P" };
const SET = { type: "Set<P>", value: "new Set<P>()" };
const BOXES = { type: "Box<Box<P>>", value: "{ value: { value: { x: 1 } } } as Box<Box<P>>" };

const CASES: Case[] = [
  {
    name: "in the file, bare tag",
    own: show(BARE, "mine", "P"),
    rows: [{ ...P, is: "mine" }],
    isOffered: false,
  },
  {
    name: "in the file, long tag",
    own: show(long("P"), "mine", "P"),
    rows: [{ ...P, is: "mine" }],
    isOffered: false,
  },
  {
    name: "in the file, @derive",
    own: `/** @derive(Show) */ interface Q { x: number }\n`,
    rows: [{ type: "Q", value: "{ x: 1 } as Q", is: "Q(x = 1)" }],
    isOffered: false,
  },
  {
    name: "in the file, derived<…>()",
    own: `interface Q { x: number }\nexport const showQ = derived<Show<Q>>();\n`,
    rows: [{ type: "Q", value: "{ x: 1 } as Q", is: "Q(x = 1)" }],
    isOffered: false,
  },
  {
    name: "in the file, generic, in one another",
    own: show(BARE, "mine", "P") + showOf("box", "Box<A>"),
    rows: [
      { type: "Box<P>", value: "{ value: { x: 1 } } as Box<P>", is: "box(mine)" },
      { ...BOXES, is: "box(box(mine))" },
      { type: "Box<RegExp>", value: "{ value: /a/ } as Box<RegExp>", is: "TS9001" },
    ],
    isOffered: false,
  },
  {
    name: "imported, bare tag",
    lib: show(BARE, "far", "P"),
    imports: "far",
    rows: [{ ...P, is: "far" }],
    isOffered: true,
  },
  {
    name: "imported, long tag",
    lib: show(long("P"), "far", "P"),
    imports: "far",
    rows: [{ ...P, is: "far" }],
    isOffered: true,
  },
  {
    name: "imported, derived<…>()",
    lib: `export class Q { constructor(readonly x: number) {} }\nexport const showQ = derived<Show<Q>>();\n`,
    imports: "Q, showQ",
    rows: [{ type: "Q", value: "new Q(1)", is: "Q(x = 1)" }],
    isOffered: true,
  },
  {
    name: "imported, generic",
    lib: show(BARE, "far", "P") + showOf("box", "Box<A>") + showOf("set", "Set<A>"),
    imports: "far, box, set",
    rows: [
      { ...P, is: "far" },
      { ...BOXES, is: "box(box(far))" },
      { ...SET, is: "set(far)" },
    ],
    isOffered: true,
  },
  {
    name: "imported, for a primitive, a brand and an enum",
    lib: show(BARE, "num", "number") + show(BARE, "id", "Id") + show(BARE, "color", "Color"),
    imports: "num, id, color",
    rows: [
      { type: "number", value: "(1 as number)", is: "num" },
      { type: "number", value: "(2)", is: "num" },
      { type: "Id", value: "(1 as Id)", is: "id" },
      { type: "Color", value: "(Color.Red as Color)", is: "color" },
    ],
    isOffered: true,
  },
  {
    name: "beside the type",
    home: show(BARE, "home", "P"),
    rows: [{ ...P, is: "home" }],
    isOffered: false,
  },
  {
    name: "in the file and imported: the nearest",
    lib: show(long("P"), "far", "P"),
    imports: "far",
    own: show(BARE, "mine", "P"),
    rows: [{ ...P, is: "mine" }],
    isOffered: true,
  },
  {
    name: "imported and beside the type: the nearest",
    lib: show(BARE, "far", "P"),
    imports: "far",
    home: show(BARE, "home", "P"),
    rows: [{ ...P, is: "far" }],
    isOffered: true,
  },
  {
    name: "a constant and a function: the best match",
    lib: show(BARE, "far", "P") + showOf("set", "Set<A>") + show(BARE, "exact", "Set<P>"),
    imports: "far, set, exact",
    rows: [
      { ...SET, is: "exact" },
      { type: "Set<Set<P>>", value: "new Set<Set<P>>()", is: "set(exact)" },
    ],
    isOffered: true,
  },
  {
    name: "two imports that fit equally well",
    lib: show(long("P"), "one", "P") + `export * from "./lib2.js";\n`,
    imports: "one, two",
    rows: [{ ...P, is: "TS9052" }],
    isOffered: true,
  },
  {
    name: "two of the file that fit equally well",
    own: show(BARE, "one", "P") + show(BARE, "two", "P"),
    rows: [{ ...P, is: "TS9052" }],
    isOffered: false,
  },
  {
    name: "below the use, where an import has one too",
    lib: show(BARE, "far", "P"),
    imports: "far",
    below: show(BARE, "mine", "P"),
    rows: [{ ...P, is: "TS9001" }],
    isOffered: true,
  },
];

function filesOf(c: Case, isActive: boolean): Files {
  const from = `import "typesugar/required";
import { derived, extend, summon } from "typesugar";
import type { Show } from "@typesugar/std";\n`;
  const types = `import { Color, type Box, type Id, type P } from "./types.js";\n`;
  const uses = c.rows.map(({ type, value }) => [
    `summon<Show<${type}>>().show(${value})`,
    `extend(${value}).show()`,
    `(${value}).show()`,
  ]);
  return {
    "types.ts": from + TYPES + (c.home ?? ""),
    "lib2.ts": from + types + show(long("P"), "two", "P"),
    "lib.ts": from + types + (c.lib ?? "export {};\n"),
    "main.ts":
      from +
      types +
      (isActive ? `import "@typesugar/std/syntax/show";\n` : "") +
      (c.imports ? `import { ${c.imports} } from "./lib.js";\n` : "") +
      (c.own ?? "") +
      uses
        .flat()
        // An instance of the file is there only below it: these run at the top level.
        .map((use, i) => `export let r${i}: unknown; try { r${i} = ${use}; } catch {}\n`)
        .join("") +
      (c.below ?? ""),
  };
}

/** What each use shows, or the codes of its errors: three for each row. */
function answers(files: Files): string[] {
  const { code, located } = transformAll(files);
  const ran = run(code, "main.ts", PACKAGES);
  const lines = files["main.ts"].split("\n");
  return lines.flatMap((text, i) => {
    const name = /^export let (r\d+):/.exec(text)?.[1];
    if (!name) return [];
    const errors = located["main.ts"]
      .filter((d) => d.line === i + 1 && d.severity === "error")
      .map((d) => /TS9\d{3}/.exec(d.message)?.[0] ?? d.message);
    return errors.length > 0 ? errors.join(" ") : String(ran[name]);
  });
}

/** What each use of `c` gives: `is` of its row, and `otherwise` for a method that isn't there. */
function expected(c: Case, isActive: boolean, otherwise: string): string[] {
  return c.rows.flatMap(({ is, type }) => {
    // A built-in container has the method only where an import offers it.
    const has = c.isOffered || (isActive && !type.startsWith("Set<"));
    return [is, is, has ? is : otherwise];
  });
}

describe("summon<Show<T>>().show(x), extend(x).show() and x.show() are the same", () => {
  describe.each([true, false])("with syntax/show: %s", (isActive) => {
    it.each(CASES)("$name", (c) => {
      expect(answers(filesOf(c, isActive))).toEqual(expected(c, isActive, "undefined"));
    });
  });
});

describe.skipIf(!hasBuild)("typesugar check", () => {
  const project = cliProjects();

  it(
    "gives an error for exactly the uses that have no instance",
    { timeout: CLI_TIMEOUT },
    async () => {
      const texts: Files = {};
      const errors: string[] = [];
      for (const isActive of [true, false]) {
        for (const [i, c] of CASES.entries()) {
          const prefix = `${isActive ? "a" : "b"}${i}-`;
          const files = filesOf(c, isActive);
          for (const [name, text] of Object.entries(files)) {
            texts[prefix + name] = text.replaceAll('from "./', `from "./${prefix}`);
          }
          const lines = files["main.ts"].split("\n");
          const first = lines.findIndex((l) => l.startsWith("export let r0")) + 1;
          for (const [k, is] of expected(c, isActive, "TS2339").entries()) {
            if (/^TS\d+$/.test(is)) errors.push(`${prefix}main.ts:${first + k} ${is}`);
          }
        }
      }
      const { output } = await project("table", texts).cli("check");
      const isUse = (e: string): boolean => {
        const [file, line] = e.split(/[: ]/);
        return texts[file].split("\n")[+line - 1].startsWith("export let r");
      };
      const said = foundLines(output);
      // remove-in 0.7.0: the filter. TS9054 has tests of its own, below.
      expect(said.filter((e) => isUse(e) && !e.endsWith("TS9054"))).toEqual(errors.sort());
    }
  );

  it(
    "gives TypeScript's error for a method that nothing gives",
    { timeout: CLI_TIMEOUT },
    async () => {
      const box = `import type { Show } from "typesugar";
export interface Box<A> { a: A }
/** @impl */ export function showBox<A extends number>(S: Show<A>): Show<Box<A>> {
  return { show: (b) => S.show(b.a) };
}`;
      const main = `import "typesugar/required";
import type { Eq } from "typesugar";
import "@typesugar/std/syntax/eq";
import { showBox, type Box } from "./box.js";
/** @impl */ const same: Eq<Set<string>> = ${ALWAYS_EQUAL};
// showBox has no method for a number, though std has a Show<number>.
const n: Box<number> = { a: 1 }, s: Box<string> = { a: "" };
export const is = n.show();
export const isnt = s.show();
export const number = n.a.show();
export const set = new Set(["a"]).equals(new Set(["a"]));
void same;`;
      const { output } = await project("nothing", { "box.ts": box, "main.ts": main }).cli("check");
      expect(foundLines(output)).toEqual([
        "main.ts:10 TS2339",
        "main.ts:11 TS2339",
        "main.ts:9 TS2339",
      ]);
    }
  );
});

const HEAD = `import "typesugar/required";
import { type Eq, type Show, derived, extend, implicit, summon } from "typesugar";\n`;

/** The messages of main.ts, without their notes. */
function said(files: Files): string[] {
  return saidIn(files).map((d) =>
    d
      .split("\n")
      .filter((l) => !/^\s*= note/.test(l))
      .join("\n")
  );
}

const shows = (files: Files): unknown => ran(files, PACKAGES).is;

describe("extend(x).m() with a generic instance", () => {
  it("of std, for a Set, a Map and an array", () => {
    const main = `${HEAD}
const s = new Set(["x"]), m = new Map([["a", 1]]), xs = [[1], [2]];
export const is = [
  extend(s).equals(new Set(["x"])), extend(s).equals(new Set(["y"])),
  extend(m).equals(new Map([["a", 1]])), extend(m).equals(new Map([["a", 2]])),
  extend(xs).equals([[1], [2]]), extend(xs).equals([[1], [3]]),
  extend(xs).show(),
];`;
    expect(shows({ "main.ts": main })).toEqual([
      true,
      false,
      true,
      false,
      true,
      false,
      summonShow(),
    ]);
  });

  /** What std's instance for an array of arrays shows, by hand. */
  function summonShow(): string {
    return std.showArray(std.showArray(std.showNumber)).show([[1], [2]]);
  }

  const OWN = `${HEAD}${TYPES}
${show(BARE, "mine", "P")}${showOf("box", "Box<A>")}
/** @extension */ export function loud(self: string): string { return self.toUpperCase() + "!"; }
const at = { value: { x: 1 } } as Box<P>;
`;

  it("in a chain, in a generic function and in what follows the call", () => {
    const main = `${OWN}
function other<A>(a: A, S: Show<A> = implicit()): string { return S.show(a) + extend(at).show(); }
class Held { constructor(readonly v: Box<P>) {} show(): string { return extend(this.v).show(); } }
export const is = [
  extend(at).show().length, loud(extend(at).show()), [at].map((b) => extend(b).show()).join(),
  other(at), other({ x: 1 } as P), new Held(at).show(),
];`;
    const { code, diagnostics } = transformAll({ "main.ts": main });
    // `other` isn't copied for its calls, as it has an extend().
    expect(diagnostics["main.ts"]).toEqual([expect.stringContaining("info: [TS9602]")]);
    expect(typecheck(code)).toEqual([]);
    expect(run(code, "main.ts", PACKAGES).is).toEqual([
      9,
      "BOX(MINE)!",
      "box(mine)",
      "box(mine)box(mine)",
      "minebox(mine)",
      "box(mine)",
    ]);
  });

  it("asks for an instance as an argument in a generic function, as summon does", () => {
    const main = `${OWN}export function f<A>(xs: Box<A>, S: Show<A> = implicit()): string { void S;
  return extend(xs).show();
}
export function g<A>(xs: Box<A>, S: Show<A> = implicit()): string { void S;
  return summon<Show<Box<A>>>().show(xs);
}`;
    const [extended, summoned, ...more] = said({ "main.ts": main });
    expect(extended).toContain("[TS9001] No instance found for `Show<Box<A>>`");
    expect(extended).toContain("Give `f` a parameter");
    expect(summoned).toBe(extended.replace("Give `f`", "Give `g`"));
    expect(more).toEqual([]);
  });
});

describe("extend(x).m() where summon gives an error, and a function of that name is imported", () => {
  const files = (above: string, below: string): Files => ({
    "ui.ts": `export function show(x: unknown): string { return "the import" + String(x); }`,
    "main.ts": `${HEAD}import { show } from "./ui.js";
void show;
interface M { m: number }
${above}
export const is = extend({ m: 1 } as M).show();
${below}`,
  });
  const instance = (name: string): string =>
    `/** @impl */ export const ${name}: Show<M> = { show: () => "${name}" };`;

  it("says that the constant comes too late", () => {
    expect(said(files("", instance("late")))).toEqual([
      "error: [TS9001] No instance found for `Show<M>`\n" +
        "  = help: Move the declaration of late above this use",
    ]);
  });

  it("says that two fit, once", () => {
    const [warning, error, ...more] = said(files(instance("one") + "\n" + instance("two"), ""));
    expect(warning).toContain("'M.Show' is already provided by 'one'");
    expect(error).toContain("error: [TS9052] Two instances fit Show<M> equally well");
    expect(more).toEqual([]);
  });

  it("says that a @derive comes too late, for a call that may run before it", () => {
    const main = `${HEAD}import { show } from "./ui.js";
void show;
const now = <T, R>(f: (t: T) => R): ((t: T) => R) => f;
export const f = now((a: N) => extend(a).show());
/** @derive(Show) */ interface N { n: number }`;
    expect(said({ ...files("", ""), "main.ts": main })).toEqual([
      "error: [TS9001] No instance found for `Show<N>`\n" +
        "  = help: Move the declaration of N above this use",
    ]);
  });
});

describe("what a method call says of the instance, as summon says it", () => {
  it("TS9053: an import that is there for something else decides", () => {
    const files: Files = {
      "tc.ts": `import "typesugar/required";
import type { Show } from "typesugar";
/** @typeclass */ export interface Name<A> { who(a: A): string }
export interface Dog { bark: string }`,
      "far.ts": `import "typesugar/required";
import type { Dog, Name } from "./tc.js";
export const other = 1;
/** @impl */ export const nameDogs: Name<Set<Dog>> = { who: () => "dogs" };`,
      "near.ts": `import "typesugar/required";
import type { Name } from "./tc.js";
/** @impl */ export function nameSet<A>(): Name<Set<A>> { return { who: () => "set" }; }`,
      "main.ts": `${HEAD}import type { Dog, Name } from "./tc.js";
import { nameSet } from "./near.js";
import { other } from "./far.js";
void [other, nameSet];
export const a = summon<Name<Set<Dog>>>().who(new Set<Dog>());
export const b = extend(new Set<Dog>()).who();`,
    };
    const [summoned, extended, ...more] = said(files);
    expect(summoned).toContain("[TS9053] This Name<Set<Dog>> is nameDogs");
    expect(extended).toBe(summoned);
    expect(more).toEqual([]);
  });

  // remove-in 0.7.0: these, with TS9054
  const money = (tag: string): Files => ({
    "money.ts": `import "typesugar/required";
import type { Show } from "typesugar";
export interface Money { cents: number }
${tag}export const far: Show<Money> = { show: () => "far" };`,
    "main.ts": `${HEAD}import { far, type Money } from "./money.js";
void far;
/** @impl */ export const mine: Show<Money> = { show: () => "mine" };
export const is = ({ cents: 1 } as Money).show();`,
  });

  it("TS9054: 0.5 called the import with a long tag, and the file's own is nearer", () => {
    expect(said(money("/** @impl Show<Money> */ "))).toEqual([
      "warning: [TS9054] This show() now uses mine. typesugar 0.5 used far\n" +
        "  = help: To use far, remove the @impl tag from mine. Other uses of mine change too",
    ]);
  });

  it("nothing for a bare tag, whose import had no method in 0.5", () => {
    expect(shows(money("/** @impl */ "))).toBe("mine");
  });
});

it("an import that typesugar adds for a call makes no instance nearer for another", () => {
  const files = (more: string): Files => ({
    "wide.ts": `import type { Show } from "@typesugar/std";
/** @impl */ export const wide: Show<number | undefined> = { show: () => "wide" };`,
    "loud.ts": `/** @typeclass */ export interface Loud<A> { show(a: A): string }
/** @impl */ export const loud: Loud<number> = { show: () => "loud" };`,
    "main.ts": `import { extend } from "typesugar";
import { wide } from "./wide.js";
import type { Loud } from "./loud.js";
export type L = Loud<number>;
void wide;
const x: number = 5;
export const is = [${more}extend(x).show()];`,
  });
  // `wide` offers only a `Show`, and std's is the best one. `extend` asks for a `Loud` too.
  expect(shows(files(""))).toEqual(["loud"]);
  expect(shows(files("x.show(), "))).toEqual(["5", "loud"]);
});

it("an import that typesugar adds for a call brings neither a syntax nor an extractor", () => {
  // `price` has a type that main.ts has no name for: its companion is imported for the call.
  const files = (more: string): Files => ({
    "tell.ts": `/** @typeclass */ export interface Tell<A> { tell(a: A): string }
/** @typeclass */ export interface Talk<A> { talk(a: A): string }`,
    "foo.ts": `export class Foo { constructor(readonly v: number) {} }`,
    "p.ts": `import type { Destructure } from "@typesugar/std";
import { Foo } from "./foo.js";
import type { Talk, Tell } from "./tell.js";
export interface P { x: number }
export namespace P {
  /** @impl */ export const Tell: Tell<P> = { tell: () => "told" };
  /** @impl */ export const Talk: Talk<P> = { talk: () => "talked" };
}
/** @syntax-methods Talk */ export const __typesugar_syntax_methods_Talk = P.Talk !== undefined;
export type { Talk };
/** @impl Destructure<typeof Foo, Foo, number> */
export const fooParts: Destructure<typeof Foo, Foo, number> = { extract: (foo) => foo.v };`,
    "price.ts": `import type { P } from "./p.js";
export const price: P = { x: 1 };`,
    "wide.ts": `import type { P } from "./p.js";
import type { Tell } from "./tell.js";
/** @impl */ export const wide: Tell<P | undefined> = { tell: () => "wide" };`,
    "main.ts": `import { match } from "@typesugar/std";
import { Foo } from "./foo.js";
import { price } from "./price.js";
import { wide } from "./wide.js";
void wide;
const foo = new Foo(1) as Foo | number;
export const told = ${more};
export const talked = price.talk();
export const found = match(foo).case(Foo(v)).then(v).else(0);`,
  });
  const [without, withIt] = ["undefined", "price.tell()"].map((more) => mainOf(files(more)));
  expect(withIt.said).toBe(without.said);
  expect(withIt.code).toContain("told = P.Tell.tell(price)");
  for (const { code } of [without, withIt]) {
    expect(code).toContain("price.talk()");
    expect(code).not.toContain("fooParts");
  }
});

describe("two typeclasses with a method of one name", () => {
  const own = `${HEAD.replace("type Show, ", "")}
/** @typeclass */ interface Show<A> { show(a: A): string }
interface P { x: number }
/** @impl */ const showNumber: Show<number> = { show: (n) => "#" + n };
/** @impl */ const showPs: Show<P[]> = { show: () => "ps" };
const x: number = 3, ps: P[] = [];
`;

  it("the file's own comes before std's, which has an instance for nearly every type", () => {
    const main = `${own}export const is = [x.show(), extend(x).show(), extend(ps).show()];`;
    expect(shows({ "main.ts": main })).toEqual(["#3", "#3", "ps"]);
    const both = `import "@typesugar/std/syntax/show";\n${main}`;
    expect(shows({ "main.ts": both })).toEqual(["#3", "#3", "ps"]);
  });
});

describe("several typeclasses with a method of one name: the best match, then the nearest", () => {
  const JOIN = `import "typesugar/required";
export interface P { a: string }
export interface Box<A> { value: A }
/** @typeclass */ export interface Join<A> { join(a: A, b: A): string }
/** @typeclass */ export interface JoinEmpty<A> extends Join<A> { join(a: A, b: A): string; none(): A }
/** @typeclass */ export interface JoinBack<A> extends JoinEmpty<A> { join(a: A, b: A): string; back(a: A): A }
/** @typeclass */ export interface JoinWhole<A> extends JoinEmpty<A> { whole(a: A): A }
/** @typeclass */ export interface Glue<A> { join(a: A, b: A): string }
/** @typeclass */ export interface JoinLists<A> extends Join<A[]> { join(a: A[], b: A[]): string }
/** @typeclass */ export interface Named<A> { nameOf(a: A): string }
/** @typeclass */ export interface JoinNamed<A> extends Named<A> { join(a: A, b: A): string }
/** @typeclass */ export interface JoinMore<A> extends JoinNamed<A> { join(a: A, b: A): string }
export const by = (name: string): any => ({ join: () => name });`;
  const ACTIVE = `const on = true;
/** @syntax-methods Join */ export const __typesugar_syntax_methods_Join = on;
/** @syntax-methods JoinEmpty */ export const __typesugar_syntax_methods_JoinEmpty = on;
/** @syntax-methods JoinBack */ export const __typesugar_syntax_methods_JoinBack = on;
/** @syntax-methods JoinWhole */ export const __typesugar_syntax_methods_JoinWhole = on;
/** @syntax-methods Glue */ export const __typesugar_syntax_methods_Glue = on;
/** @syntax-methods JoinLists */ export const __typesugar_syntax_methods_JoinLists = on;
/** @syntax-methods JoinNamed */ export const __typesugar_syntax_methods_JoinNamed = on;
/** @syntax-methods JoinMore */ export const __typesugar_syntax_methods_JoinMore = on;
export type { Glue, Join, JoinBack, JoinEmpty, JoinWhole } from "./join.js";
export type { JoinLists, JoinMore, JoinNamed } from "./join.js";`;
  const TYPES =
    "type Box, type Glue, type Join, type JoinBack, type JoinEmpty, type JoinLists, " +
    "type JoinMore, type JoinNamed, type JoinWhole, type P";
  const instance = (name: string, type: string): string =>
    `/** @impl */ export const ${name}: ${type} = by("${name}");\n`;
  const LIB =
    instance("far", "Join<P>") +
    instance("farGlue", "Glue<P>") +
    instance("farEmpty", "JoinEmpty<P>");
  /** `own` in the file, and `imports` of `LIB`; what `p.join(p)` and `extend(p).join(p)` run. */
  const files = (own: string, imports = "", p = `{ a: "" } as P`): Files => ({
    "join.ts": JOIN,
    "syntax.ts": ACTIVE,
    "lib.ts": `import { by, ${TYPES} } from "./join.js";\n${LIB}`,
    "main.ts": `${HEAD}import { by, ${TYPES} } from "./join.js";
${imports ? `import { ${imports} } from "./lib.js";\nvoid [${imports}];` : `import "./syntax.js";`}
void by;
${own}
const p = ${p};
export const is = [
  p.join(p),
  extend(p).join(p),
];`,
  });
  const ambiguous = (typeclasses: string, calls: string): string[] =>
    [", or import only one of them", ""].map(
      (last) =>
        `error: Ambiguous method 'join' for type 'P': the instances of ${typeclasses} fit equally ` +
        `well. Call the one that you mean: ${calls}${last}.`
    );
  const near = instance("near", "Join<P>");
  const glue = instance("glue", "Glue<P>");

  it("two that are as good and as near are an error, which says what to call", () => {
    expect(said(files(near + glue))).toEqual(
      ambiguous("Join and Glue", "near.join(...) or glue.join(...)")
    );
    // Two imports, without the syntax.
    const [method, extended] = said(files("", "farGlue, far"));
    expect(method).toContain("Call the one that you mean: farGlue.join(...) or far.join(...), or");
    expect(extended).toContain("Call the one that you mean: far.join(...) or farGlue.join(...).");
  });

  it("the nearest: the file's own before an import, of whichever typeclass", () => {
    const own = instance("own", "JoinEmpty<P>");
    for (const [text, name] of [
      [glue, "glue"],
      [own, "own"],
    ]) {
      const texts = files(`import "./syntax.js";\n${text}`, "far");
      const { code, diagnostics } = transformAll(texts);
      expect(run(code, "main.ts", PACKAGES).is).toEqual([name, name]);
      // In 0.5, `extend` took the first typeclass that had one, and `p.join(p)` was ambiguous.
      const changed = `This join\\(\\) now uses ${name}. typesugar 0.5 used far`;
      expect(diagnostics["main.ts"]).toEqual([expect.stringMatching(changed)]);
    }
  });

  it("the best match first: a constant for the type before a generic instance", () => {
    const generic = `/** @impl */ function box<A>(): Join<Box<A>> { return by("box"); }\n`;
    const own = generic + instance("boxNumber", "Glue<Box<number>>");
    const box = (value: string, type: string): Files =>
      files(own, "", `{ value: ${value} } as Box<${type}>`);
    expect(shows(box("1", "number"))).toEqual(["boxNumber", "boxNumber"]);
    expect(shows(box(`""`, "string"))).toEqual(["box", "box"]);
  });

  it("a method that overrides an inherited one is that one: the first typeclass's instance runs", () => {
    const empty = instance("empty", "JoinEmpty<P>");
    const back = instance("back", "JoinBack<P>");
    expect(shows(files(back + empty + near))).toEqual(["near", "near"]);
    expect(shows(files("", "farEmpty, far"))).toEqual(["far", "far"]);
    // By the declarations, not by a name.
    const renamed = files(back + instance("mine", "J<P>"));
    renamed["main.ts"] = renamed["main.ts"].replace("type Join,", "type Join as J,");
    expect(shows(renamed)).toEqual(["mine", "mine"]);
    // Only where that instance is one of them.
    expect(said(files(back + empty))).toEqual(
      ambiguous("JoinEmpty and JoinBack", "empty.join(...) or back.join(...)")
    );
    // Another typeclass that has nothing to do with it.
    expect(said(files(empty + near + glue))).toEqual(
      ambiguous("Join, JoinEmpty and Glue", "near.join(...) or empty.join(...) or glue.join(...)")
    );
    // One that has the method for a list of the type.
    expect(said(files(near + instance("lists", "JoinLists<P>")))).toEqual(
      ambiguous("Join and JoinLists", "near.join(...) or lists.join(...)")
    );
    // What it extends itself doesn't count, if that has no such method.
    const named = instance("named", "JoinNamed<P>");
    expect(shows(files(instance("more", "JoinMore<P>") + named))).toEqual(["named", "named"]);
  });

  it("the combine of a type with a Semigroup and a Monoid that differ is the Semigroup's", () => {
    const main = `${HEAD.replace("type Show, ", "type Monoid, type Semigroup, type Show, ")}
import "@typesugar/std/syntax/semigroup";
import "@typesugar/std/syntax/monoid";
interface P { a: number }
/** @impl */ const monoidP: Monoid<P> = { combine: () => ({ a: 0 }), empty: () => ({ a: 0 }) };
/** @impl */ const semigroupP: Semigroup<P> = { combine: (x, y) => ({ a: x.a + y.a }) };
const p: P = { a: 1 };
export const is = [p.combine(p), extend(p).combine(p), monoidP.combine(p, p)];`;
    expect(shows({ "main.ts": main })).toEqual([{ a: 2 }, { a: 2 }, { a: 0 }]);
  });

  it("the numbers of std: three typeclasses that extend nothing have a combine, and three a div", () => {
    const main = (imports: string): string =>
      `${HEAD}${imports}\nexport const is = [\n  extend(5).combine(3),\n  extend(7).div(2),\n];`;
    const errors = said({ "main.ts": main('import "@typesugar/std";') });
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("Ambiguous method 'combine' for type 'number'");
    expect(errors[0]).toContain("semigroupNumber.combine(...) or monoidNumber.combine(...)");
    expect(errors[1]).toContain("numericNumber.div(...) or integralNumber.div(...)");
    const named = `import { fractionalNumber, semigroupNumber } from "@typesugar/std";
void [fractionalNumber, semigroupNumber];`;
    const { code } = transformAll({ "main.ts": main(named) });
    expect(run(code, "main.ts", PACKAGES).is).toEqual([8, 3.5]);
    // `typesugar` exports the Semigroup and the Monoid, not the Group, and none that has a div.
    const own = transformAll({ "main.ts": main("") });
    expect(own.code["main.ts"]).toContain("semigroupNumber.combine(5, 3)");
    expect(own.diagnostics["main.ts"]).toEqual([
      "error: extend(7).div(): '7' has no method 'div', and no typeclass that this file has gives " +
        "it one, so the call would fail when it runs. Import the instance that you mean by name: " +
        'numericNumber, integralNumber or fractionalNumber from "@typesugar/std".',
    ]);
  });

  describe("extend(x).m() asks the typeclasses that the file has", () => {
    const TELL = `import "typesugar/required";
/** @typeclass */ export interface Tell<A> { tell(a: A): string }\n`;
    const instanceOf = (name: string, type: string): string =>
      `/** @impl */ export const ${name}: Tell<${type}> = { tell: () => "${name}" };\n`;
    const FROM = `import type { Tell } from "./tell.js";\n`;
    const use = (imports: string, call = "extend(5).tell()"): string =>
      `${HEAD}${imports}export const is = ${call};`;

    it.each<[string, Files]>([
      ["it declares it", { "main.ts": use(TELL + instanceOf("own", "number")) }],
      [
        "it has an instance, imported by name",
        {
          "tell.ts": TELL,
          "own.ts": FROM + instanceOf("own", "number"),
          "main.ts": use(`import { own } from "./own.js";\nvoid own;\n`),
        },
      ],
      [
        "it has an instance that comes with an import",
        {
          "tell.ts": TELL,
          "own.ts": FROM + instanceOf("own", "number"),
          "main.ts": use(`import "./own.js";\n`),
        },
      ],
      [
        "the type has an instance in its companion, and the file has only a value of it",
        {
          "tell.ts": TELL,
          "item.ts": `${FROM}export class Item { static at = 1; }
export namespace Item {
  /** @impl */ export declare const Tell: Tell<Item>;
}`,
          "make.ts": `import { Item } from "./item.js";\nexport const item = (): Item => new Item();`,
          "main.ts": use(`import { item } from "./make.js";\n`, "() => extend(item()).tell()"),
        },
      ],
    ])("where %s", (name, files) => {
      const { code, diagnostics } = transformAll(files);
      expect(diagnostics["main.ts"]).toEqual([]);
      if (name.startsWith("the type")) {
        expect(code["main.ts"]).toMatch(/Item\.Tell\.tell\(item\(\)\)/);
      } else expect(run(code, "main.ts", PACKAGES).is).toBe("own");
    });

    it("not one of a file that no import leads to", () => {
      const files = {
        "own.ts": TELL + instanceOf("own", "number"),
        "main.ts": use(""),
      };
      expect(said(files)).toEqual([
        expect.stringContaining("extend(5).tell(): '5' has no method 'tell', and there is no Tell"),
      ]);
    });
  });

  it("two that a type derives are two", () => {
    const { diagnostics } = transformAll({
      "main.ts": `${HEAD}import "@typesugar/std/syntax/semigroup";
/** @typeclass */ interface Comb<A> { combine(a: A, b: A): A }
/** @derive(Semigroup) */ interface P { a: number }
import type { Semigroup } from "typesugar";
/** @impl */ const combP: Comb<P> = { combine: (a) => a };
const p: P = { a: 1 };
void combP;
export const is = p.combine(p);`,
    });
    expect(diagnostics["main.ts"].filter((d) => d.startsWith("error"))).toEqual([
      expect.stringContaining("Call the one that you mean: P.Semigroup.combine(...) or combP"),
    ]);
    // The one that extends the other comes first, and doesn't stand for both.
    const { code } = transformAll({
      "main.ts": `${HEAD}import "@typesugar/std/syntax/monoid";
import "@typesugar/std/syntax/semigroup";
import type { Monoid, Semigroup } from "typesugar";
/** @derive(Monoid, Semigroup) */ interface P { a: string }
const p: P = { a: "x" };
export const is = [
  p.combine(p),
  extend(p).combine(p),
];`,
    });
    expect(code["main.ts"].match(/P\.\w+\.combine/g)).toEqual(Array(2).fill("P.Semigroup.combine"));
  });

  it("an import with another method of the name doesn't hide what is active, nor the other way", () => {
    const own = `import "./syntax.js";\n${near}`;
    expect(shows(files(own, "farGlue"))).toEqual(["near", "near"]);
  });

  it("an Eq has the call of equals, where the import is an Ord", () => {
    const files: Files = {
      "p.ts": `import "typesugar/required";
import type { Ord } from "typesugar";
export interface P { x: number }
/** @impl */ export const ordP: Ord<P> = { equals: () => false, notEquals: () => true, compare: () => 0 } as never;`,
      "main.ts": `${HEAD}import { ordP, type P } from "./p.js";
void ordP;
/** @impl */ const eqP: Eq<P> = ${ALWAYS_EQUAL};
const p: P = { x: 1 };
export const is = [p.equals(p), extend(p).equals(p), p.compare(p)];`,
    };
    expect(shows(files)).toEqual([true, true, 0]);
  });
});

describe("an instance for a union", () => {
  const project = cliProjects();
  const LIB = `import "typesugar/required";
/** @typeclass */ export interface Name<A> { who(a: A): string }
export type Shape = { kind: "circle"; r: number } | { kind: "square"; s: number };
export interface Dog { bark: string }
export interface Puppy extends Dog { age: number }
/** @impl */ export const either: Name<string | number> = { who: () => "either" };
/** @impl */ export const shape: Name<Shape> = { who: (s) => "shape " + s.kind };
/** @impl */ export const digit: Name<1n | 2n> = { who: () => "digit" };
/** @impl */ export const dogs: Name<Dog | null> = { who: () => "dogs" };`;
  const SYNTAX = `/** @syntax-methods Name */ export const __typesugar_syntax_methods_Name = true;
export type { Name } from "./lib.js";`;
  const USES = "digit, dogs, either, shape";
  const files = (text: string, isActive: boolean): Files => ({
    "lib.ts": LIB,
    "syntax.ts": SYNTAX,
    "main.ts": `${HEAD}import { ${USES}, type Dog, type Name, type Puppy, type Shape } from "./lib.js";
${isActive ? `import "./syntax.js";` : ""}
void [${USES}];
${text}`,
  });

  const PARTS: [string, string, string][] = [
    ["a literal", `"x".who()`, "Name<string>"],
    ["a const", `CONST.who()`, "Name<string>"],
    ["a let", `LET.who()`, "Name<string>"],
    ["a parameter", `((s: string) => s.who())("x")`, "Name<string>"],
    ["a number", `(5).who()`, "Name<number>"],
    ["a member", `CIRCLE.who()`, 'Name<{ kind: "circle"; r: number; }>'],
    ["a value that isn't null", `DOG.who()`, "Name<Dog>"],
    ["a literal of a union of literals", `ONE.who()`, "Name<1n>"],
  ];
  const parts = (isActive: boolean): Files => {
    const uses = PARTS.flatMap(([, use]) => [
      use,
      use.replace(/([\w".()]+)\.who/, "extend($1).who"),
    ]);
    return files(
      `type Circle = Extract<Shape, { kind: "circle" }>;
const CONST = "x", CIRCLE: Circle = { kind: "circle", r: 1 }, DOG: Dog = { bark: "" }, ONE = 1n as const;
let LET = "x";
${uses.map((use) => `void (() => ${use});`).join("\n")}`,
      isActive
    );
  };

  it.each([true, false])("isn't for one of its types: syntax %s", (isActive) => {
    const { located } = transformAll(parts(isActive));
    const errors = located["main.ts"].filter((d) => d.severity === "error");
    expect(errors.map((d) => /`Name<.*>`/.exec(d.message)?.[0])).toEqual(
      PARTS.flatMap(([, , type]) => Array(2).fill("`" + type + "`"))
    );
  });

  it("says which instance there is, and what to do", () => {
    const [error] = said(files(`export const is = "x".who();`, false));
    expect(error).toMatch(/^error: \[TS9001\] No instance found for `Name<string>`/);
    expect(error).toContain("or give the value the type string | number");
    for (const use of [`"x".who()`, `extend("x").who()`, `summon<Name<string>>()`]) {
      const { diagnostics } = transformAll(files(`export const is = ${use};`, false));
      expect(diagnostics["main.ts"][0]).toContain(
        'either ("./lib.js") is for string | number, not for string alone'
      );
    }
  });

  const NARROWED = `const isPuppy = (d: Dog | null): d is Puppy => d !== null && "age" in d;
export const f = (u: string | number, s: Shape, d: Dog | null): string[] => [
  typeof u === "string" ? u.who() + extend(u).who() : "",
  s.kind === "circle" ? s.who() + extend(s).who() : "",
  d !== null ? d.who() + extend(d).who() : "",
  isPuppy(d) ? d.who() + extend(d).who() : "",
];
const c: Shape = { kind: "circle", r: 1 };
const box: { s: Shape; u: string | number } = { s: c, u: 1 };
export const g = (): string[] => [
  c.who() + extend(c).who(),
  box.s.kind === "circle" && typeof box.u === "number" ? box.s.who() + extend(box.u).who() : "",
];
export const h = (a: 1n | 2n): string => a.who() + extend(a).who();
const puppy: Puppy = { bark: "", age: 1 };
export const is = [...f("x", c, puppy), ...g(), h(2n)];`;
  const NAMES = [
    "eithereither",
    "shape circleshape circle",
    "dogsdogs",
    "dogsdogs",
    "shape circleshape circle",
    "shape circleeither",
    "digitdigit",
  ];

  it.each([true, false])(
    "is for a value that is narrowed from it: a parameter, a const, a property, by a type guard; syntax %s",
    (isActive) => {
      expect(shows(files(NARROWED, isActive))).toEqual(NAMES);
    }
  );

  it.each([true, false])(
    "one for the narrowed type itself comes before it: syntax %s",
    (isActive) => {
      const text = `type Circle = Extract<Shape, { kind: "circle" }>;
/** @impl */ const circle: Name<Circle> = { who: () => "circle" };
void circle;
const f = (s: Shape): string => (s.kind === "circle" ? s.who() + extend(s).who() : s.who());
export const is = [f({ kind: "circle", r: 1 }), f({ kind: "square", s: 1 })];`;
      expect(shows(files(text, isActive))).toEqual(["circlecircle", "shape square"]);
    }
  );

  // The literal's base type makes it the whole union.
  it.each([true, false])("is for a union with a literal in it: syntax %s", (isActive) => {
    const text = `const f = (v: "a" | number): string[] => [v.who(), extend(v).who(), given(v)];
function given<A>(a: A, N: Name<A> = implicit()): string { return N.who(a); }
const v = 1 as "a" | number;
export const is = [...f("a"), ...f(1), summon<Name<string | number>>().who(v)];`;
    expect(shows(files(text, isActive))).toEqual(Array(7).fill("either"));
  });

  it.skipIf(!hasBuild)("the same in typesugar check", { timeout: CLI_TIMEOUT }, async () => {
    const texts: Files = {};
    const expected: string[] = [];
    for (const isActive of [true, false]) {
      const prefix = isActive ? "a-" : "b-";
      const rename = (t: string): string => t.replaceAll('from "./', `from "./${prefix}`);
      const narrowed = files(NARROWED, isActive);
      const main = parts(isActive)["main.ts"];
      for (const f of ["lib.ts", "syntax.ts"]) texts[prefix + f] = rename(narrowed[f]);
      const load = (t: string): string =>
        rename(t).replace('"./syntax.js"', `"./${prefix}syntax.js"`);
      texts[prefix + "narrowed.ts"] = load(narrowed["main.ts"]);
      texts[prefix + "parts.ts"] = load(main);
      const first = main.split("\n").findIndex((l) => l.startsWith("void (()")) + 1;
      for (let i = 0; i < 2 * PARTS.length; i++)
        expected.push(`${prefix}parts.ts:${first + i} TS9001`);
    }
    const { output } = await project("union", texts).cli("check");
    const errors = foundLines(output);
    expect(errors).toEqual(expected.sort());
  });
});

describe("an imported function of the method's name, beside an import that offers the method", () => {
  // Neither comes before the other: the call is ambiguous, whatever tag the instance has.
  it.each([
    [
      "a bare tag",
      "/** @impl */ export const eqP: Eq<P> = { equals: () => true, notEquals: () => false };",
    ],
    [
      "a long tag",
      "/** @impl Eq<P> */ export const eqP = { equals: (a: P, b: P) => a === b, notEquals: (a: P, b: P) => a !== b };",
    ],
    [
      "derived<...>()",
      `import { derived } from "typesugar";\nexport const eqP = derived<Eq<P>>();`,
    ],
  ])("is an error: %s", (_, instance) => {
    const errors = said({
      "p.ts": `import type { Eq } from "@typesugar/std";
export interface P { x: number }
${instance}
export function equals(a: P, b: P): boolean { return a.x - b.x < 1; }`,
      "main.ts": `import { equals, eqP, type P } from "./p.js";
const p: P = { x: 1 };
export const is = [p.equals(p), equals(p, p), eqP.equals(p, p)];`,
    });
    expect(errors).toEqual([expect.stringContaining("Ambiguous extension method 'equals'")]);
  });

  it("is an error for one of std's functions that make an instance", () => {
    const errors = said({
      "util.ts": `export const equals = (a: number[], b: number[]): string => "util" + a + b;`,
      "main.ts": `import { eqArray, eqNumber } from "@typesugar/std";
import { equals } from "./util.js";
export const is = [eqArray(eqNumber).equals([1], [1]), [1].equals([1])];`,
    });
    expect(errors).toEqual([expect.stringContaining("Ambiguous extension method 'equals'")]);
  });
});

describe("a value that may have the method as an entry", () => {
  const PACKAGES_EQ = { ...PACKAGES, "@typesugar/std/syntax/eq": {} };
  /**
   * `call` of a method of `x`, which has the type `type`. There is a `Label` for a `Shape`, and
   * one for a record of what has one.
   */
  const files = (type: string, call: string): Files => ({
    "main.ts": `import "typesugar/required";
import { extend } from "typesugar";
import "@typesugar/std/syntax/eq";
/** @typeclass */ interface Label<A> { label(a: A): string }
interface Shape { side: number }
/** @impl */ const shapeLabel: Label<Shape> = { label: () => "shape" };
/** @impl */ function labelOf<A>(L: Label<A>): Label<Record<string, A>> { return { label: () => "of" }; }
void [shapeLabel, labelOf];
const own = (): string => "own";
export const call = (x: ${type}): unknown => ${call};
export const is = [call({ label: own, equals: own } as never)];`,
  });
  const CALLS = ["x.label()", "extend(x).label()"];

  // By the type of the value: the keys that `label` can be, and what can be called.
  it.each([
    "Record<string, any>",
    "Record<string, () => string>",
    "Record<string, (() => string) | (() => number)>",
    "Record<string, Function>",
    "{ [k: `la${string}`]: () => string }",
    "{ [k: string]: any; side2?: number }",
    "{ [k: number]: string; [k: string]: any }",
  ])("is left alone: %s", (type) => {
    for (const call of CALLS) {
      const { code, diagnostics } = transformAll(files(type, call));
      expect(diagnostics["main.ts"]).toEqual([]);
      expect(run(code, "main.ts", PACKAGES_EQ).is).toEqual(["own"]);
    }
  });

  const saidOf = (type: string): string[][] =>
    CALLS.map((call) => transformAll(files(type, call)).diagnostics["main.ts"]);

  it.each(["number", "string | (() => string)", "unknown", "never"])(
    "has the error of its instance where an entry can't be called: Record<string, %s>",
    (value) => {
      const missing = [expect.stringContaining("[TS9001] No instance found for `Label<Record<")];
      expect(saidOf(`Record<string, ${value}>`)).toEqual([missing, missing]);
    }
  );

  it.each(["Record<number, any>", "{ [k: symbol]: any }", "{ [k: `data-${string}`]: any }"])(
    "has none by that name: %s",
    (type) => {
      const [own, extended] = saidOf(type);
      // `x.label()` is TypeScript's error.
      expect(own).toEqual([]);
      expect(extended).toEqual([expect.stringContaining("has no method 'label'")]);
    }
  );

  it("is left alone where the value is a type parameter, `this`, or `any`", () => {
    const { code, diagnostics } = transformAll({
      "main.ts": `import { extend } from "typesugar";
import "@typesugar/std/syntax/eq";
type Lib = Record<string, any>;
class C { [k: string]: any; go() { return [this.equals(1), extend(this).equals(1)]; } }
const own = (n: unknown): string => "own" + (n === 1);
const f = (lib: Lib) => [lib.equals(1), extend(lib).equals(1)];
const g = (lib: Lib, other: Lib) => lib.equals(other);
const h = <T extends Lib>(lib: T) => [lib.equals(1), extend(lib).equals(1)];
const i = (lib: any) => lib.equals(1);
const lib = { equals: own };
export const is = [f(lib), g(lib, lib), h(lib), i(lib), Object.assign(new C(), lib).go()].flat();`,
    });
    expect(diagnostics["main.ts"]).toEqual([]);
    const is = run(code, "main.ts", PACKAGES_EQ).is;
    expect(is).toEqual(["owntrue", "owntrue", "ownfalse", ...Array(5).fill("owntrue")]);
  });

  describe("is left alone where an instance is only for a union that the type is a part of", () => {
    const INSTANCES = `/** @typeclass */ export interface Label<A> { label(a: A): string }
export type Row = Record<string, ENTRY>;
/** TAG */ export const either: Label<Row | OTHER> = { label: () => "either" };
`;
    const USES = `const f = (x: Row) => [x.label(), extend(x).label()];
export const is = f({ label: () => "own" });
export { either };`;
    const TOP = `import { extend } from "typesugar";\n`;
    const cases = ["@impl", "@impl Label<Row | OTHER>"].flatMap((tag) =>
      ["undefined", "null", "string"].flatMap((other) =>
        ["any", "() => string"].map((entry) => ({ tag, other, entry }))
      )
    );
    it.each(cases)("$tag, $other, entries of $entry", ({ tag, other, entry }) => {
      const instances = INSTANCES.replace("TAG", tag)
        .replaceAll("OTHER", other)
        .replace("ENTRY", entry);
      const own: Files = { "main.ts": TOP + instances + USES };
      const imported: Files = {
        "main.ts": `${TOP}import { either, type Label, type Row } from "./rows.js";\n${USES}`,
        "rows.ts": instances,
      };
      for (const files of [own, imported]) {
        expect(run(transformAll(files).code, "main.ts").is).toEqual(["own", "own"]);
      }
      expect(said(own)).toEqual([]);
      // remove-in 0.7.0: the change. 0.5 called an import with a long tag.
      const change = expect.stringContaining(
        "[TS9054] This label() now calls the value's own. typesugar 0.5 used either"
      );
      expect(said(imported)).toEqual(tag === "@impl" ? [] : [change, change]);
    });
  });

  it("is left alone where a generic instance fits and its part is missing", () => {
    const { code, diagnostics } = transformAll({
      "main.ts": `import { extend } from "typesugar";
/** @typeclass */ interface Label<A> { label(a: A): string }
/** @impl */ function labelRow<V>(V: Label<V>): Label<Record<string, V>> {
  return { label: (r) => Object.values(r).map((v) => V.label(v)).join() };
}
const row: Record<string, any> = { label: () => "own" };
export const is = [row.label(), extend(row).label()];`,
    });
    expect(diagnostics["main.ts"]).toEqual([]);
    expect(run(code, "main.ts").is).toEqual(["own", "own"]);
  });

  it("has an instance that fits, and two that tie are an error", () => {
    const main = (rest: string): Files => ({
      "main.ts": `import { extend } from "typesugar";
/** @typeclass */ interface Label<A> { label(a: A): string }
/** @typeclass */ interface Name<A> { label(a: A): string }
type Row = Record<string, any>;
/** @impl */ const labelRow: Label<Row> = { label: (r) => "row " + Object.keys(r).join() };
${rest}
const row: Row = { a: 1 };
export const is = [row.label(), extend(row).label()];`,
    });
    const alone = transformAll(main(""));
    expect(alone.diagnostics["main.ts"]).toEqual([]);
    expect(run(alone.code, "main.ts").is).toEqual(["row a", "row a"]);
    const tied = transformAll(main(`/** @impl */ const nameRow: Name<Row> = { label: () => "" };`));
    expect(tied.diagnostics["main.ts"]).toEqual(
      Array(2).fill(expect.stringContaining("Ambiguous method 'label'"))
    );
  });

  describe("comes after an instance also where the value is a constant of the file", () => {
    const main = (value: string, use = "lib.tag(2)"): Files => ({
      "main.ts": `/** @typeclass */ interface Tag<A> { tag(a: A, n: number): string }
type Tags = Record<string, (n: number) => string>;
interface Lib { [name: string]: (n: number) => string }
/** @impl */ const tagTags: Tag<Tags> = { tag: (_, n) => "instance" + n };
const plus = (n: number): string => "entry" + (n + 1);
${value}
export const is = ${use};`,
    });

    it.each([
      `const lib: Tags = { tag: (n) => "entry" + n };`,
      `const lib: Record<string, (n: number) => string> = { tag: (n) => "entry" + n };`,
      `const lib: Record<string, (n: number) => string> = { tag: plus };`,
      `const lib: Record<string, (n: number) => string> = { tag(n) { let s = ""; while (n--) s += n; return s; } };`,
      `const lib: Lib = { tag: (n) => "entry" + n };`,
      `const lib = { tag: (n: number) => "entry" + n } as Tags;`,
    ])("%s", (value) => {
      for (const use of ["lib.tag(2)", "((lib: Tags) => lib.tag(2))(lib)"]) {
        expect(run(transformAll(main(value, use)).code, "main.ts").is).toBe("instance2");
      }
    });

    it("but not where none fits, or the type declares the method", () => {
      const declared = `const lib: Record<"tag", (n: number) => string> = { tag: plus };`;
      const files = main(declared);
      files["main.ts"] = files["main.ts"].replace("Tag<Tags>", "Tag<string>");
      for (const each of [main(declared), files]) {
        expect(run(transformAll(each).code, "main.ts").is).toBe("entry3");
      }
    });
  });
});

describe("a method that is called on `this`", () => {
  const CONSTANTS = `/** @impl */ const showMoney: Show<Money> = { show: (m) => "constant " + m.cents };
/** @impl */ const eqMoney: Eq<Money> = { equals: (a, b) => a.cents === b.cents, notEquals: () => false };`;
  const main = (tag: string, own: string, rest: string, ...uses: string[]): Files => ({
    "main.ts": `import { extend } from "typesugar";
import type { Eq, Show } from "@typesugar/std";
import "@typesugar/std/syntax/show";
import "@typesugar/std/syntax/eq";
${tag}
class Money {
  constructor(readonly cents: number) {}
  ${own}
  next(): this | undefined { return this; }
  uses(other: this) { return [${uses.join(", ")}]; }
}
${rest}
export const is = new Money(5).uses(new Money(5));`,
  });

  it.each([
    ["a derive", "/** @derive(Show, Eq) */", "", "Money(cents = 5)"],
    ["a constant", "", CONSTANTS, "constant 5"],
  ])("runs the instance of the class: %s", (_name, tag, rest, shown) => {
    const forms = [
      "this.show()",
      "extend(this).show()",
      "this?.show()",
      "this.next()?.show()",
      "other.show()",
      "((self: this) => self.show())(this)",
      "[this][0].show()",
    ];
    const equal = ["this.equals(other)", "extend(this).equals(other)"];
    expect(shows(main(tag, "", rest, ...forms, ...equal))).toEqual([
      ...forms.map(() => shown),
      true,
      true,
    ]);
  });

  it("runs the class's own method, and `extend` the instance", () => {
    const own = "show() { return 'own'; }";
    const uses = ["this.show()", "extend(this).show()"];
    const is = ["own", "Money(cents = 5)"];
    expect(shows(main("/** @derive(Show) */", own, "", ...uses))).toEqual(is);

    // remove-in 0.7.0: the message
    const constant = transformAll(main("", own, CONSTANTS, ...uses));
    expect(run(constant.code, "main.ts", PACKAGES).is).toEqual(["own", "constant 5"]);
    expect(constant.diagnostics["main.ts"]).toEqual([
      expect.stringContaining("now uses showMoney. typesugar 0.5 called the value's own"),
    ]);
  });

  // remove-in 0.7.0: this, with TS9054
  it("says that `extend` called an extension before what the class derives", () => {
    const show = `/** @extension */ function show(x: { cents: number }) { return "ext " + x.cents; }`;
    const derived = transformAll(main("/** @derive(Show) */", "", show, "extend(this).show()"));
    expect(run(derived.code, "main.ts", PACKAGES).is).toEqual(["Money(cents = 5)"]);
    expect(derived.diagnostics["main.ts"]).toEqual([
      expect.stringContaining("now uses Money.Show. typesugar 0.5 called the function show"),
    ]);
  });

  // remove-in 0.7.0: this, with TS9054
  it("says so beside a member of type `Function` too, which 0.5 took for no method", () => {
    const rest = `/** @impl */ const eqFunction: Eq<Function> = { equals: () => true, notEquals: () => false };
/** @extension */ function equals(a: { cents: number }, b: unknown) { return "ext"; }`;
    const own = `equals: Function = () => "own";`;
    const uses = ["extend(this).equals(other)", "this.equals(other)"];
    const { code, diagnostics } = transformAll(main("/** @derive(Eq) */", own, rest, ...uses));
    expect(run(code, "main.ts", PACKAGES).is).toEqual([true, "own"]);
    expect(diagnostics["main.ts"]).toEqual([
      expect.stringContaining("now uses Money.Eq. typesugar 0.5 called the function equals"),
      expect.stringContaining(
        "now calls the value's own. typesugar 0.5 called the function equals"
      ),
    ]);
  });

  it("runs a generic instance, which can lack its part", () => {
    const box = (instance: string): Files => ({
      "main.ts": `import type { Show } from "@typesugar/std";
import "@typesugar/std/syntax/show";
class Box<T> { constructor(readonly value: T) {} label() { return this.show(); } }
/** @impl */ ${instance}
export const is = new Box(5).label();`,
    });
    const whole = "function showBox<A>(): Show<Box<A>> { return { show: () => 'box' }; }";
    expect(shows(box(whole))).toBe("box");
    const ofPart =
      "function showBox<A>(A: Show<A>): Show<Box<A>> { return { show: (b) => A.show(b.value) }; }";
    expect(saidIn(box(ofPart))).toEqual([
      expect.stringContaining("[TS9001] No instance found for `Show<Box<T>>`"),
    ]);
  });
});

describe.skipIf(!hasBuild)("TypeScript's error about a method", () => {
  const project = cliProjects();
  const HEAD_OF = `import "typesugar/required";
import type { Show } from "@typesugar/std";
import "@typesugar/std/syntax/show";
`;

  it(
    "is hidden where an instance has it, for a class and its `this` too",
    { timeout: CLI_TIMEOUT },
    async () => {
      const { cli, dir } = project("hidden", {
        "main.ts": `${HEAD_OF}/** @derive(Show) */
class Money { constructor(readonly cents: number) {} label() { return this.show(); } }
class Coin { constructor(readonly cents: number) {} label() { return this.show(); } }
/** @impl */ const showCoin: Show<Coin> = { show: (c) => "coin " + c.cents };
const Same = Money;
console.log([new Money(1).label(), new Coin(2).label(), Same.show(new Money(3)), Coin.show(new Coin(4))].join());
`,
      });
      const { failed, output } = await cli("build");
      expect(foundLines(output)).toEqual([]);
      expect(failed, output).toBe(false);
      const file = path.join(dir, "out", "main.js");
      expect(execFileSync(process.execPath, [file], { encoding: "utf-8" }).trim()).toBe(
        "Money(cents = 1),coin 2,Money(cents = 3),coin 4"
      );
    }
  );

  it(
    "stands where a type has the tag of a derive, and no companion",
    { timeout: CLI_TIMEOUT },
    async () => {
      const { cli } = project("stands", {
        "main.ts": `${HEAD_OF}declare namespace Far {
  /** @derive(Show) */
  interface Point { x: number }
}
const p: Far.Point = { x: 1 };
p.show();
`,
      });
      for (const command of ["check", "build"]) {
        expect(foundLines((await cli(command)).output)).toEqual(["main.ts:9 TS2339"]);
      }
    }
  );
});

describe.skipIf(!hasBuild)("TypeScript knows what a method of the instance that runs gives", () => {
  const project = cliProjects();
  const TAGS = [
    ["bare", "/** @impl */ "],
    ["long", "/** @impl Join<Money> */ "],
  ];
  const join = (tag: string, name: string, sign: string): string =>
    `${tag}export const ${name}: Join<Money> = {
  join2: (a, b) => ({ cents: ${sign}(a.cents + b.cents) }),
  size: (a) => ${sign}a.cents,
};\n`;
  const texts: Files = {
    "tc.ts": `import "typesugar/required";
/** @typeclass */ export interface Join<A> { join2(a: A, b: A): A; size(a: A): number }
export interface Money { cents: number }`,
  };
  for (const [kind, tag] of TAGS) {
    texts[`${kind}.ts`] = `import type { Join, Money } from "./tc.js";\n${join(tag, "far", "-")}`;
    for (const isNear of [true, false]) {
      const head = `import "typesugar/required";
import { far } from "./${kind}.js";
import type { Join, Money } from "./tc.js";
void far;
${isNear ? join("/** @impl */ ", "near", "") : ""}const a: Money = { cents: 5 };\n`;
      const name = `${isNear ? "near" : "alone"}-${kind}`;
      texts[`good-${name}.ts`] = `${head}const out: number[] = [];
for (const x of [a, a.join2(a)]) out.push(x.size());
out.push(...[1, 2].map(() => a.join2(a)).map((m) => m.size()));
const sum = a.join2(a);
const f = () => sum;
export const is = [...out, f().size()];\n`;
      texts[`bad-${name}.ts`] = `${head}export const s: string = a.size();\na.join2("x");\n`;
    }
  }
  const NAMES = TAGS.flatMap(([kind]) => [`near-${kind}`, `alone-${kind}`]);
  const lineOf = (file: string, part: string): number =>
    texts[file].split("\n").findIndex((l) => l.includes(part)) + 1;

  it(
    "a wrong use is an error, also where a nearer instance runs",
    { timeout: CLI_TIMEOUT },
    async () => {
      const { output } = await project("types", texts).cli("check");
      // remove-in 0.7.0: the filter
      const errors = foundLines(output).filter((e) => !e.endsWith("TS9054"));
      expect(errors).toEqual(
        NAMES.flatMap((name) => {
          const file = `bad-${name}.ts`;
          return [
            `${file}:${lineOf(file, "= a.size()")} TS2322`,
            `${file}:${lineOf(file, `"x"`)} TS2345`,
          ];
        }).sort()
      );
    }
  );

  it("what follows the call has its methods too, and runs", { timeout: CLI_TIMEOUT }, async () => {
    const good = Object.fromEntries(Object.entries(texts).filter(([f]) => !f.startsWith("bad-")));
    good["all.ts"] =
      NAMES.map((name, i) => `import { is as r${i} } from "./good-${name}.js";\n`).join("") +
      `console.log(JSON.stringify([${NAMES.map((_, i) => `r${i}`)}]));`;
    const { cli, dir } = project("follow", good);
    const { failed, output } = await cli("build");
    expect(failed, output).toBe(false);
    const ran = execFileSync(process.execPath, [path.join(dir, "out", "all.js")], {
      encoding: "utf-8",
    });
    const near = [5, 10, 10, 10, 10];
    const alone = [-5, 10, 10, 10, 10];
    expect(JSON.parse(ran)).toEqual([near, alone, near, alone]);
  });
});

describe("where an error about a method is reported", () => {
  it("at the call, and not at the comment or the line before it", () => {
    const files: Files = {
      "lib.ts": `/** @typeclass */ export interface Name<A> { who(a: A): string }
export interface Dog { bark: string }
export interface Cat { lives: number }
export interface Cow { moo: string }
/** @impl */ export const dog: Name<Dog> = { who: () => "1" };
/** @impl */ export const some: Name<string | number> = { who: () => "some" };
/** @impl Name<Cow> */ export const cow: Name<Cow> = { who: () => "far" };`,
      "two.ts": `import type { Name, Dog } from "./lib.js";
/** @impl */ export const other: Name<Dog> = { who: () => "2" };`,
      "main.ts": `${HEAD}import { cow, dog, some, type Cat, type Cow, type Dog, type Name } from "./lib.js";
import { other } from "./two.js";
void [cow, dog, other, some];
/** @impl */ const near: Name<Cow> = { who: () => "near" };
const d: Dog = { bark: "" }, c: Cat = { lives: 1 }, w: Cow = { moo: "" };
export const all = [
  // ambiguous
  d.who(),
  // ambiguous
  extend(d)
    .who(),
  // there is none
  extend(c).who(),
  // only for a union
  "x".who(),
  // only for a union
  extend("x")
    .who(),
  // TS9054
  w
    .who(),
];`,
    };
    const lines = files["main.ts"].split("\n");
    const after = (comment: string): number[] =>
      lines.flatMap((l, i) => (l.trim() === `// ${comment}` ? [i + 2] : []));
    const { located } = transformAll(files);
    const places = located["main.ts"].map(({ line, message }) => ({ line, message }));
    const about = (part: string): number[] =>
      places.filter((p) => p.message.includes(part)).map((p) => p.line);
    expect(about("TS9052")).toEqual(after("ambiguous"));
    expect(about("there is no Name instance")).toEqual(after("there is none"));
    expect(about("Name<string>`")).toEqual(after("only for a union"));
    // remove-in 0.7.0: this, with `w` above
    expect(about("TS9054")).toEqual(after("TS9054"));
    expect(places).toHaveLength(6);
  });
});

describe("what decides whether an import offers a method, and what it calls", () => {
  it("a Functor's import is called itself", () => {
    const box = `type Kind<F, A> = (F & { readonly __kind__: A })["_" & keyof F];
export interface Box<A> { value: A }
export interface BoxF { readonly __kind__: unknown; readonly _: Box<this["__kind__"]> }
/** @typeclass */
export interface Functor<F> { mapped<A, B>(fa: Kind<F, A>, f: (a: A) => B): Kind<F, B> }
/** @impl Functor<BoxF> */
export const boxFunctor: Functor<BoxF> = { mapped: (fa: any, f: any) => ({ value: f(fa.value) }) } as any;`;
    const text = `${HEAD}import { boxFunctor, type Box } from "./box.js";
const box: Box<number> = { value: 1 };
export const is = [box.mapped((x) => x + 1), extend(box).mapped((x) => x + 1)];`;
    expect(shows({ "box.ts": box, "main.ts": text })).toEqual([{ value: 2 }, { value: 2 }]);
  });

  const far = (tag: string, name = "far"): string =>
    `${tag}export const ${name}: Show<M> = { show: () => "${name}" };\n`;
  const lib = (instances: string): string =>
    `import type { Eq, Ord, Show } from "typesugar";\nexport interface M { cents: number }\n${instances}`;
  const main = (imports: string, own: string, use = "m.show()"): string =>
    `${HEAD}${imports}\n${own}\nconst m: M = { cents: 1 };\nexport const is = ${use};`;
  const SYNTAX = `import "@typesugar/std/syntax/show";`;
  const FAR = `import { far, type M } from "./far.js";`;

  it("a literal has the instance of its base type, also where the typeclass gives its type back", () => {
    const text = `${HEAD}/** @typeclass */ interface Copy<A> { copy(a: A): A }
/** @impl */ const copyString: Copy<string> = { copy: (a) => a + "!" };
export const is = ["a".copy(), extend("a").copy()];`;
    expect(shows({ "main.ts": text })).toEqual(["a!", "a!"]);
  });

  it("two that fit, of a typeclass with two types, are one error for each call", () => {
    const text = `${HEAD}/** @typeclass */ interface Conv<A, B = string> { conv(a: A): B }
interface P { x: number }
/** @impl */ const one: Conv<P, string> = { conv: () => "one" };
/** @impl */ const two: Conv<P, string> = { conv: () => "two" };
const p: P = { x: 1 };
export const is = [
  summon<Conv<P>>().conv(p),
  extend(p).conv(),
  p.conv(),
];`;
    const errors = transformAll({ "main.ts": text }).located["main.ts"];
    expect(errors.filter((d) => d.severity === "error").map((d) => d.line)).toEqual([9, 10, 11]);
  });

  // remove-in 0.7.0: this
  it("TS9054 where 0.5 used a constant of the file without a tag, only if the syntax was there", () => {
    const own = `const mine: Show<M> = { show: () => "mine" };`;
    const files = (imports: string): Files => ({
      "far.ts": lib(far("/** @impl */ ")),
      "main.ts": main(imports, own),
    });
    const [warning, ...others] = said(files(`${SYNTAX}\n${FAR}`));
    expect(warning).toContain("[TS9054] This show() now uses far. typesugar 0.5 used mine");
    expect(others).toEqual([]);
    expect(shows(files(FAR))).toBe("far");
  });

  it("TS9054 beside the error that an instance is only for a part, as for extend", () => {
    const files: Files = {
      "name.ts": `/** @typeclass */ export interface Name<A> { who(a: A): string }
export enum Color { Red, Blue }
export const nameNumber: Name<number> = { who: () => "number" };`,
      "syntax.ts": `/** @syntax-methods Name */ export const __typesugar_syntax_methods_Name = true;
export type { Name } from "./name.js";`,
      "color.ts": `import type { Color, Name } from "./name.js";
/** @impl */ export const nameColor: Name<Color> = { who: () => "color" };`,
      "main.ts": `${HEAD}import { nameColor } from "./color.js";
import type { Name } from "./name.js";
import "./syntax.js";
void nameColor;
export type N = Name<number>;
const n: number = 1;
export const is = [
  n.who(),
  extend(n).who(),
];`,
    };
    // remove-in 0.7.0: the two TS9054
    const { located } = transformAll(files);
    const codes = located["main.ts"].map((d) => `${d.line} ${/TS9\d+/.exec(d.message)?.[0]}`);
    expect(codes).toEqual(["10 TS9054", "10 TS9001", "11 TS9054", "11 TS9001"]);
  });

  it("the equals of an Ord, for a type that has no Eq", () => {
    const ord = `/** @impl */ export const ordM: Ord<M> = { equals: () => "ord" } as never;`;
    const text = main(`import { ordM, type M } from "./far.js";`, "", "m.equals(m)");
    expect(shows({ "far.ts": lib(ord), "main.ts": text })).toBe("ord");
  });

  it("no method with other arguments: a function that takes them is called", () => {
    const box = `import type { Show } from "typesugar";
export interface Box<A> { a: A }
/** @impl */ export function showBox<A>(S: Show<A>): Show<Box<A>> { return { show: () => "box" }; }
export const show = <A>(b: Box<A>, n: number): string => "function " + n;`;
    const text = `${HEAD}import { show, showBox, type Box } from "./box.js";
const b: Box<number> = { a: 1 };
export const is = b.show(2);`;
    expect(shows({ "box.ts": box, "main.ts": text })).toBe("function 2");
  });

  it("an import with @extension is called itself, beside one of the same object without", () => {
    const imports = `${FAR}\n/** @extension */ import { far as named } from "./far.js";`;
    const own = `/** @impl */ const mine: Show<M> = { show: () => "mine" };`;
    const files = { "far.ts": lib(far("/** @impl */ ")), "main.ts": main(imports, own) };
    expect(shows(files)).toBe("far");
  });

  // remove-in 0.7.0: this
  it("TS9054 names the import that 0.5 called, whichever comes first", () => {
    const instances = far("/** @impl */ ", "bare") + far("/** @impl Show<M> */ ", "long");
    const imports = `import { bare, long, type M } from "./far.js";`;
    const own = `/** @impl */ const mine: Show<M> = { show: () => "mine" };`;
    const files = { "far.ts": lib(instances), "main.ts": main(imports, own) };
    expect(said(files)).toEqual([
      "warning: [TS9054] This show() now uses mine. typesugar 0.5 used long",
    ]);
  });
});

it("the import of a constant without a tag offers no method", () => {
  const { code } = transformAll({
    "money.ts": `import type { Show } from "@typesugar/std";
export interface Money { cents: number }
export const showMoney: Show<Money> = { show: (m) => "$" + m.cents / 100 };
`,
    "main.ts": `import { showMoney, type Money } from "./money.js";
const price: Money = { cents: 250 };
export const text = price.show();
`,
  });
  expect(code["main.ts"]).toContain("price.show()");
});

// What 0.5 did was read off the published 0.5.0.
describe("a call that ran something else in 0.5", () => {
  /** What the uses run, or "throws", and what is said of each. */
  function both(files: Files): { is: string[]; says: string[] } {
    const { is } = run(transformAll(files).code, "main.ts", PACKAGES) as { is: (() => unknown)[] };
    const shown = is.map((use) => {
      try {
        return String(use());
      } catch {
        return "throws";
      }
    });
    return { is: shown, says: said(files).map((d) => d.replace(/^warning: /, "")) };
  }
  const uses = (method: string, args = ""): string =>
    `export const is = [() => x.${method}(${args}), () => extend(x).${method}(${args})];`;

  // remove-in 0.7.0: these, with TS9054
  describe("an instance for a union, imported with a long tag, and std's fits better", () => {
    const wide = (tc: string, method: string, type: string, value: string): Files => ({
      "wide.ts": `import type { ${tc} } from "@typesugar/std";
export type T = ${type};
/** @impl ${tc}<T | undefined> */ export const wide: ${tc}<T | undefined> = {
  ${method}: () => "wide" as never,
};`,
      "main.ts": `import { extend } from "typesugar";
import { wide, type T } from "./wide.js";
void wide;
const x: T = ${value};
${uses(method)}`,
    });
    it.each([
      ["Show", "show", "number", "5", "5", "showNumber"],
      ["Show", "show", "number[]", "[5]", "[5]", "showArray(showNumber)"],
      ["Show", "show", "Date", "new Date(0)", "Date(1970-01-01T00:00:00.000Z)", "showDate"],
      [
        "Clone",
        "clone",
        "Record<string, number>",
        "{}",
        "[object Object]",
        "cloneRecord(cloneNumber)",
      ],
    ])("%s, %s() on a %s", (tc, method, type, value, shown, name) => {
      const { is, says } = both(wide(tc, method, type, value));
      expect(is).toEqual([shown, shown]);
      const change = expect.stringContaining(
        `[TS9054] This ${method}() now uses ${name}. typesugar 0.5 used wide`
      );
      expect(says).toEqual([change, change]);
    });
  });

  it("an instance for a union, and a generic one of std lacks its part: the value's own", () => {
    const files = (more = ""): Files => ({
      "configs.ts": `import type { Eq } from "typesugar";
export type Config = Record<string, any>;
/** @impl Eq<Config | undefined> */ export const eqC: Eq<Config | undefined> = ${ALWAYS_EQUAL};`,
      "main.ts": `import { extend, type Eq } from "typesugar";
import { eqC, type Config } from "./configs.js";
void eqC;
${more}const x: Config = { port: 1 };
${uses("equals", "x")}`,
    });
    const line = "/** @impl */ const eqConfig: Eq<Config> = eqC;";
    const change =
      "[TS9054] This equals() now calls the value's own. typesugar 0.5 used eqC\n" +
      `  = help: To use eqC here, declare: ${line}`;
    expect(both(files())).toEqual({ is: ["throws", "throws"], says: [change, change] });
    expect(both(files(`${line}\n`))).toEqual({ is: ["true", "true"], says: [] });
  });

  const ENTRIES = ["any", "(n?: number) => string"];
  it.each(ENTRIES)("the value's own entry, %s, and an import with a bare tag", (entry) => {
    const files = (use: string): Files => ({
      "rows.ts": `/** @typeclass */ export interface Label<A> { label(a: A, n?: number): string }
export type Row = Record<string, ${entry}>;
/** @impl */ export const labelRow: Label<Row> = { label: () => "labelRow" };`,
      "main.ts": `import { extend } from "typesugar";
import { labelRow, type Row } from "./rows.js";
void labelRow;
const x: Row = { label: () => "own" };
export const is = [() => ${use}];`,
    });
    expect(both(files("x.label()"))).toEqual({
      is: ["labelRow"],
      says: [
        "[TS9054] This label() now uses labelRow. typesugar 0.5 called the value's own\n" +
          '  = help: To call the value\'s own, write x["label"]()',
      ],
    });
    expect(both(files('x["label"]()'))).toEqual({ is: ["own"], says: [] });
    for (const [use, instead] of [
      ["x.label(1)", 'x["label"](...)'],
      ["({ r: x } as { r?: Row }).r?.label()", '({ r: x } as { r?: Row }).r?.["label"]()'],
      ["(x ?? {}).label()", '(x ?? {})["label"]()'],
    ]) {
      expect(both(files(use)).says).toEqual([expect.stringContaining(`write ${instead}`)]);
      const followed = files(instead.replace("...", "1"));
      expect(both(followed)).toEqual({ is: ["own"], says: [] });
      for (const noPropertyAccessFromIndexSignature of [true, false]) {
        expect(typecheck(followed, { noPropertyAccessFromIndexSignature })).toEqual([]);
      }
    }
    // `extend` found it in 0.5 too.
    expect(both(files("extend(x).label()"))).toEqual({ is: ["labelRow"], says: [] });
  });

  it("an imported function, which an entry stops now", () => {
    const files = (imports: string, use = "x.label()"): Files => ({
      "rows.ts": `/** @typeclass */ export interface Label<A> { label(a: A): string }
export type Row = Record<string, () => string>;
export function label(self: Row): string { return "function"; }
/** @impl */ export const labelRow: Label<Row> = { label: () => "labelRow" };`,
      "main.ts": `import { ${imports}, type Row } from "./rows.js";
const x: Row = { label: () => "own" };
export const is = [() => ${use}];`,
    });
    expect(both(files("label, labelRow"))).toEqual({
      is: ["labelRow"],
      says: [
        "[TS9054] This label() now uses labelRow. typesugar 0.5 called the function label\n" +
          "  = help: To call the function, write label(x)",
      ],
    });
    expect(both(files("label, labelRow", "label(x)"))).toEqual({ is: ["function"], says: [] });
  });

  it.each([
    "Record<string, () => string>",
    "Record<string, Function>",
    "{ label: any }",
    "{ label: Function }",
  ])("the value's own of %s, where 0.5 called a function", (type) => {
    const files = (use: string): Files => ({
      "rows.ts": `/** @typeclass */ export interface Label<A> { label(a: A): string }
export type Row = ${type};
export function label(self: Row): string { return "function"; }`,
      "main.ts": `import { label, type Row } from "./rows.js";
void label;
const x: Row = { label: () => "own" };
export const is = [() => ${use}];`,
    });
    expect(both(files("x.label()"))).toEqual({
      is: ["own"],
      says: [
        "[TS9054] This label() now calls the value's own. typesugar 0.5 called the function label\n" +
          "  = help: To call the function, write label(x)",
      ],
    });
    expect(both(files("label(x)"))).toEqual({ is: ["function"], says: [] });
    // To keep the value's own, without the warning.
    expect(both(files('x["label"]()'))).toEqual({ is: ["own"], says: [] });
  });

  it.each([
    [
      "a parameter has the name of the import",
      "{ label: any }",
      "((label: string) => x.label())('')",
    ],
    ["0.5 took the member for a method", "{ label: Function | (() => string) }", "x.label()"],
  ])("nothing where 0.5 called the value's own: %s", (_, type, use) => {
    const files = {
      "label.ts": `export function label(self: unknown): string { return "function"; }`,
      "main.ts": `import { label } from "./label.js";
void label;
const x: ${type} = { label: () => "own" };
export const is = [() => ${use}];`,
    };
    expect(both(files)).toEqual({ is: ["own"], says: [] });
  });

  it("only the error for `extend(x)` of an `x` that may be missing", () => {
    const files = {
      "label.ts": `export function label(self: unknown): string { return "function"; }`,
      "main.ts": `import { extend } from "typesugar";
import { label } from "./label.js";
void label;
const x = { label: () => "own" } as { label: any } | undefined;
export const is = [() => extend(x)?.label()];`,
    };
    expect(both(files).says).toEqual([
      expect.stringContaining("write `x?.label()` for the value's own"),
    ]);
  });

  describe("a value with a method of its own, that merely fits into the union of an instance", () => {
    const json = `import type { Show } from "typesugar";
export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
/** @impl */ export const showJson: Show<Json> = { show: (j) => JSON.stringify(j) };
/** @impl */ export const showAny: Show<object | null> = { show: () => "any" };
export const toText = (j: Json): string => showJson.show(j);`;
    it.each(["{ [key: string]: any; name: string }", "{ name: string; show(): string }"])(
      "%s",
      (type) => {
        const main = `import "@typesugar/std/syntax/show";
import { extend } from "typesugar";
import { toText } from "./json.js";
void toText;
interface Settings ${type}
const x: Settings = { name: "n", show: () => "own" };
${uses("show")}`;
        const files = { "json.ts": json, "main.ts": main };
        expect(both(files)).toEqual({ is: ["own", "own"], says: [] });
      }
    );

    it("a class", () => {
      const files = {
        "shapes.ts": `/** @typeclass */ export interface Label<A> { label(a: A): string }
export class Shape { [k: string]: any; label() { return "own"; } }
export class Plain { label() { return "own"; } }
/** @impl */ export const either: Label<Shape | null> = { label: () => "either" };
/** @impl */ export const plain: Label<Plain | null> = { label: () => "plain" };`,
        "main.ts": `import { extend } from "typesugar";
import { Plain, Shape } from "./shapes.js";
const x = new Shape(), y = new Plain();
export const is = [() => extend(x).label(), () => extend(y).label()];`,
      };
      expect(both(files)).toEqual({ is: ["own", "own"], says: [] });
    });
  });

  // remove-in 0.7.0: these, with TS9054
  describe("TS9054 for each", () => {
    const labels = `/** @typeclass */ export interface Label<A> { label(a: A): string }
/** @typeclass */ export interface Mark<A> { label(a: A): string }
export interface Row { [k: string]: any; name: string }
export type Bag = Record<string, any>;
export interface Other { other: number }
export const row = (): Row => ({ name: "n", label: () => "own" });
export function label(self: Row | number[]): string { return "function"; }
export const format = { label: (self: Row | number[]) => "format" };
/** @impl */ export const labelNumber: Label<number> = { label: () => "number" };
/** @impl */ export function labelList<A>(A: Label<A>): Label<A[]> {
  return { label: () => "list" };
}
export const any: Label<object | null> = { label: () => "any" };
/** @impl Label<Row | Other> */ export const either: Label<Row | Other> = { label: () => "either" };
/** @impl */ export const wideBag: Mark<Bag | Other> = { label: () => "wideBag" };`;
    const bags = `import type { Mark } from "./labels.js";
/** @impl */ const bag: Mark<Record<string, any>> = { label: () => "bag" };
export default bag;`;
    const files = (imports: string, use: string): Files => ({
      "labels.ts": labels,
      "bags.ts": bags,
      "main.ts": `import { extend } from "typesugar";
import { row, type Bag } from "./labels.js";
${imports}
const x = row(), xs = [1], bagged: Bag = x;
const maybe = row() as ReturnType<typeof row> | undefined;
void [xs, bagged, maybe];
export const is = [() => ${use}];`,
    });
    const own = "called the value's own";
    it.each([
      // An entry of the value, and an import that 0.5 didn't call.
      [
        'import { label } from "./labels.js";',
        "maybe?.label()",
        ["function", "calls the function label", own, 'the value\'s own, write maybe?.["label"]()'],
      ],
      [
        '/** @extension */ import { any } from "./labels.js";',
        "x.label()",
        ["any", "uses any", own, 'the value\'s own, write x["label"]()'],
      ],
      // `extend` asks for an instance first, and 0.5 knew none that a function makes.
      [
        'import { label } from "./labels.js";',
        "extend(xs).label()",
        [
          "list",
          "uses labelList(labelNumber)",
          "called the function label",
          "the function, write label(xs)",
        ],
      ],
      [
        '/** @extension */ import { format } from "./labels.js";',
        "extend(xs).label()",
        [
          "list",
          "uses labelList(labelNumber)",
          "called the function format.label",
          "the function, write format.label(xs)",
        ],
      ],
    ])("%s %s", (imports, use, [shown, now, before, how]) => {
      const unused = (says: string[]) => says.filter((d) => !d.startsWith("This @extension tag"));
      const { is, says } = both(files(imports, use));
      expect(is).toEqual([shown]);
      expect(unused(says)).toEqual([
        `[TS9054] This label() now ${now}. typesugar 0.5 ${before}\n  = help: To call ${how}`,
      ]);
      const followed = files(imports, how.replace(/^.*, write /, ""));
      expect(unused(both(followed).says)).toEqual([]);
      expect(typecheck(followed)).toEqual([]);
    });

    it("another instance, where `Record<string, any>` has a name", () => {
      const imports = `import { wideBag } from "./labels.js";
import bag from "./bags.js";
void [wideBag, bag];`;
      const { is, says } = both(files(imports, "extend(bagged).label()"));
      expect(is).toEqual(["bag"]);
      expect(says).toEqual([expect.stringContaining("now uses bag. typesugar 0.5 used wideBag")]);
    });

    it("std's for `string`, where there is one for the literal", () => {
      const main = `import { extend } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @impl */ const eqA: Eq<"a"> = { equals: () => false, notEquals: () => true };
void eqA;
export const is = [() => extend("a" as const).equals("a")];`;
      const { is, says } = both({ "main.ts": main });
      expect(is).toEqual(["false"]);
      expect(says).toEqual([expect.stringContaining("now uses eqA. typesugar 0.5 used eqString")]);
    });

    it("the value's own, that may be missing", () => {
      const main = `import "@typesugar/std/syntax/show";
import { type Show } from "typesugar";
class P { show() { return "own"; } }
/** @impl */ const showP: Show<P | undefined> = { show: () => "showP" };
void showP;
export const is = [() => ((p?: P) => p?.show())(new P())];`;
      const { is, says } = both({ "main.ts": main });
      expect(is).toEqual(["own"]);
      expect(says).toEqual([
        expect.stringContaining("now calls the value's own. typesugar 0.5 used showP"),
      ]);
      // No tag or import puts an instance before it.
      expect(says[0].split("\n").slice(1)).toEqual(["  = help: To use showP, write showP.show(p)"]);
      const direct = both({ "main.ts": main.replace("p?.show()", "showP.show(p)") });
      expect(direct).toEqual({ is: ["showP"], says: [] });
    });

    it('the import for `"a" | undefined`, where the value may be missing', () => {
      const marks = `/** @typeclass */ export interface Mark<A> { mark(a: A): string }
/** @impl Mark<"a" | undefined> */ export const maybeA: Mark<"a" | undefined> = { mark: () => "maybeA" };
/** @impl */ export const justA: Mark<"a"> = { mark: () => "justA" };`;
      const main = `import { maybeA } from "./marks.js";
void maybeA;
export const is = [() => ((a?: "a") => a?.mark())("a")];`;
      const { is, says } = both({ "marks.ts": marks, "main.ts": main });
      expect(is).toEqual(["justA"]);
      expect(says).toEqual([expect.stringContaining("now uses justA. typesugar 0.5 used maybeA")]);
    });

    it.each([
      // The function wasn't one for a value that may be missing.
      ["(self: string)", "string | undefined", "((s?: string) => s?.mark())(x)"],
      // Nor for a type with the members of another.
      ["<A>(self: Iterable<A>)", "string | null", "x.mark()"],
    ])("the import, beside a function %s", (self, type, use) => {
      const marks = `/** @typeclass */ export interface Mark<A> { mark(a: A): string }
/** @impl Mark<${type}> */ export const wide: Mark<${type}> = { mark: () => "wide" };
export function mark${self}: string { return "function"; }`;
      const main = `import { mark, wide } from "./marks.js";
void [mark, wide];
const x = "a" as string;
export const is = [() => ${use}];`;
      const { is, says } = both({ "marks.ts": marks, "main.ts": main });
      expect(is).toEqual(["function"]);
      expect(says).toEqual([
        expect.stringContaining("now calls the function mark. typesugar 0.5 used wide"),
      ]);
    });

    it("no line to declare or import std's, where a function has the method", () => {
      const main = `import "@typesugar/std/syntax/eq";
import type { Eq } from "@typesugar/std";
import { equals } from "./own.js";
const same: Eq<string>["equals"] = equals;
void same;
const x = "a" as string;
export const is = [() => x.equals(x)];`;
      const own = `export const equals = <A>(self: Iterable<A>, other: unknown): string => "function";`;
      const { is, says } = both({ "own.ts": own, "main.ts": main });
      expect(is).toEqual(["function"]);
      expect(says).toEqual([
        expect.stringContaining("now calls the function equals. typesugar 0.5 used eqString"),
      ]);
      expect(says[0]).not.toContain("help");
    });

    it("the file's own, for a method that is called on a class or on its companion", () => {
      const user = `import type { Json } from "@typesugar/std";
/** @derive(Json) */ export class User { constructor(readonly name: string) {} }
/** @derive(Json) */ export interface Role { readonly name: string }
export namespace Role { export const none = 0; }`;
      const main = `import "@typesugar/std/syntax/json";
import type { Json } from "@typesugar/std";
import { Role, User } from "./user.js";
const mine: Json<User> = { toJson: () => "", fromJson: () => new User("mine") };
const myRole: Json<Role> = { toJson: () => "", fromJson: () => ({ name: "myRole" }) };
void [mine, myRole];
const Alias = User;
const x = { name: "derived" };
export const is = [
  () => User.fromJson(x).name,
  () => Alias.fromJson(x).name,
  () => Role.fromJson(x).name,
];`;
      const { is, says } = both({ "user.ts": user, "main.ts": main });
      expect(is).toEqual(["derived", "derived", "derived"]);
      expect(says).toEqual(
        [
          ["User.Json", "mine"],
          ["User.Json", "mine"],
          ["Role.Json", "myRole"],
        ].map(([now, before]) =>
          expect.stringContaining(
            `now uses ${now}. typesugar 0.5 used ${before}\n  = help: To use it, add`
          )
        )
      );
    });

    it("the file's own, for `extend(User).show(x)`, which is `User.show(x)`", () => {
      const user = `import type { Show } from "@typesugar/std";
/** @derive(Show) */ export class User { constructor(readonly name: string) {} }`;
      const main = `import "@typesugar/std/syntax/show";
import { extend } from "typesugar";
import type { Show } from "@typesugar/std";
import { User } from "./user.js";
const mine: Show<User> = { show: () => "mine" };
void mine;
const x = new User("a");
export const is = [() => User.show(x), () => extend(User).show(x)];`;
      const { is, says } = both({ "user.ts": user, "main.ts": main });
      expect(is).toEqual(['User(name = "a")', 'User(name = "a")']);
      const now = expect.stringContaining("now uses User.Show. typesugar 0.5 used mine");
      expect(says).toEqual([now, now]);
    });

    it("the import, where the file's own generic function takes the value by its members", () => {
      const main = `import * as Str from "./str.js";
/** @extension */ function first<A>(self: Iterable<A>): string { return "own"; }
export const is = [() => ("ab" as string).first(), () => new Set([1]).first()];`;
      const str = `export const first = (self: string): string => "Str";`;
      const { is, says } = both({ "str.ts": str, "main.ts": main });
      expect(is).toEqual(["own", "own"]);
      expect(says).toEqual([
        expect.stringContaining(
          "now calls the function first. typesugar 0.5 called the function Str.first"
        ),
      ]);
    });

    it.each([
      ["import { nameP as other }", "export const nameP"],
      ["import other", "const nameP"],
    ])("%s, by the name that the file has for it", (how, declared) => {
      const files = (tag: string, type: string): Files => ({
        "names.ts": `/** @typeclass */ export interface Name<A> { who(a: A): string }
export interface P { x: number }`,
        "i.ts": `import type { Name, P } from "./names.js";
${tag} ${declared}: Name<${type}> = { who: () => "nameP" };
${how.includes("{") ? "" : "export default nameP;"}`,
        "main.ts": `import { extend } from "typesugar";
import type { Name, P } from "./names.js";
${how} from "./i.js";
void other;
const mine: Name<P> = { who: () => "mine" };
void mine;
const p = { x: 1 } as P;
export const is = [() => p.who(), () => extend(p).who()];`,
      });
      const tag = "/** @impl Name<P> */";
      const { is, says } = both(files(tag, "P"));
      expect(is).toEqual(["nameP", "nameP"]);
      expect(says).toEqual([expect.stringContaining("now uses other. typesugar 0.5 used mine")]);
      // The error says why the import isn't used, and that is all.
      const partly = files("/** @impl Name<P | undefined> */", "P | undefined");
      partly["main.ts"] = partly["main.ts"].replace(/const mine.*\nvoid mine;\n/, "");
      const error = expect.stringMatching(
        /TS9001.*\n.*other \("\.\/i\.js"\) is for P \| undefined/
      );
      expect(transformAll(partly).diagnostics["main.ts"]).toEqual([error, error]);
    });

    it("nothing where the value has the method, after a `?.` that TypeScript doesn't need", () => {
      const main = `import "@typesugar/std/syntax/eq";
import type { Eq } from "@typesugar/std";
class Money { equals(other: Money): string { return "own"; } }
/** @impl */ const eqMoney: Eq<Money> = { equals: () => false, notEquals: () => false };
void eqMoney;
const x = new Money();
const list = [x], byName: Record<string, Money> = { x };
export const is = [() => list[0]?.equals(x), () => byName.x?.equals(x), () => x.equals(x)];`;
      expect(both({ "main.ts": main })).toEqual({ is: ["own", "own", "own"], says: [] });
    });

    it("the instance of the type as it is written, where a chain starts with `null`", () => {
      const main = (missing: string): string => `import "@typesugar/std/syntax/eq";
import type { Eq } from "@typesugar/std";
class Money { equals(other: Money): string { return "own"; } }
/** @impl */ const eqMaybe: Eq<Money | ${missing}> = { equals: () => false, notEquals: () => false };
void eqMaybe;
const x = new Money();
const find = (): Money | null => x;
export const is = [() => find()?.equals(x)];`;
      const { is, says } = both({ "main.ts": main("null") });
      expect(is).toEqual(["own"]);
      expect(says).toEqual([
        expect.stringContaining("now calls the value's own. typesugar 0.5 used eqMaybe"),
      ]);
      expect(both({ "main.ts": main("undefined") })).toEqual({ is: ["own"], says: [] });
    });

    it.each([
      {
        entry: "any",
        runs: "label",
        change: ["now calls the function label. typesugar 0.5 called the value's own"],
      },
      { entry: "() => string", runs: "own", change: [] },
    ])("after a `?.`, with a function that the file declares, entries of $entry", (expected) => {
      const main = `type Entries = Record<string, ${expected.entry}>;
/** @extension */ function label(self: Entries): string { void self; return "label"; }
const x: Entries = (() => ({ label: () => "own" }))();
export const is = [
  () => ((y?: Entries) => y?.label())(x),
  () => ((o?: { of: Entries }) => o?.of.label())({ of: x }),
];`;
      const { is, says } = both({ "main.ts": main });
      expect(is).toEqual([expected.runs, expected.runs]);
      const change = expected.change.map((c) => expect.stringContaining(c));
      expect(says).toEqual([...change, ...change]);
    });

    it("the entry of `extend(x)`, though its type doesn't say that it can be called", () => {
      const names = `/** @typeclass */ export interface Name<A> { who(a: A): string }
type Entries = Record<string, unknown>;
export const nameAll: Name<Entries | undefined> = { who: () => "nameAll" };`;
      const main = `import { extend } from "typesugar";
/** @extension */ import { nameAll } from "./names.js";
void nameAll;
type Mine = Record<string, unknown>;
const x = ((): Mine => ({ who: () => "own" }))();
export const is = [() => extend(x).who()];`;
      const { is, says } = both({ "names.ts": names, "main.ts": main });
      expect(is).toEqual(["nameAll"]);
      expect(says).toEqual([
        "[TS9054] This who() now uses nameAll. typesugar 0.5 called the value's own",
      ]);
    });

    it("the instance for the whole type, with a `?.` after `extend`", () => {
      const p = `import type { Clone } from "typesugar";
/** @derive(Clone) */ export interface P { x: number }
/** @impl Clone<P | null | undefined> */
export const cloneAny: Clone<P | null | undefined> = { clone: () => ({ x: 0 }) };`;
      const main = `import { extend } from "typesugar";
import { cloneAny, type P } from "./p.js";
void cloneAny;
const p = { x: 1 } as P | null;
export const is = [() => (extend(p)?.clone() as P).x];`;
      const { is, says } = both({ "p.ts": p, "main.ts": main });
      expect(is).toEqual(["1"]);
      expect(says).toEqual([expect.stringContaining("typesugar 0.5 used cloneAny")]);
    });

    it("nothing for a function that `extend(x)?.m()` called and calls, with an instance beside it", () => {
      const p = `/** @typeclass */ export interface Name<A> { who(a: A): string }
export interface P { n: number }
export const who = (p: P | null): string => (void p, "who");`;
      const main = `import { extend } from "typesugar";
import type { Name, P } from "./p.js";
import { who } from "./p.js";
void who;
/** @impl */ const mine: Name<P> = { who: () => "mine" };
const p = { n: 1 } as P | null;
export const is = [() => extend(p)?.who() as string];`;
      const { is, says } = both({ "p.ts": p, "main.ts": main });
      expect(is).toEqual(["who"]);
      expect(says).toEqual([]);
    });

    it("nothing beside the error for an `any`, where 0.5 called the value's own", () => {
      const names = `/** @typeclass */ export interface Name<A> { who(a: A): string }
export const nameP: Name<{ n: number }> = { who: () => "nameP" };
export const who = (p: { n: number }): string => (void p, "who");`;
      const main = `import { extend } from "typesugar";
/** @extension */ import { nameP } from "./names.js";
import { who } from "./names.js";
void [nameP, who];
const p: any = { n: 1, who: () => "own" };
export const is = [() => extend(p).who()];`;
      const { says } = both({ "names.ts": names, "main.ts": main });
      expect(says).toEqual([
        expect.stringContaining("error: extend(p).who(): typesugar can't tell the type"),
        expect.stringContaining("This @extension tag has no effect"),
      ]);
    });

    it("nothing for a function beside an imported instance for a union, which 0.5 refused", () => {
      const names = `/** @typeclass */ export interface Name<A> { who(a: A): string }
/** @impl Name<number | null> */
export const maybe: Name<number | null> = { who: () => "maybe" };
export const who = (n: number): string => (void n, "who");`;
      const main = `import { maybe, who } from "./names.js";
void [maybe, who];
const n = 5 as number;
export const is = [() => n.who()];`;
      const { is, says } = both({ "names.ts": names, "main.ts": main });
      expect(is).toEqual(["who"]);
      expect(says).toEqual([]);
    });

    it("nothing where 0.5 refused the call, though it would have found something after that", () => {
      const rows = `import type { Show } from "@typesugar/std";
export class Row { of = 1; }
export const show = (row: Row): string => (void row, "function");
export const format = { shout: (self: string) => (void self, "format") };
export const shout = (self: string): string => (void self, "function");
/** @typeclass */ export interface Shout<A> { shout(a: A): string }
/** @impl Show<Row | number> */
export const either: Show<Row | number> = { show: () => "either" };
/** @impl */ export const shoutA: Shout<"a"> = { shout: () => "shoutA" };`;
      const main = `import { extend } from "typesugar";
import type { Show } from "@typesugar/std";
import "@typesugar/std/syntax/show";
import { either, Row, shout, shoutA, show, type Shout } from "./rows.js";
/** @extension */ import { format } from "./rows.js";
/** @impl */ const own: Show<Row> = { show: () => "own" };
const untagged: Shout<"a"> = { shout: () => "untagged" };
void [either, format, own, shout, shoutA, show, untagged];
const x = new Row();
export const is = [() => x.show(), () => extend("a" as const).shout()];`;
      const { is, says } = both({ "rows.ts": rows, "main.ts": main });
      expect(is).toEqual(["function", "shoutA"]);
      expect(says).toEqual([expect.stringContaining("This @extension tag has no effect")]);
    });

    it("the value's own, which only a part of it has: there is no way to call that now", () => {
      const names = `/** @typeclass */ export interface Name<A> { who(a: A): string }
export class P { who(): string { return "own"; } }
export class Q { q = 1; }
export const any: Name<object | null> = { who: () => "any" };`;
      const main = `import { extend } from "typesugar";
import { P, Q } from "./names.js";
/** @extension */ import { any } from "./names.js";
void any;
const x = (() => new P())() as P | Q;
export const is = [() => extend(x).who()];`;
      const { is, says } = both({ "names.ts": names, "main.ts": main });
      expect(is).toEqual(["any"]);
      expect(says).toEqual([
        "[TS9054] This who() now uses any. typesugar 0.5 called the value's own",
      ]);
    });

    it.each([
      { entry: "any", runs: "label", change: [] },
      {
        entry: "() => string",
        runs: "own",
        change: ["now calls the value's own. typesugar 0.5 called the function label"],
      },
    ])("a chain that starts with a call or an entry, entries of $entry", (expected) => {
      const main = `import { label, find, type Entries } from "./entries.js";
void label;
const all: Record<string, Entries> = { x: find() };
export const is = [() => find()?.label(), () => all['x']?.label()];`;
      const entries = `export type Entries = Record<string, ${expected.entry}> | null;
export const find = (): Entries => ({ label: () => "own" });
export const label = (self: Entries): string => (void self, "label");`;
      const { is, says } = both({ "entries.ts": entries, "main.ts": main });
      expect(is).toEqual([expected.runs, expected.runs]);
      const change = expected.change.map((c) => expect.stringContaining(c));
      expect(says).toEqual([...change, ...change]);
    });

    it("no way to have an instance that the file can't name, where the value's own comes first", () => {
      const names = `/** @typeclass */ export interface Name<A> { who(a: A): string }
/** @syntax-methods Name */ export const __typesugar_syntax_methods_Name = true;
export class P { who(): string { return "own"; } }
/** @impl */ export const maybeP: Name<P | undefined> = { who: () => "maybeP" };`;
      const main = `import "./names.js";
import { P } from "./names.js";
const find = (): P | undefined => new P();
export const is = [() => find()?.who()];`;
      const { is, says } = both({ "names.ts": names, "main.ts": main });
      expect(is).toEqual(["own"]);
      expect(says).toEqual([
        "[TS9054] This who() now calls the value's own. typesugar 0.5 used maybeP",
      ]);
    });

    it("nothing for an import, where the `?.` comes before another part of the chain", () => {
      const names = `/** @typeclass */ export interface Name<A> { who(a: A): string }
export class P { who(): string { return "own"; } }
/** @impl Name<P | undefined> */
export const maybeP: Name<P | undefined> = { who: () => "maybeP" };`;
      const main = `import { maybeP, P } from "./names.js";
void maybeP;
const box = { of: new P() } as { of: P } | undefined;
export const is = [() => box?.of.who()];`;
      const files = { "names.ts": names, "main.ts": main };
      expect(both(files)).toEqual({ is: ["own"], says: [] });
    });

    it("nothing for an import that 0.5 had no use for there, where another has the method now", () => {
      const names = `/** @typeclass */ export interface Name<A> { who(a: A): string }
export class P { p = 1; }
/** @impl Name<P | undefined> */
export const maybeP: Name<P | undefined> = { who: () => "maybeP" };
/** @impl Name<P> */ export const nameP: Name<P> = { who: () => "nameP" };`;
      const main = `import { maybeP, nameP, P } from "./names.js";
void [maybeP, nameP];
const box = { of: new P() } as { of: P } | undefined;
export const is = [() => box?.of.who()];`;
      expect(both({ "names.ts": names, "main.ts": main })).toEqual({ is: ["nameP"], says: [] });
    });

    it.each(["Record<string, any>", "Map<string, any>"])(
      "a constant's own, where its type is written %s",
      (type) => {
        const files = (use: string, of = type): Files => ({
          "names.ts": `/** @typeclass */ export interface Name<A> { who(a: A): string }
export const nameAny: Name<${of}> = { who: () => "nameAny" };
export const make = (): any => ({ who: () => "own" });`,
          "main.ts": `import { extend } from "typesugar";
import { make } from "./names.js";
/** @extension */ import { nameAny } from "./names.js";
const own = (): any => ({ who: () => "own" });
const x: ${type} = own();
let y: ${type} = make();
export const is = [() => ${use}];`,
        });
        // `extend(x)` looked for an instance of the type itself first.
        for (const before of [files("x.who()"), files("extend(x).who()", `${type} | number`)]) {
          const { is, says } = both(before);
          expect(is).toEqual(["nameAny"]);
          expect(says).toEqual([
            expect.stringContaining("now uses nameAny. typesugar 0.5 called the value's own"),
          ]);
        }
        for (const use of ["y.who()", "extend(x).who()", "extend(y).who()"]) {
          expect(both(files(use))).toEqual({ is: ["nameAny"], says: [] });
        }
      }
    );

    it("nothing where it is the same", () => {
      const named = 'import { label } from "./labels.js";';
      const tagged = '/** @extension */ import { either } from "./labels.js";';
      for (const [imports, use, shown] of [
        [named, "x.label()", "function"],
        [named, "extend(x).label()", "function"],
        [tagged, "x.label()", "either"],
        [tagged, "extend(x).label()", "either"],
      ]) {
        expect(both(files(imports, use))).toEqual({ is: [shown], says: [] });
      }
    });

    it("nothing but the error where two imports have the method", () => {
      const imports = 'import { label, labelList } from "./labels.js"; void labelList;';
      expect(transformAll(files(imports, "xs.label()")).diagnostics["main.ts"]).toEqual([
        expect.stringContaining("Ambiguous extension method 'label'"),
      ]);
    });

    it("nothing but the error where two functions take the value, and in 0.5 one did", () => {
      const names = `export class P { p = 1; }
export const show = (p: P | undefined): string => (void p, "function");
export const format = { show: (p: P) => (void p, "format") };`;
      const main = `import { extend } from "typesugar";
import "@typesugar/std/syntax/show";
import { P, show } from "./names.js";
/** @extension */ import { format } from "./names.js";
void [format, show];
const maybe = new P() as P | undefined;
export const is = [() => maybe?.show(), () => extend(maybe)?.show()];`;
      expect(both({ "names.ts": names, "main.ts": main }).says).toEqual([
        expect.stringContaining("error: Ambiguous extension method 'show'"),
        expect.stringContaining("This @extension tag has no effect"),
      ]);
    });
  });

  it("`extend(x as T).label()` calls what `extend(x).label()` does", () => {
    const files = {
      "rows.ts": `export interface Row { [k: string]: any; name: string }
export const label = (self: Row): string => "function";`,
      "main.ts": `import { extend } from "typesugar";
import { label, type Row } from "./rows.js";
const x: Row = { name: "n", label: () => "own" };
export const is = [() => extend(x).label(), () => extend(x as Row).label()];`,
    };
    expect(both(files)).toEqual({ is: ["function", "function"], says: [] });
  });

  it("a method that is only declared by `declare global` isn't the value's own", () => {
    const files = (imported: string): Files => ({
      "names.ts": `/** @typeclass */ export interface Name<A> { who(a: A): string }
/** @impl Name<Date | undefined> */ export const maybe: Name<Date | undefined> = { who: () => "maybe" };`,
      "main.ts": `import { extend } from "typesugar";
${imported}
declare global { interface Date { who(): string } }
export const is = [() => extend(new Date(0)).who()];`,
    });
    const errors = (imported: string) => transformAll(files(imported)).diagnostics["main.ts"];
    expect(errors('import { maybe } from "./names.js"; void maybe;')).toEqual([
      expect.stringContaining("[TS9001] No instance found for `Name<Date>`"),
    ]);
    expect(errors("")).toEqual([
      expect.stringMatching(
        /^error: extend\(new Date\(0\)\)\.who\(\): .* 'who' is declared only in a/
      ),
    ]);
  });
});
