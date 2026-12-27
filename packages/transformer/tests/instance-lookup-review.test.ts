/**
 * Programs that the review of PEP-073 Wave 1, stage 1 found: each had another
 * instance than its type's, or advice that doesn't compile.
 */
import { describe, expect, it } from "vitest";
import { transformAll, typecheck, type Files } from "./external-types-harness.js";

const SAME = "{ equals: () => true, notEquals: () => false }";
const B = 'export { loose as b } from "./a.js";';
const D = `import type { Eq } from "@typesugar/std";
/** @impl */ const own: Eq<string> = ${SAME};
export default own;
`;
const HEAD = `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
`;
const MONEY = `import { derive } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */ export interface Money { cents: number }
`;

function mainOf(files: Files): { code: string; said: string } {
  const { code, diagnostics } = transformAll(files);
  return { code: code["main.ts"], said: diagnostics["main.ts"].join("\n") };
}

describe("a typeclass that gives its type through an alias", () => {
  it.each([
    ["an alias of a function", "type Sink<T> = (value: T) => void;"],
    ["an interface", "interface Sink<T> { (value: T): void }"],
  ])("isn't served by a wider primitive: %s", (_, sink) => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${sink}
/** @typeclass */ interface Samples<A> { each(sink: Sink<A>): void }
/** @impl */ const words: Samples<string> = { each: (sink) => sink("hello") };
export const sizes = summon<Samples<"s" | "m">>();
`,
    });
    expect(said).toContain("[TS9001]");
  });

  it.each([
    ["an alias of an array", "sinks: Sinks<A>"],
    ["an import type", 'sink: import("./sink.js").Sink<A>'],
    ["the type of a generic function", "sink: typeof take<A>"],
    ["a conditional type", "a: A extends string ? (value: A) => void : never"],
    ["a mapped type", "a: { [K in keyof A]: (value: A) => void }"],
    ["an indexed-access type", 'a: { sink(value: A): void }["sink"]'],
    ["an intersection", "a: A & { sink(value: A): void }"],
    ["the instance itself", "a: A, other: Samples<A>"],
    ["this", "a: A, other: this"],
  ])("isn't served by a wider primitive: %s", (_, param) => {
    const { said } = mainOf({
      "sink.ts": "export type Sink<T> = (value: T) => void;\n",
      "main.ts": `import { summon } from "typesugar";
type Sinks<T> = ((value: T) => void)[];
declare function take<T>(value: T): void;
/** @typeclass */ interface Samples<A> { each(${param}): void }
/** @impl */ const words: Samples<string> = null!;
export const sizes = summon<Samples<"s" | "m">>();
export { type Sinks, take };
`,
    });
    expect(said).toContain("[TS9001]");
  });

  it("is served by one if it only takes it, in any of the usual forms", () => {
    const { said, code } = mainOf({
      "main.ts": `import { summon } from "typesugar";
/** @typeclass */ interface Samples<A> {
  one(a: A, more?: readonly A[], ...rest: ReadonlyArray<A>[]): boolean;
  all: (of: { list: [first: A, ...rest: A[]] | null; each(give: (a: A) => void): void }) => string;
  by<K>(key: K, get: (key: K) => A): K;
}
/** @impl */ const words: Samples<string> = null!;
export const sizes = summon<Samples<"s" | "m">>();
`,
    });
    expect(said).toBe("");
    expect(code).toContain("sizes = words");
  });

  it.each([
    ["its base gives it", "interface Source<A> { get(): A }", "Source<A>"],
    [
      "its base takes a function of it",
      "interface Each<B> { each(b: B): void }",
      "Each<(a: A) => void>",
    ],
  ])("isn't served by a wider primitive when %s", (_, base, from) => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${base}
/** @typeclass */ interface Both<A> extends ${from} { same(a: A, b: A): boolean }
/** @impl */ const words: Both<string> = null!;
export const sizes = summon<Both<"s" | "m">>();
`,
    });
    expect(said).toContain("[TS9001]");
  });

  it("a base of another type doesn't count", () => {
    const { code } = mainOf({
      "main.ts": `import { summon } from "typesugar";
interface Named<B> { name(): B }
/** @typeclass */ interface Size<A> extends Named<string> { size(a: A): number }
/** @impl */ const words: Size<string> = null!;
export const sizes = summon<Size<"s" | "m">>();
`,
    });
    expect(code).toContain("sizes = words");
  });

  it("an array of it is still taken", () => {
    const { code } = mainOf({
      "main.ts": `import { summon } from "typesugar";
/** @typeclass */ interface Total<A> { total(all: readonly A[]): number }
/** @impl */ const words: Total<string> = { total: (all) => all.length };
export const sizes = summon<Total<"s" | "m">>();
`,
    });
    expect(code).toContain("sizes = words");
  });
});

describe("the companion of a type that the file has no name for", () => {
  const files = (main: string): Files => ({
    "money.ts": MONEY,
    "alias.ts": `import type { Money } from "./money.js";\nexport type Purse = Money;\n`,
    "loose.ts": `import type { Eq } from "@typesugar/std";
import type { Money } from "./money.js";
/** @impl */ export const eqLoose: Eq<Money> = ${SAME};
export const helper = 1;
`,
    "main.ts": `${HEAD}import type { Purse } from "./alias.js";\n${main}`,
  });

  it("is found by the instance that is declared for the type", () => {
    const { code } = mainOf(
      files(`interface Look { cents: number }
/** @impl */ const eqLook: Eq<Look> = ${SAME};
/** @impl */ export const eqPurse: Eq<Purse> = summon<Eq<Purse>>();
`)
    );
    expect(code).toMatch(/eqPurse: Eq<Purse> = \w*Money\w*\.Eq/);
  });

  it("is named when an instance that came with an import beats it", () => {
    const { code, said } = mainOf(
      files(`import { helper } from "./loose.js";
export const eq = summon<Eq<Purse>>();
export const inSet = summon<Eq<Set<Purse>>>();
export { helper };
`)
    );
    expect(code).toMatch(/eq = \w*eqLoose/);
    expect(said.match(/\[TS9053\]/g)).toHaveLength(2);
  });
});

describe("a typeclass of two types", () => {
  const UNITS = `/** @typeclass */ export interface Conv<A, B> { conv(a: A): B }
export interface Metres { value: number }
export interface Feet { value: number }
`;
  const SAME = "{ conv: (a) => a }";
  /** What `summon` and `implicit()` give for `Conv<Metres, Metres>`, beside the instances `near`, and `far` in another module. */
  const both = (near: string, far: string) =>
    mainOf({
      "units.ts": UNITS,
      "far.ts": `import type { Conv, Metres, Feet } from "./units.js";
export const other = 1;
${far}`,
      "main.ts": `import { implicit, summon } from "typesugar";
import type { Conv, Metres, Feet } from "./units.js";
import { other } from "./far.js";
${near}
export const summoned = summon<Conv<Metres, Metres>>();
const ask = (c: Conv<Metres, Metres> = implicit()) => c;
export const asked = ask();
export { other };
`,
    });

  it("isn't decided by the first of them", () => {
    const { said } = both(
      `/** @impl */ const toFeet: Conv<Metres, Feet> = ${SAME};
/** @impl */ const toMetres: Conv<Feet, Metres> = ${SAME};`,
      ""
    );
    expect(
      said.match(/\[TS9052\] Two instances fit Conv<Metres, Metres> equally well/g)
    ).toHaveLength(2);
  });

  it("takes the nearest of those that none is better than", () => {
    const { code, said } = both(
      `/** @impl */ const toMetres: Conv<Feet, Metres> = ${SAME};`,
      `/** @impl */ export const toFeet: Conv<Metres, Feet> = ${SAME};`
    );
    expect(code).toContain("summoned = toMetres");
    expect(code).toContain("asked = ask(toMetres)");
    // 0.5 had no answer for the `summon`, and compared the first type first for the `implicit()`.
    expect(said.match(/\[TS90\d+\] .*/g)).toEqual([
      "[TS9054] This Conv<Metres, Metres> is now toMetres. typesugar 0.5 used toFeet",
    ]);
  });

  it("takes one that is better for one type and as good for the other, with a warning if it is further", () => {
    const { code, said } = both(
      `/** @impl */ const toFeet: Conv<Metres, Feet> = ${SAME};`,
      `/** @impl */ export const exact: Conv<Metres, Metres> = ${SAME};`
    );
    expect(code).toContain("summoned = exact");
    expect(code).toContain("asked = ask(exact)");
    expect(
      said.match(/\[TS9053\] This Conv<Metres, Metres> is exact, .*, not toFeet/g)
    ).toHaveLength(2);
    expect(said).toContain("Conv<Metres, Metres> = toFeet;");
  });

  const CONV = `/** @typeclass */ interface Conv<A, B> { conv(a: A): B }
/** @impl */ const filled: Conv<string, boolean> = { conv: (a) => a !== "" };
`;
  it("is found by both", () => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${CONV}export const right = summon<Conv<string, boolean>>();
export const wrong = summon<Conv<string, number>>();
`,
    });
    expect(code).toContain("right = filled");
    expect(code).not.toContain("wrong = filled");
    expect(said).toContain("[TS9001]");
  });

  it.each([
    ["a bare tag", "/** @impl */"],
    ["a long tag", "/** @impl Conv<number, number> */"],
  ])("is served by one for a wider first type, with %s", (_, tag) => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${CONV}${tag} const half: Conv<number, number> = { conv: (a) => a / 2 };
/** @impl */ const shown: Conv<number, string> = { conv: String };
enum Level { Low, High }
export const it = summon<Conv<Level, number>>();
`,
    });
    // Both are for `number`, and only one of them gives a number.
    expect(said).toBe("");
    expect(code).toContain("it = half");
  });

  it("isn't offered the constant that is being declared", () => {
    const { said } = mainOf({
      "words.ts": `import type { Eq } from "@typesugar/std";
/** @impl */ export const eqLoose: Eq<Set<string>> = ${SAME};
export const other = 1;
`,
      "main.ts": `${HEAD}import { other } from "./words.js";
/** @impl */ export const eqWords: Eq<Set<string>> = summon<Eq<Set<string>>>();
export { other };
`,
    });
    // Without the import it would be std's, and not `eqWords` itself.
    expect(said).toMatch(/is eqLoose, which "\.\/words\.js" also exports, not eqSet\(eqString\)/);
  });

  it("isn't the constant that is being declared", () => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${CONV}/** @impl */ export const sizes: Conv<string, number> = summon<Conv<string, number>>();
`,
    });
    expect(said).toContain("[TS9001]");
  });
});

describe("what summon is asked for", () => {
  const asked = (declarations: string, type: string) =>
    mainOf({
      "main.ts": `${HEAD}/** @typeclass */ interface Conv<A, B> { conv(a: A): B }
/** @typeclass */ interface Num<A, R = A> { run(a: A): R }
${declarations}
export const it = summon<${type}>();
`,
    });

  it("is what an alias stands for", () => {
    const { code, said } = asked("type EqOfSet<A> = Eq<Set<A>>;", "EqOfSet<string>");
    expect(said).toBe("");
    expect(code).toMatch(/it = \(eqSet_eqString \?\?= eqSet\(eqString\)\)/);
  });

  it("isn't derived for the argument of an alias", () => {
    const { code, said } = asked(
      "interface Point { x: number }\ntype EqOfSet<A> = Eq<Set<A>>;",
      "EqOfSet<Point>"
    );
    expect(said).toContain("[TS9001]");
    expect(code).toContain("summon<EqOfSet<Point>>()");
  });

  it("is each argument where an alias puts it", () => {
    const { code } = asked(
      `type Flip<B, A> = Conv<A, B>;
/** @impl */ const toBool: Conv<string, boolean> = { conv: (a) => a !== "" };
/** @impl */ const toText: Conv<boolean, string> = { conv: String };`,
      "Flip<string, boolean>"
    );
    expect(code).toContain("it = toText");
  });

  it.each([
    ["the default of an argument", "Num<number, string>", "Num<number>"],
    ["a literal", "Conv<Date, string>", 'Conv<Date, "a">'],
  ])("counts %s", (_, own, type) => {
    expect(asked(`/** @impl */ const other: ${own} = null!;`, type).said).toContain("[TS9001]");
  });

  it("isn't another type that a generic function gives the same name", () => {
    const { said } = asked(
      `function make<T>(v: T) { type Local = { v: T }; return null! as Local; }
const [one, two] = [make<string>(null!), make<{ by: string }>(null!)];
/** @impl */ const eqOne: Eq<typeof one> = ${SAME};`,
      "Eq<typeof two>"
    );
    expect(said).toContain("[TS9001]");
  });
});

describe("a type that is written, and not inferred from the call", () => {
  const called = (param: string, call: string) =>
    mainOf({
      "main.ts": `import { implicit } from "typesugar";
/** @typeclass */ interface Name<A> { all: A[] }
/** @impl */ const words: Name<string> = { all: [] };
function first<A>(a: A, of: ${param} = implicit()) { return of; }
export const it = ${call};
`,
    });

  it.each([
    ["in the parameter", 'Name<"a">', "first(1)"],
    ["in the call", "Name<A>", 'first<"a">("a")'],
  ])("is asked for as it is: %s", (_, param, call) => {
    expect(called(param, call).said).toContain('Name<"a">');
  });

  it("is widened when it is inferred", () => {
    const { code, said } = called("Name<A>", 'first("a")');
    expect(said).not.toContain("[TS9001]");
    expect(code).toContain('first("a", words)');
  });
});

describe("derived() for an alias of an applied typeclass", () => {
  const WRAPPED = `import { derived, summon } from "typesugar";
import type { Eq } from "@typesugar/std";
interface Point { x: number }
type EqOfBox<A> = Eq<{ v: A; w: number }>;
`;
  it("is for what the alias says", () => {
    const { code, said } = mainOf({
      "main.ts": `${WRAPPED}export const eqNumbers = derived<EqOfBox<number>>();
export const again = summon<Eq<{ v: number; w: number }>>();
`,
    });
    expect(said).toBe("");
    expect(code).toMatch(/a\.v === b\.v && a\.w === b\.w/);
    expect(code).toContain("again = eqNumbers");
  });

  it("isn't an instance for the alias's argument", () => {
    const { said } = mainOf({
      "main.ts": `${WRAPPED}export const eqPoints = derived<EqOfBox<Point>>();\n`,
    });
    expect(said).toContain("field `v`: Eq<Point> — no instance in scope");
  });
});

it("a name for a plain index signature is served by eqRecord", () => {
  const { code, said } = mainOf({
    "main.ts": `${HEAD}type Stock = { [sku: string]: number };
export const eq = summon<Eq<Stock>>();
`,
  });
  expect(said).toBe("");
  expect(code).toMatch(/eq = .*\beqRecord\(eqNumber\)/);
});

it.each([
  ["type J = string | number | J[];", "J"],
  ['type E = "a" | "b" | null;', "E"],
  ["type Fn = () => void;", "Fn"],
])("doesn't say to derive what can't be: %s", (declaration, name) => {
  const { said } = mainOf({
    "main.ts": `${HEAD}${declaration}\nexport const eq = summon<Eq<Set<${name}>>>();\n`,
  });
  expect(said).toContain(`Declare one: /** @impl */ const eq${name}: Eq<${name}> = …`);
  expect(said).not.toContain("@derive");
});

it("a record whose fields can be absent isn't one of a plain index signature", () => {
  const { code } = mainOf({
    "main.ts": `${HEAD}type Some<K extends string, V> = { [P in K]?: V };
/** @impl */ function eqSome<K extends string, V>(k: Eq<K>, v: Eq<V>): Eq<Some<K, V>> { return ${SAME}; }
export const eq = summon<Eq<{ [sku: string]: number }>>();
`,
  });
  expect(code).toMatch(/eq = .*\beqRecord\(eqNumber\)/);
});

it("an instance that is derived further down isn't used before", () => {
  const { said } = mainOf({
    "main.ts": `import { derive } from "typesugar";
${HEAD}export const eq = summon<Eq<Set<Late>>>();
/** @derive(Eq) */ export interface Late { cents: number }
`,
  });
  expect(said).toContain("[TS9001]");
  expect(said).toContain("Late.Eq");
});

describe("a tagged function", () => {
  it.each([
    ["Eq<Pair<A, A | null>>", "A | null"],
    ["Eq<Pair<A, { v: A }>>", "{ v: A }"],
    ["Eq<Pair<A, readonly ((a: A) => void)[]>>", "(a: A) => void"],
  ])("that nothing could ask for is refused: %s", (made, part) => {
    const { said } = mainOf({
      "main.ts": `${HEAD}interface Pair<A, B> { a: A; b: B }
/** @impl */ export function eqPair<A>(E: Eq<A>): ${made} { return ${SAME}; }
`,
    });
    expect(said).toContain(
      `[TS9012] This @impl tag can't work: ${part} has no name to find the instance by`
    );
  });

  it("can give such a part a name", () => {
    const { code, said } = mainOf({
      "main.ts": `${HEAD}interface Pair<A, B> { a: A; b: B }
type Maybe<A> = A | null;
/** @impl */ function eqPair<A>(E: Eq<A>): Eq<Pair<A, Maybe<A>>> { return ${SAME}; }
export const eq = summon<Eq<Pair<string, Maybe<string>>>>();
`,
    });
    expect(said).toBe("");
    expect(code).toMatch(/eq = .*\beqPair\(eqString\)/);
  });

  // The function's own tag says that `Same` is a typeclass, as a constant's does.
  it("can be of a typeclass without a @typeclass tag, and take no other such", () => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
interface Same<A> { same(a: A, b: A): boolean }
interface Near<A> { near(a: A, b: A): boolean }
/** @impl */ const sameNumber: Same<number> = null!;
/** @impl */ function sameSet<A>(S: Same<A>): Same<Set<A>> { return null!; }
/** @impl */ function sameList<A>(N: Near<A>): Same<A[]> { return null!; }
export const same = summon<Same<Set<number>>>();
`,
    });
    expect(code).toMatch(/same = .*\bsameSet\(sameNumber\)/);
    expect(said).toContain(
      "[TS9012] This @impl tag can't work: the parameter N takes Near<A>, and Near has no @typeclass tag"
    );
  });
});

it("a type parameter that comes up twice is one type", () => {
  const { code } = mainOf({
    "main.ts": `${HEAD}interface Pair<A, B> { a: A; b: B }
/** @impl */ function eqSame<A>(E: Eq<A>): Eq<Pair<A, A>> { return ${SAME}; }
/** @impl */ function eqBoth<A, B>(E: Eq<A>, F: Eq<B>): Eq<Pair<A, B>> { return ${SAME}; }
export const one = summon<Eq<Pair<string, string>>>();
export const two = summon<Eq<Pair<string, number>>>();
`,
  });
  expect(code).toMatch(/one = .*\beqSame\(eqString\)/);
  expect(code).toMatch(/two = .*\beqBoth\(eqString, eqNumber\)/);
});

it("a type that comes up more than once is looked up once", () => {
  // Without that, each level takes twice as long as the one before.
  const levels = Array.from({ length: 25 }, (_, n) => `type T${n + 1} = Box<T${n}, T${n}>;`);
  const { said } = mainOf({
    "main.ts": `${HEAD}interface Box<A, B> { a: A; b: B }
/** @impl */ function eqBox<A, B>(a: Eq<A>, b: Eq<B>): Eq<Box<A, B>> { return ${SAME}; }
interface Missing { v: string }
type T0 = string;
${levels.join("\n")}
export const eq = summon<Eq<Box<T25, Missing>>>();
`,
  });
  expect(said).toContain("Eq<Missing> — no instance in scope");
});

it("one type is looked up for each typeclass that needs it", () => {
  const { code } = mainOf({
    "main.ts": `import { summon } from "typesugar";
import type { Eq, Show } from "@typesugar/std";
interface Box<A> { a: A }
/** @impl */ function eqBox<A>(E: Eq<A>, S: Show<A>): Eq<Box<A>> { return ${SAME}; }
export const eq = summon<Eq<Box<string>>>();
`,
  });
  expect(code).toMatch(/ \?\?= eqBox\(eqString, showString\)/);
});

it("a later requirement that is derived further down isn't used before", () => {
  const { said } = mainOf({
    "main.ts": `import { derive } from "typesugar";
${HEAD}export const eq = summon<Eq<Map<string, Late>>>();
/** @derive(Eq) */ export interface Late { cents: number }
`,
  });
  expect(said).toContain("Late.Eq is made at");
});

it("a field that can be absent is copied by the instance for its type with null", () => {
  const { code, said } = mainOf({
    "main.ts": `import { derive } from "typesugar";
import type { Clone } from "@typesugar/std";
class Coin { constructor(readonly n: number) {} }
/** @impl */ const cloneCoin: Clone<Coin> = { clone: (c) => c };
/** @impl */ const cloneMaybe: Clone<Coin | null> = { clone: (c) => c };
/** @derive(Clone) */ export interface Purse { one: Coin | null; two?: Coin | null; three?: Coin }
`,
  });
  // 0.5 used cloneCoin for that.
  expect(said).toContain(
    "[TS9054] `two` is now copied by cloneMaybe. typesugar 0.5 used cloneCoin"
  );
  // Not `const cloneCoinNull: Clone<Coin | null> = cloneCoin`, which would throw for null.
  expect(said).toContain(
    "= help: To use cloneCoin, remove the @impl tag from cloneMaybe. Other uses of cloneMaybe change too"
  );
  expect(said).not.toContain("declare:");
  expect(code).toContain("one: cloneMaybe.clone(a.one)");
  expect(code).toContain("two: cloneMaybe.clone(");
  expect(code).toContain("three: cloneCoin.clone(");
});

describe("a derive in the typeclass's own package", () => {
  const code = (instances: string): string => {
    // A file of @typesugar/std, as one of its examples is.
    const file = "../../../std/examples/of-std.ts";
    const files = {
      [file]: `import { eqNumber, type Eq } from "@typesugar/std";
${instances}
/** @derive(Eq) */ export interface Version { major: number }
export const one = eqNumber.equals(1, 1);
`,
    };
    return transformAll(files).code[file];
  };

  it("compares what it can in place, as anywhere", () => {
    expect(code("")).toContain("a.major === b.major");
  });

  it("uses an instance of the file's own", () => {
    expect(code(`/** @impl */ const same: Eq<number> = ${SAME};`)).toContain(
      "same.equals(a.major, b.major)"
    );
  });
});

describe("what a module exports, read without a question to the checker for each name", () => {
  const LOOSE = `/** @impl */ export const loose: Eq<string> = ${SAME};\n`;
  const TYPES = 'import type { Eq } from "@typesugar/std";\n';
  const own = `/** @impl */ const own: Eq<string> = ${SAME};\n`;

  it.each<[string, Files]>([
    ["a name of the file's own", { "by.ts": `${TYPES}${own}export { own as loose };` }],
    ["an import", { "by.ts": 'import { loose } from "./a.js";\nexport { loose };' }],
    [
      "an import with the name of something in it",
      {
        "by.ts": `import { loose as own } from "./a.js";\nnamespace inner { export const loose = 1; }\nexport { own as loose, inner };`,
      },
    ],
    ["two renames", { "by.ts": 'export { b as loose } from "./b.js";', "b.ts": B }],
    [
      "a name that something else has where it comes from",
      {
        "by.ts": 'export { own as loose, loose as other } from "./c.js";',
        "c.ts": `${TYPES}${own}const loose = 1;\nexport { own, loose };`,
      },
    ],
    ["everything", { "by.ts": 'export * from "./a.js";' }],
    ["a default", { "by.ts": 'export { default as loose } from "./d.js";', "d.ts": D }],
  ])("%s", (_, files) => {
    const { said, code } = mainOf({
      "a.ts": TYPES + LOOSE,
      ...files,
      "main.ts": `${HEAD}import * as by from "./by.js";
export const asked = summon<Eq<string>>();
export { by };
`,
    });
    expect(code).toMatch(/asked = (by\.)?loose/);
    expect(said).toContain("[TS9053]");
  });

  it("names that go round are none", () => {
    const { said } = mainOf({
      "a.ts": 'export { loose } from "./b.js";\n',
      "b.ts": 'export { loose } from "./a.js";\n',
      "main.ts": `${HEAD}import "./a.js";
export const asked = summon<Eq<string>>();
`,
    });
    expect(said).toBe("");
  });
});

describe("the help for a field that a derive refuses", () => {
  it.each(["Ord", "Hash", "Show"])("%s doesn't ask for an instance that it wouldn't use", (tc) => {
    const derive = (type: string): string =>
      mainOf({
        "main.ts": `import type { ${tc} } from "typesugar";
class Money { constructor(readonly cents: number) {} }
/** @derive(${tc}) */ export interface Order { at: ${type} }
`,
      }).said;
    expect(derive("Money")).toContain("[TS9106]");
    expect(derive("Money")).not.toContain("Declare one");
    expect(derive("Money[]")).toContain(`: ${tc}<Money[]> = …`);
  });
});

describe("a typeclass of several types", () => {
  const MERGE = `import { implicit, summon } from "typesugar";
/** @typeclass */ export interface Merge<A, B> { m(a: A, b: B): string }
export type Size = "s" | "m";
`;

  it("asks for a wider first type only if the typeclass takes that, whatever the second is", () => {
    const { code, said } = mainOf({
      "main.ts": `${MERGE}/** @impl */ export const strings: Merge<string, string> = { m: () => "" };
const ask = (M: Merge<Size, Size> = implicit()) => M;
export const summoned = summon<Merge<Size, Size>>();
export const asked = ask();
`,
    });
    expect(said).not.toMatch(/warning|error/);
    expect(code).toContain("summoned = strings");
    expect(code).toContain("asked = ask(strings)");
  });

  it("compares both types, so that neither decides alone", () => {
    const { said } = mainOf({
      "main.ts": `${MERGE}/** @impl */ export const first: Merge<Size, string> = { m: () => "" };
/** @impl */ export const second: Merge<string, Size> = { m: () => "" };
export const summoned = summon<Merge<Size, Size>>();
`,
    });
    expect(said).toContain("[TS9052] Two instances fit Merge<Size, Size> equally well");
  });

  it.each([
    ["is served", "n(b: B): string", "summoned = one"],
    ["isn't, if it gives the type", "n(): A", "summon<"],
  ])("through the base that takes both types, it %s", (_, member, expected) => {
    const { code } = mainOf({
      "main.ts": `${MERGE}/** @typeclass */ export interface Sub<A, B> extends Merge<A, B> { ${member} }
/** @impl */ export const one: Sub<string, string> = null!;
export const summoned = summon<Sub<Size, Size>>();
`,
    });
    expect(code).toContain(expected);
  });

  it("names every type in TS9052, with a declaration for the one that is wanted", () => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
/** @typeclass */ export interface Conv<A, B> { to(a: A): B; from(b: B): A }
export interface A1 { a: number }
export interface Cm { v: number }
export interface Mm { v: number }
export interface Any { v: number }
/** @impl */ export const one: Conv<A1, Cm> = null!;
/** @impl */ export const two: Conv<A1, Mm> = null!;
export const conv = summon<Conv<A1, Any>>();
`,
    });
    expect(said).toMatchInlineSnapshot(`
      "error: [TS9052] Two instances fit Conv<A1, Any> equally well
        = note: one (main.ts:7) and two (main.ts:8) are for Conv<A1, Cm> and Conv<A1, Mm>, and both are in this file
        = help: Remove the @impl tag from all but the one to use, or declare one for Conv<A1, Any>, such as /** @impl */ const convA1Any: Conv<A1, Any> = one;"
    `);
  });
});

describe("a long tag on a constant without an annotation", () => {
  const FILE = (tag: string, value: string) => `import { implicit, summon } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @impl ${tag} */
export const mine = ${value};
const ask = <A>(a: A, E: Eq<A> = implicit()) => E;
`;
  const typed = (type: string) =>
    `{ equals: (a: ${type}, b: ${type}) => a === b, notEquals: (a: ${type}, b: ${type}) => a !== b }`;

  it.each([
    ["string[]", typed("string[]")],
    ["Set<string>", typed("Set<string>")],
    ["Map<string, number>", typed("Map<string, number>")],
    ["Partial<{ x: number }>", typed("Partial<{ x: number }>")],
    // The members say nothing of the type, or something wider.
    ["Set<string>", "{ equals: () => true, notEquals: () => false }"],
    ["number[]", typed("unknown")],
    ["number[]", typed("any")],
    ["number[]", typed("readonly number[]")],
  ])("is an instance for the type that it names: %s", (type, value) => {
    const { code, said } = mainOf({
      "main.ts": `${FILE(`Eq<${type}>`, value)}export const summoned = summon<Eq<${type}>>();
export const asked = (a: ${type}) => ask(a);
/** @derive(Eq) */ export interface Post { field: ${type} }
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("summoned = mine");
    expect(code).toContain("ask(a, mine)");
    expect(code).toContain("mine.equals(a.field, b.field)");
  });

  it("isn't one if its members take another type than the tag names", () => {
    const { code, said } = mainOf({
      "main.ts": `${FILE("Eq<Map<string, number>>", typed("number"))}export const asked = (a: Map<string, number>) => ask(a);
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toMatch(/ask\(a, .*eqMap/);
  });

  it.each([
    ["with the types", typed("string[]")],
    ["without them", "{ equals: () => true, notEquals: () => false }"],
  ])("isn't one for another type: %s in its members", (_, value) => {
    const { code } = mainOf({
      "main.ts": `${FILE("Eq<string[]>", value)}export const other = summon<Eq<number[]>>();
`,
    });
    expect(code).toMatch(/other = .*eqNumber/);
  });

  it("competes with those that have one, for each type of the typeclass", () => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
interface Animal { name: string }
interface Dog extends Animal { bark: string }
/** @typeclass */ interface Merge<A, B> { m(a: A, b: B): string }
/** @impl Merge<Dog, Animal> */ export const dogAnimal: Merge<Dog, Animal> = { m: () => "" };
/** @impl Merge<Dog, Dog> */ export const dogDog = { m: (a: Dog, b: Dog) => a.bark + b.bark };
export const merge = summon<Merge<Dog, Dog>>();
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("merge = dogDog");
  });

  // The judge found this one: the tag alone has the types, and the instance was compared by its text.
  it.each(["Conv<number>", "Conv<number, number>"])("serves a narrower type too: %s", (tag) => {
    const { code, said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
enum Color { Red, Blue }
/** @typeclass */ interface Conv<A, B = number> { to(a: A): B; from(b: B): A }
/** @impl ${tag} */
export const forNumber = { to: (a: number): number => a, from: (b: number): number => b };
export const conv = summon<Conv<Color.Red, number>>();
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("conv = forNumber");
  });

  it("is found under the name that another module exports it by", () => {
    const { code, said } = mainOf({
      "deep.ts": `import type { Eq } from "@typesugar/std";
/** @impl Eq<Set<string>> */
export const inner = ${typed("Set<string>")};
`,
      "lib.ts": `export { inner as outer } from "./deep";\n`,
      "main.ts": `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import { outer as mine } from "./lib";
export const set = summon<Eq<Set<string>>>();
export const kept = mine;
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("set = mine");
  });

  it("serves an operator too", () => {
    const { code, said } = mainOf({
      "main.ts": `import type { Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
interface Box<T> { v: T }
/** @impl Eq<Box<string>> */
export const mine = ${typed("Box<string>")};
export const same = (a: Box<string>, b: Box<string>) => a === b;
`,
    });
    expect(said).not.toMatch(/error/);
    expect(code).toContain("mine.equals(a, b)");
  });

  it("may leave out a type that has a default: it is that one", () => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
/** @typeclass */ export interface Codec<A, Out = string> { enc(a: A): Out }
interface Box<T> { v: T }
/** @impl Codec<Box<string>> */ export const short: Codec<Box<string>> = null!;
/** @impl Codec<Box<string>, string> */ export const full: Codec<Box<string>, string> = null!;
export const codec = summon<Codec<Box<string>, string>>();
`,
    });
    expect(said).toContain("[TS9052]");
  });
});

describe("an annotation that isn't a plain name", () => {
  it.each([
    ["an import type", 'import("@typesugar/std").Eq<Item>', ""],
    [
      "an alias whose typeclass the file doesn't import",
      "ItemEq",
      'import type { ItemEq } from "./item-eq.js";',
    ],
  ])("is read: %s", (_, annotation, more) => {
    const { code, said } = mainOf({
      "item.ts": `export type { Eq as EqOf } from "@typesugar/std";
export interface Item { id: number }`,
      "item-eq.ts": `import type { Eq } from "@typesugar/std";
import type { Item } from "./item.js";
export type ItemEq = Eq<Item>;`,
      "main.ts": `import { summon } from "typesugar";
import type { EqOf, Item } from "./item.js";
${more}
/** @impl */ export const eqItem: ${annotation} = ${SAME};
export const eq = summon<EqOf<Item>>();
`,
    });
    expect(said).toBe("");
    expect(code).toContain("eq = eqItem;");
  });
});

it("a generic instance nearby doesn't hide the companion that the type has", () => {
  const { code, said } = mainOf({
    "pair.ts": `import type { Eq } from "@typesugar/std";
export interface Pair<A, B> { a: A; b: B }
/** @impl */ export function eqAnyPair<A, B>(A: Eq<A>, B: Eq<B>): Eq<Pair<A, B>> { return ${SAME}; }`,
    "names.ts": `import type { Eq } from "@typesugar/std";
import type { Pair } from "./pair.js";
/** @derive(Eq) */ export type Names = Pair<string, string>;`,
    "row.ts": `import type { Names } from "./names.js";
export const row: { names: Names } = { names: { a: "x", b: "y" } };`,
    "main.ts": `import { implicit } from "typesugar";
import type { Eq } from "@typesugar/std";
import { eqAnyPair } from "./pair.js";
import { row } from "./row.js";
function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean { return E.equals(a, b); }
export const is = same(row.names, row.names);
export { eqAnyPair };
`,
  });
  expect(said).toBe("");
  expect(code).toMatch(/is = same\(row\.names, row\.names, \w*Names\w*\.Eq\)/);
});

describe("an optional field, whose type is the one written for it", () => {
  const maybe = (tc: string, type: string): string =>
    `/** @impl */ const maybe: ${tc}<${type} | undefined> = {} as any;`;
  const said = (tc: string, type: string, uses: string): string =>
    mainOf({
      "main.ts": `import { derive } from "typesugar";
import type { ${tc} } from "@typesugar/std";
export interface X { run: { n: number } }
${maybe(tc, type)}
/** @derive(${tc}) */ export ${uses}
`,
    }).said;

  // `undefined` isn't part of the field's type, so this is no instance for it: TS9106 names the one to have.
  it.each([
    ["Eq", "X", "interface W { a?: X }"],
    ["Eq", "X", `type W = { kind: "a"; a?: X } | { kind: "b" };`],
  ])("a derived %s has no use for an instance for %s | undefined: %s", (tc, type, uses) => {
    expect(said(tc, type, uses)).toContain(`: ${tc}<${type}> — no instance in scope`);
  });

  it.each([
    ["Semigroup", "X"],
    ["Monoid", "X"],
    ["Show", "[number, X]"],
    ["Hash", "[number, X]"],
  ])("nor has a derived %s for %s | undefined", (tc, type) => {
    const text = said(tc, type, `interface W { a?: ${type} }`);
    expect(text).toContain(`Cannot derive ${tc} for 'W'`);
    expect(text).not.toContain("strategy returned null");
  });

  it.each(["Semigroup", "Monoid"])("and two of them are no tie for a derived %s", (tc) => {
    const { said } = mainOf({
      "main.ts": `import { derive } from "typesugar";
import type { ${tc} } from "@typesugar/std";
type List = number[];
/** @impl */ export const one: ${tc}<number[] | undefined> = {} as any;
/** @impl */ export const two: ${tc}<number[] | undefined> = {} as any;
/** @derive(${tc}) */ export interface W { a?: List }
`,
    });
    expect(said).toBe("");
  });

  it("but one whose type is written with undefined does", () => {
    expect(said("Eq", "X", "interface W { a: X | undefined }")).toBe("");
  });

  it("names the type as written for a function too (TS9101)", () => {
    const text = said("Eq", "(() => void)", "interface W { a?: () => void }");
    expect(text).toContain("field `a` has type `() => void` which lacks Eq");
  });
});

describe("a derived Clone of a field that holds a function", () => {
  const FN = `type Fn = (x: number) => number;
/** @impl */ const own: Clone<TYPE> = { clone: () => (() => 7) as never };`;
  const cloneOf = (type: string, field: string) =>
    mainOf({
      "main.ts": `import { derive } from "typesugar";
import type { Clone } from "@typesugar/std";
${FN.replace("TYPE", type)}
/** @derive(Clone) */ export interface W { n: number; ${field} }
`,
    });

  // The first is the smallest: it was TS9106, which asked for a Clone<Fn>.
  it.each([
    ["Fn | undefined", "f: Fn | undefined"],
    ["Fn | null", "f: Fn | null"],
    ["Fn | null", "f?: Fn | null"],
    ["Fn[] | undefined", "f: Fn[] | undefined"],
    ["Fn", "f?: Fn"],
  ])("uses the instance for %s, for { %s }", (type, field) => {
    const { said, code } = cloneOf(type, field);
    // 0.5 used only those for the whole type of a field without `?`, and not one for an array.
    expect(said).not.toContain("error");
    expect(code).toContain("own.clone(a.f)");
  });

  it.each([
    ["Fn | undefined", "f?: Fn"],
    ["Fn | null", "f: Fn"],
  ])("but not one for %s, for { %s }", (type, field) => {
    expect(cloneOf(type, field).said).toContain("Clone<Fn> — no instance in scope");
  });
});

describe("a type that someone wrote as that of an empty value", () => {
  const HANDLERS = `import { implicit, summon } from "typesugar";
export interface Dog { bark: string }
/** @typeclass */ export interface Handler<In, Out> { run(a: In): Out }
/** @typeclass */ export interface Cell<In, Out> { key(a: In): string; value: Out }
/** @typeclass */ export interface Later<In, Out> { run(a: In): Promise<Out> }
/** @typeclass */ export interface Sink<In, Out> { put(a: In, b: Out): string }
/** @impl */ export const text: Handler<Dog, string> = { run: (a) => a.bark };
/** @impl */ export const list: Handler<string, string[]> = { run: () => ["x"] };
/** @impl */ export const cell: Cell<Dog, string> = { key: (a) => a.bark, value: "x" };
/** @impl */ export const later: Later<Dog, string> = { run: async (a) => a.bark };
/** @impl */ export const sink: Sink<Dog, string> = { put: (a, b) => a.bark + b };
export function call<A, B>(a: A, b: B, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function one<A>(a: A, H: Handler<A, null> = implicit()): null { return H.run(a); }
export class Late { run(H: Handler<Dog, undefined> = implicit()) { return H.run({ bark: "" }); } }
declare const dog: Dog;
`;
  const use = (expression: string) =>
    mainOf({ "main.ts": `${HANDLERS}export const r = ${expression};\n` });

  // The first is the smallest: it used `text`, so a `null` was a string.
  it.each([
    ["summon<Handler<Dog, null>>()", "Handler<Dog, null>"],
    ["summon<Handler<Dog, undefined>>()", "Handler<Dog, undefined>"],
    ["summon<Handler<Dog, never>>()", "Handler<Dog, never>"],
    ["summon<Handler<string, []>>()", "Handler<string, []>"],
    ["summon<Handler<string, never[]>>()", "Handler<string, never[]>"],
    ["summon<Handler<string, null[]>>()", "Handler<string, null[]>"],
    ["one(dog)", "Handler<Dog, null>"],
    ["new Late().run()", "Handler<Dog, undefined>"],
  ])("has no instance for another type: %s", (expression, type) => {
    expect(use(expression).said).toContain(`[TS9001] No instance found for \`${type}\``);
  });

  it("which the argument says, if it is that type", () => {
    const { said } = use("call<Dog, null>(dog, null)");
    expect(said).toContain("[TS9014] This call passes `null` where `text` has `string`");
  });

  it.each([
    ["summon<Handler<Dog, string | null>>()", "const r = text;"],
    ["call(dog, null)", "return a.bark;"],
    ['call("a", [])', 'return ["x"];'],
  ])("but one that gives it serves, and so does one for a value: %s", (expression, output) => {
    const { said, code } = use(expression);
    expect(said).not.toContain("error");
    expect(code).toContain(output);
  });

  it("as for void, where TypeScript takes it", () => {
    const { said, code } = use("summon<Handler<Dog, void>>()");
    expect(said).toBe("");
    expect(code).toContain("const r = text;");
  });

  it.each(["Cell", "Later", "Sink"])("and not where it doesn't: %s", (tc) => {
    expect(use(`summon<${tc}<Dog, void>>()`).said).toContain(
      `[TS9001] No instance found for \`${tc}<Dog, void>\``
    );
  });

  // Where the `null` comes from decides, not only that it is one.
  const FORMS = `${HANDLERS}
export function get<A, B>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function dflt<A, B = null>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function undef<A, B = undefined>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function none<A, B = []>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function opt<A, B = null>(a: A, b?: B, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function prop<A, B = null>(a: A, o: { v?: B }, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function limit<A, B extends null>(a: A, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function lists<A, B = null>(a: A, bs: B[], H: Handler<A, B> = implicit()): B { return H.run(a); }
export function some<A, B>(a: A, bs: Exclude<B, null>[], H: Handler<A, B> = implicit()): B { return H.run(a); }
export function made<A, B>(a: A, f: () => B, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function done<A, B>(a: A, f: (b: B) => void, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function doneOr<A, B = null>(a: A, f: (b: B) => void, H: Handler<A, B> = implicit()): B { return H.run(a); }
export function both<A, B>(a: A, bs: B[], f: (b: B) => void, H: Handler<A, B> = implicit()): B { return H.run(a); }
`;
  const PART = `/** @typeclass */ export interface Part<In, Out> { put(a: In, b: Out): string; part(a: In): Partial<Out> }
/** @impl */ export const part: Part<Dog, string | null> = { put: () => "", part: () => "x" };
export function parted<A, B>(a: A, f: (b: B) => void, b?: B, H: Part<A, B> = implicit()): void { f(H.part(a) as B); }
`;
  const inForms = (line: string) => mainOf({ "main.ts": `${FORMS}${PART}${line}\n` });

  // What the arguments don't say, the only instance does (PEP-076).
  it.each([
    ["a default", "export const r: string = dflt(dog);"],
    ["a default undefined", "export const r: string = undef(dog);"],
    ["a default []", 'export const r: string[] = none("a");'],
    ["a default, without the argument", "export const r: string = opt(dog);"],
    ["a default, without the property", "export const r: string = prop(dog, {});"],
    ["a default that a callback takes", "export const r: string = doneOr(dog, (b) => {});"],
  ])("has the one there is, whatever type comes from %s", (_, line) => {
    const { said, code } = inForms(line);
    expect(said).not.toContain("error");
    expect(typecheck({ "main.ts": code })).toEqual([]);
  });

  it.each([
    ["a variable's type", "export const r: null = get(dog);", "null"],
    ["a property's type", "export const r: { v: null } = { v: get(dog) };", "null"],
    ["a parameter's type", "export const r = ((x: null) => x)(get(dog));", "null"],
    ["a result's type", "export function f(): null { return get(dog); }", "null"],
    ["a result never", "export function f(): never { return get(dog); }", "never"],
    ["a promise's result", "export async function f(): Promise<void> { return get(dog); }", "void"],
    ["an assertion", "export const r = get(dog) as null;", "null"],
  ])("has the one there is, and TypeScript says that it isn't %s", (_, line, type) => {
    const { said, code } = inForms(line);
    expect(said).not.toContain("error");
    const [error, ...more] = typecheck({ "main.ts": code });
    expect(error).toMatch(new RegExp(`ype 'string' .*'${type}'`));
    expect(more).toEqual([]);
  });

  it.each([
    ["", "export const r = done(dog, (b: null) => {});", "text` has `string"],
    [", beside []", "export const r = both(dog, [], (b: null) => {});", "text` has `string"],
    [
      ", for an instance that can give more",
      "parted(dog, (b: null) => {});",
      "part` has `string | null",
    ],
  ])("isn't for another type that a callback takes%s", (_, line, has) => {
    expect(inForms(line).said).toContain(`[TS9014] This call passes \`null\` where \`${has}\``);
  });

  it.each([
    ["a constraint", "export const r = limit(dog);", "Handler<Dog, null>"],
    [
      "a result, beside a parameter of the function",
      "export function f<A, T>(a: A, H: Handler<A, T> = implicit()): null { return get(a); }",
      "Handler<A, null>",
    ],
    [
      "a default, beside a parameter of the function",
      "export function f<A, T>(a: A, H: Handler<A, T> = implicit()): null { return prop(a, {}); }",
      "Handler<A, null>",
    ],
  ])("has no instance for another type when it comes from %s", (_, line, type) => {
    expect(inForms(line).said).toContain(`[TS9001] No instance found for \`${type}\``);
  });

  it.each([
    ["nothing", "export const r = get(dog);"],
    ["a wider result", "export const r: string | null = get(dog);"],
    ["a result unknown", "export const r: unknown = get(dog);"],
    ["a result void", "export const r = (): void => get(dog);"],
    ["a result readonly", 'export const r: readonly string[] = get("a");'],
    ["an empty list", "export const r = lists(dog, []);"],
    ["an empty list of a type that isn't followed", "export const r = some(dog, []);"],
    ["an empty list and a result", "export const r: null = lists(dog, []);"],
    ["an argument undefined", "export const r = opt(dog, undefined);"],
    ["a property null", "export const r = prop(dog, { v: null });"],
    ["an empty value, for an instance that can give more", "parted(dog, () => {}, null);"],
    ["arguments that are spread", "const two: [Dog, null] = [dog, null]; call(...two);"],
    ["what a callback gives", "export const r = made(dog, () => null);"],
    ["a callback without a type, beside []", "export const r = both(dog, [], (b) => {});"],
    [
      "a parameter of the function",
      "export function f<A, T>(a: A, H: Handler<A, T> = implicit()): T | null { return get(a); }",
    ],
  ])("but has one when it comes from %s", (_, line) => {
    expect(inForms(line).said).not.toContain("error");
  });
});
