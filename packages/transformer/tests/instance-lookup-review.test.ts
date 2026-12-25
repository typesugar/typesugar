/**
 * Programs that the review of PEP-073 Wave 1, stage 1 found: each had another
 * instance than its type's, or advice that doesn't compile.
 */
import { describe, expect, it } from "vitest";
import { transformAll, type Files } from "./external-types-harness.js";

const SAME = "{ equals: () => true, notEquals: () => false }";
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

  it("isn't the constant that is being declared", () => {
    const { said } = mainOf({
      "main.ts": `import { summon } from "typesugar";
${CONV}/** @impl */ export const sizes: Conv<string, number> = summon<Conv<string, number>>();
`,
    });
    expect(said).toContain("[TS9001]");
  });
});

it("a name for a plain index signature is served by eqRecord", () => {
  const { code, said } = mainOf({
    "main.ts": `${HEAD}type Stock = { [sku: string]: number };
export const eq = summon<Eq<Stock>>();
`,
  });
  expect(said).toBe("");
  expect(code).toMatch(/eq = \w*eqRecord\w*\(\w*eqNumber\w*\)/);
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
  expect(code).toMatch(/eq = \w*eqRecord\w*\(\w*eqNumber\w*\)/);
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
    expect(code).toMatch(/eq = eqPair\(\w*eqString\w*\)/);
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
    expect(code).toContain("same = sameSet(sameNumber)");
    expect(said).toContain(
      "[TS9012] This @impl tag can't work: the parameter N takes Near<A>, and Near has no @typeclass tag"
    );
  });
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
