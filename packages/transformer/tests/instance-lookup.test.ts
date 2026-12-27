/**
 * Where the lookup of instances looks (PEP-073): what a module exports, a type's companion, the
 * typeclass's own package, and what an instance needs in its turn. `instance-matching.test.ts`
 * has which of them fits best.
 */
import { describe, expect, it } from "vitest";
import { ALWAYS_EQUAL, mainOf, transformAll, type Files } from "./external-types-harness.js";

const HEAD = `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
`;

describe("the companion of a type that the file has no name for", () => {
  const files = (main: string): Files => ({
    "money.ts": `import { derive } from "typesugar";
import type { Eq } from "@typesugar/std";
/** @derive(Eq) */ export interface Money { cents: number }
`,
    "alias.ts": `import type { Money } from "./money.js";\nexport type Purse = Money;\n`,
    "loose.ts": `import type { Eq } from "@typesugar/std";
import type { Money } from "./money.js";
/** @impl */ export const eqLoose: Eq<Money> = ${ALWAYS_EQUAL};
export const helper = 1;
`,
    "main.ts": `${HEAD}import type { Purse } from "./alias.js";\n${main}`,
  });

  it("is found by the instance that is declared for the type", () => {
    const { code } = mainOf(
      files(`interface Look { cents: number }
/** @impl */ const eqLook: Eq<Look> = ${ALWAYS_EQUAL};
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

it("summon isn't offered the constant that is being declared", () => {
  const { said } = mainOf({
    "words.ts": `import type { Eq } from "@typesugar/std";
/** @impl */ export const eqLoose: Eq<Set<string>> = ${ALWAYS_EQUAL};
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

it("a generic instance nearby doesn't hide the companion that the type has", () => {
  const { code, said } = mainOf({
    "pair.ts": `import type { Eq } from "@typesugar/std";
export interface Pair<A, B> { a: A; b: B }
/** @impl */ export function eqAnyPair<A, B>(A: Eq<A>, B: Eq<B>): Eq<Pair<A, B>> { return ${ALWAYS_EQUAL}; }`,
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

describe("what a module exports, read without a question to the checker for each name", () => {
  const LOOSE = `/** @impl */ export const loose: Eq<string> = ${ALWAYS_EQUAL};\n`;
  const TYPES = 'import type { Eq } from "@typesugar/std";\n';
  const own = `/** @impl */ const own: Eq<string> = ${ALWAYS_EQUAL};\n`;

  it.each<[string, Files]>([
    ["a name of the file's own", { "by.ts": `${TYPES}${own}export { own as loose };` }],
    ["an import", { "by.ts": 'import { loose } from "./a.js";\nexport { loose };' }],
    [
      "an import with the name of something in it",
      {
        "by.ts": `import { loose as own } from "./a.js";\nnamespace inner { export const loose = 1; }\nexport { own as loose, inner };`,
      },
    ],
    [
      "two renames",
      {
        "by.ts": 'export { b as loose } from "./b.js";',
        "b.ts": 'export { loose as b } from "./a.js";',
      },
    ],
    [
      "a name that something else has where it comes from",
      {
        "by.ts": 'export { own as loose, loose as other } from "./c.js";',
        "c.ts": `${TYPES}${own}const loose = 1;\nexport { own, loose };`,
      },
    ],
    ["everything", { "by.ts": 'export * from "./a.js";' }],
    [
      "a default",
      {
        "by.ts": 'export { default as loose } from "./d.js";',
        "d.ts": `${TYPES}${own}export default own;`,
      },
    ],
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
    expect(code(`/** @impl */ const same: Eq<number> = ${ALWAYS_EQUAL};`)).toContain(
      "same.equals(a.major, b.major)"
    );
  });
});

it("one type is looked up for each typeclass that needs it", () => {
  const { code } = mainOf({
    "main.ts": `import { summon } from "typesugar";
import type { Eq, Show } from "@typesugar/std";
interface Box<A> { a: A }
/** @impl */ function eqBox<A>(E: Eq<A>, S: Show<A>): Eq<Box<A>> { return ${ALWAYS_EQUAL}; }
export const eq = summon<Eq<Box<string>>>();
`,
  });
  expect(code).toMatch(/ \?\?= eqBox\(eqString, showString\)/);
});

it("a type that comes up more than once is looked up once", () => {
  // Without that, each level takes twice as long as the one before.
  const levels = Array.from({ length: 25 }, (_, n) => `type T${n + 1} = Box<T${n}, T${n}>;`);
  const { said } = mainOf({
    "main.ts": `${HEAD}interface Box<A, B> { a: A; b: B }
/** @impl */ function eqBox<A, B>(a: Eq<A>, b: Eq<B>): Eq<Box<A, B>> { return ${ALWAYS_EQUAL}; }
interface Missing { v: string }
type T0 = string;
${levels.join("\n")}
export const eq = summon<Eq<Box<T25, Missing>>>();
`,
  });
  expect(said).toContain("Eq<Missing> — no instance in scope");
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
