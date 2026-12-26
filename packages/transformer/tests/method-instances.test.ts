/**
 * Which instance a method runs (PEP-073): `x.show()`, `extend(x).show()` and
 * `summon<Show<T>>().show(x)` run the same one, or give the same error. The tables run what
 * the build writes: each instance shows its own name.
 */
import { describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import * as syntax from "@typesugar/std/syntax/show";
import { CLI_TIMEOUT, cliProjects, found, hasBuild } from "./cli-project.js";
import { run, transformAll, type Files } from "./external-types-harness.js";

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
      const said = found(output).map((e) => e.replace(/\((\d+),\d+\)/, ":$1"));
      // TS9054 has tests of its own, below.
      expect(said.filter((e) => isUse(e) && !e.endsWith("TS9054"))).toEqual(errors.sort());
    }
  );
});

const HEAD = `import "typesugar/required";
import { type Eq, type Show, derived, extend, implicit, summon } from "typesugar";\n`;

/** The messages of main.ts, without their notes. */
function said(files: Files): string[] {
  return transformAll(files).diagnostics["main.ts"].map((d) =>
    d
      .split("\n")
      .filter((l) => !/^\s*= note/.test(l))
      .join("\n")
  );
}

const shows = (files: Files): unknown => {
  const { code, diagnostics } = transformAll(files);
  expect(diagnostics["main.ts"].filter((d) => !d.startsWith("info"))).toEqual([]);
  return run(code, "main.ts", PACKAGES).is;
};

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
    expect(shows({ "main.ts": main })).toEqual([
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
    expect(summoned).toBe(extended);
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
        "  = help: To use it, remove the @impl tag from mine. Other uses of mine change too",
    ]);
  });

  it("nothing for a bare tag, whose import had no method in 0.5", () => {
    expect(shows(money("/** @impl */ "))).toBe("mine");
  });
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

  it("an Eq has the call of equals, where the import is an Ord", () => {
    const files: Files = {
      "p.ts": `import "typesugar/required";
import type { Ord } from "typesugar";
export interface P { x: number }
/** @impl */ export const ordP: Ord<P> = { equals: () => false, notEquals: () => true, compare: () => 0 };`,
      "main.ts": `${HEAD}import { ordP, type P } from "./p.js";
void ordP;
/** @impl */ const eqP: Eq<P> = { equals: () => true, notEquals: () => false };
const p: P = { x: 1 };
export const is = [p.equals(p), extend(p).equals(p), p.compare(p)];`,
    };
    expect(shows(files)).toEqual([true, true, 0]);
  });
});

describe("a value narrowed to a part of a union", () => {
  it("has the methods of the instance that is imported for the union", () => {
    const files: Files = {
      "shape.ts": `import "typesugar/required";
import type { Clone } from "typesugar";
export type Shape = { kind: "circle"; r: number } | { kind: "square"; s: number };
/** @impl */ export const cloneShape: Clone<Shape> = { clone: (s) => ({ ...s }) };`,
      "main.ts": `${HEAD}import { cloneShape, type Shape } from "./shape.js";
void cloneShape;
const radius = (s: Shape): unknown => {
  if (s.kind !== "circle") return 0;
  const copy = s.clone();
  return copy.kind === "circle" ? [copy.r, extend(s).clone()] : 0;
};
export const is = radius({ kind: "circle", r: 2 });`,
    };
    expect(shows(files)).toEqual([2, { kind: "circle", r: 2 }]);
  });
});

describe("the companion of a type that no import gives a value for", () => {
  const POINT = (type: string): string => `${HEAD}/** @derive(Show) */
${type} Point { x: number }
export const mk = (x: number): Point => ({ x });`;
  const USES = `const p = mk(1);
export const is = [summon<Show<typeof p>>().show(p), extend(p).show(), p.show()];`;
  const main = (imports: string): string =>
    `${HEAD}import "@typesugar/std/syntax/show";\n${imports}\n${USES}`;

  it.each<[string, Files]>([
    [
      "a module that exports only the type",
      {
        "point.ts": POINT("export interface"),
        "index.ts": `export type { Point } from "./point.js";\nexport { mk } from "./point.js";`,
        "main.ts": main(`import { mk } from "./index.js";`),
      },
    ],
    [
      "an interface that is a default export",
      {
        "point.ts": POINT("export default interface"),
        "main.ts": main(`import type P from "./point.js";\nimport { mk } from "./point.js";`),
      },
    ],
    [
      "that, exported again by another module",
      {
        "point.ts": POINT("export default interface"),
        "index.ts": `export { mk, type default as P } from "./point.js";`,
        "main.ts": main(`import { mk } from "./index.js";`),
      },
    ],
  ])("is found for %s", (_name, files) => {
    expect(shows(files)).toEqual(Array(3).fill("Point(x = 1)"));
  });
});
