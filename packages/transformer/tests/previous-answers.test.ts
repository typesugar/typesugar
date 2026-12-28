// remove-in 0.7.0: this file, with TS9054
/**
 * TS9054 for a use that gets another instance than typesugar 0.5 gave it, or none
 * (PEP-073, "Moving to the tag"). What 0.5 used was read off the published 0.5.0.
 * `instance-goals.test.ts` has more types, by the names of the instances only.
 */
import { describe, expect, it } from "vitest";
import { ALWAYS_EQUAL as EQ, saidIn, type Files } from "./external-types-harness.js";

const MODULES: Files = {
  "money.ts": `import type { Eq } from "@typesugar/std";
/** @derive(Eq) */ export interface Money { cents: number }`,
  "node_modules/old-library/index.d.ts": `import type { Eq } from "@typesugar/std";
export declare const oldClose: Eq<number>;`,
  "node_modules/old-library/package.json": `{"name":"old-library","version":"1.0.0","types":"index.d.ts"}`,
};
const HEAD = `import { derive, extend, implicit, summon } from "typesugar";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/show";
import { eqDate, eqSet, eqString, type Eq, type Show } from "@typesugar/std";
import type { Money } from "./money.js";
interface Box { v: number }
declare const box: Box, other: Box, a: Money, b: Money;
export { derive, extend, implicit, summon, eqDate, eqSet, eqString, type Eq, type Show, type Money };
`;

/** The warnings of `code` in `main.ts`. */
function said(code: string): string[] {
  return saidIn({ ...MODULES, "main.ts": HEAD + code }, ["money.ts", "main.ts"]).filter(
    (d) => !d.startsWith("info")
  );
}

const CASELESS = `const caseless: Eq<string> = ${EQ};\n`;
const MINE = `const eqMine: Eq<Money> = ${EQ};\n`;
const BOX = `const eqBox: Eq<Box> = ${EQ};\n`;

describe("summon and implicit()", () => {
  it("a value of the file gave way to an instance that is imported by name", () => {
    expect(said(`${CASELESS}export const eq = summon<Eq<string>>();`)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This Eq<string> is now eqString. typesugar 0.5 used caseless
        = note: caseless (main.ts:9) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: To keep eqString, declare: /** @impl */ const myEqString: Eq<string> = eqString;",
      ]
    `);
    expect(
      said(
        `${CASELESS}function same(x: string, E: Eq<string> = implicit()) { return E.equals(x, x); }\nexport const s = same("");`
      )
    ).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This Eq<string> is now eqString. typesugar 0.5 used caseless
        = note: caseless (main.ts:9) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: To keep eqString, declare: /** @impl */ const myEqString: Eq<string> = eqString;",
      ]
    `);
  });

  it("to the one that the type derives", () => {
    expect(said(`${MINE}export const eq = summon<Eq<Money>>();`)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This Eq<Money> is now Money.Eq. typesugar 0.5 used eqMine
        = note: eqMine (main.ts:9) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: To keep Money.Eq, import Money without \`type\` and declare: /** @impl */ const eqMoney: Eq<Money> = Money.Eq;",
      ]
    `);
  });

  it("to one of the file whose tag names a type in a namespace, which 0.5 didn't read", () => {
    const shapes = `import type { Eq } from "@typesugar/std";
export declare namespace Shapes { class Point { readonly x: number } }
/** @impl */ export const eqPoint: Eq<Shapes.Point> = ${EQ};`;
    const main = `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import type { Shapes } from "./shapes.js";
/** @impl Eq<Shapes.Point> */ const mine = ${EQ};
export const eq = summon<Eq<Shapes.Point>>();`;
    const [warning, ...others] = saidIn({ "shapes.ts": shapes, "main.ts": main }, ["main.ts"]);
    // TypeScript names a type without its namespace.
    expect(warning).toContain("[TS9054] This Eq<Point> is now mine. typesugar 0.5 used eqPoint");
    expect(others).toEqual([]);
  });

  it("to one that covers the type", () => {
    const code = `enum Color { Red, Blue }\nconst close: Eq<number> = ${EQ};\nexport const eq = summon<Eq<Color>>();`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This Eq<Color> is now eqNumber. typesugar 0.5 used close
        = note: close (main.ts:10) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: To keep eqNumber, import { eqNumber } from "@typesugar/std" and declare: /** @impl */ const eqColor: Eq<Color> = eqNumber;",
      ]
    `);
  });

  it("to one that is built, which has no name to import", () => {
    const code = `const eqDays: Eq<Set<Date>> = ${EQ};\nexport const eq = summon<Eq<Set<Date>>>();`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This Eq<Set<Date>> is now eqSet(eqDate). typesugar 0.5 used eqDays
        = note: eqDays (main.ts:9) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: To keep eqSet(eqDate), declare: /** @impl */ const eqSetDate: Eq<Set<Date>> = eqSet(eqDate);",
      ]
    `);
  });

  it("a value of a package can't be given a tag", () => {
    const code = `import { oldClose } from "old-library";\nexport { oldClose };\nexport const eq = summon<Eq<number>>();`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This Eq<number> is now eqNumber. typesugar 0.5 used oldClose
        = note: oldClose in "old-library" has no @impl tag, and only its author can add one
        = help: To use it here, declare: /** @impl */ const myEqNumber: Eq<number> = oldClose;
        = help: To keep eqNumber, import it by name. Other uses in this file can change too",
      ]
    `);
  });

  it("a value imported by name gave way to a tagged default import, which 0.5 didn't count as by name", () => {
    const head = `import type { Eq } from "@typesugar/std";\nimport type { Money } from "./money.js";\n`;
    const files = {
      "a.ts": `${head}export const eqByName: Eq<Money> = ${EQ};`,
      "b.ts": `${head}/** @impl */ const eqDefault: Eq<Money> = ${EQ};\nexport { eqDefault as default };`,
      "money.ts": "export interface Money { cents: number }",
      "main.ts": `import { summon } from "typesugar";
${head}import { eqByName } from "./a.js";
import eqDefault from "./b.js";
export { eqByName, eqDefault };
export const eq = summon<Eq<Money>>();`,
    };
    const [warning] = saidIn(files, ["main.ts"]);
    expect(warning.split("\n")[0]).toBe(
      "warning: [TS9054] This Eq<Money> is now eqDefault. typesugar 0.5 used eqByName"
    );
  });

  it("a nearer value for a similar type gave way to one for the type itself", () => {
    const files = {
      "colors.ts": `import type { Eq } from "@typesugar/std";
export enum Color { Red, Green }
/** @impl */ export const eqColors: Eq<Color[]> = ${EQ};`,
      "main.ts": `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import type { Color } from "./colors.js";
/** @impl */ const eqNums: Eq<number[]> = ${EQ};
export const eq = summon<Eq<Color[]>>();`,
    };
    const said = saidIn(files, ["main.ts"]).join("\n");
    expect(said).toContain("[TS9054] This Eq<Color[]> is now eqColors. typesugar 0.5 used eqNums");
  });

  it("implicit() looked for a string where nothing was for the literal type", () => {
    const code = `${CASELESS}function same(E: Eq<"s" | "m"> = implicit()): boolean { return E.equals("s", "m"); }
export const no = same();`;
    expect(said(code)[0].split("\n")[0]).toBe(
      `warning: [TS9054] This Eq<"s" | "m"> is now eqString. typesugar 0.5 used caseless`
    );
  });

  it.each(["/** @impl */ ", ""])(
    "%sone that only covers the type, more specific as it is",
    (tag) => {
      const code = `enum Color { Red, Green }
${tag}const eqNums: Eq<number[]> = ${EQ};
export const eq = summon<Eq<Color[]>>();`;
      const [warning, ...others] = said(code);
      expect(others).toEqual([]);
      expect(warning.split("\n")[0]).toBe(
        "warning: [TS9054] This Eq<Color[]> is now eqArray(eqNumber). typesugar 0.5 used eqNums"
      );
      expect(warning).toContain("eqArray is for A[]. The best match wins");
    }
  );

  it("an instance with a tag that isn't the best match any more", () => {
    const code = `interface Pair<A, B> { a: A; b: B }
interface Row<A, B> { a: A; b: B }
/** @impl */ const eqPair: Eq<Pair<number, string>> = ${EQ};
/** @impl */ function eqRow<A>(E: Eq<A>): Eq<Row<A, string>> { return ${EQ}; }
export const eq = summon<Eq<Row<number, string>>>();`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This Eq<Row<number, string>> is now eqRow(eqNumber). typesugar 0.5 used eqPair
        = note: eqRow is for Row<A, string>. The best match wins, however it was imported
        = help: To use eqPair here, declare: /** @impl */ const eqRowNumberString: Eq<Row<number, string>> = eqPair;
        = help: To keep eqRow(eqNumber), import { eqNumber } from "@typesugar/std" and declare: /** @impl */ const eqRowNumberString: Eq<Row<number, string>> = eqRow(eqNumber);",
      ]
    `);
  });
});

describe("operators and methods", () => {
  it("an operator that now compares references", () => {
    expect(said(`${BOX}export const same = box === other, not = box !== other;`))
      .toMatchInlineSnapshot(`
        [
          "warning: [TS9054] This === now compares references. typesugar 0.5 used eqBox
          = note: eqBox (main.ts:9) has no @impl tag
          = help: To use it, add /** @impl */ above it
          = help: If it is meant to compare references, write Object.is(box, other)",
          "warning: [TS9054] This !== now compares references. typesugar 0.5 used eqBox
          = note: eqBox (main.ts:9) has no @impl tag
          = help: To use it, add /** @impl */ above it
          = help: If it is meant to compare references, write !Object.is(box, other)",
        ]
      `);
  });

  it("an operator that now uses the instance of the type", () => {
    expect(said(`${MINE}export const same = a === b;`)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This === now uses Money.Eq. typesugar 0.5 used eqMine
        = note: eqMine (main.ts:9) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: To keep Money.Eq, import Money without \`type\` and declare: /** @impl */ const eqMoney: Eq<Money> = Money.Eq;",
      ]
    `);
  });

  it("an operator in a generic function, with a constant that is declared there", () => {
    const code = `export function same<A>(make: () => Eq<A>, x: A, y: A): boolean {
  const E: Eq<A> = make();
  return x === y;
}`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This === now compares references. typesugar 0.5 used E
        = note: E (main.ts:10) has no @impl tag
        = help: To use it, add /** @impl */ above it
        = help: If it is meant to compare references, write Object.is(x, y)",
      ]
    `);
  });

  it("a method, and extend()", () => {
    const code = `const showBox: Show<Box> = { show: () => "box" };\nexport const text = box.show(), more = extend(box).show();`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] This show() now has no instance. typesugar 0.5 used showBox
        = note: showBox (main.ts:9) has no @impl tag
        = help: To use it, add /** @impl */ above it",
        "warning: [TS9054] This show() now has no instance. typesugar 0.5 used showBox
        = note: showBox (main.ts:9) has no @impl tag
        = help: To use it, add /** @impl */ above it",
        "error: extend(box).show(): 'Box' has no method 'show', and there is no Show instance for it in scope and no extension 'show' that takes it, so the call would fail when it runs. Import the instance or the extension that you mean, or declare the instance (@derive(Show) on the type, or @impl).",
      ]
    `);
  });
});

describe("derived fields", () => {
  it("one warning for the type", () => {
    const code = `${MINE}/** @impl */ ${CASELESS}/** @derive(Eq) */ export interface Bill { total: Money; paid: Money; name: string }`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [TS9054] \`name\` is now compared by caseless. typesugar 0.5 ignored it
        = note: \`total\` and \`paid\` are now compared by Money.Eq. It used eqMine
        = note: eqMine (main.ts:9) has no @impl tag
        = help: To keep the new comparison, do nothing. This warning goes in a later release
        = help: To go back to ===, remove the @impl tag from caseless. Other uses of caseless change too
        = help: To use eqMine, add /** @impl */ above it
        = help: To keep Money.Eq, import Money without \`type\` and declare: /** @impl */ const eqMoney: Eq<Money> = Money.Eq;",
      ]
    `);
  });
});

/** The TS9054 warnings of `files`' main.ts, first lines only. */
function changes(files: Files): string[] {
  return saidIn(files).flatMap((d) => /\[TS9054\] (.*)/.exec(d)?.[1] ?? []);
}

describe("a typeclass of several types", () => {
  const CONV: Files = {
    "units.ts": `/** @typeclass */ export interface Conv<A, B> { to(a: A): B }
/** @typeclass */ export interface Codec<A, Out = string> { enc(a: A): Out }
export interface Metres { value: number }
export interface Feet { value: number }
export interface Text { s: string }
export interface Label extends Text { more: number }`,
  };
  const TOP = `import { implicit, summon } from "typesugar";
import type { Codec, Conv, Feet, Label, Metres, Text } from "./units.js";
`;

  it("implicit() with every instance tagged", () => {
    expect(
      changes({
        ...CONV,
        "far.ts": `${TOP}export const far = 1;
/** @impl Conv<Metres, Label> */ export const metresLabel: Conv<Metres, Label> = null!;`,
        "main.ts": `${TOP}import { far } from "./far.js";
/** @impl Conv<Feet, Text> */ export const feetText: Conv<Feet, Text> = null!;
function show<A>(a: A, c: Conv<A, Text> = implicit()) { return c.to(a).s; }
export const shown = (m: Metres) => show(m);
export { far };`,
      })
    ).toEqual(["This Conv<Metres, Text> is now feetText. typesugar 0.5 used metresLabel"]);
  });

  it("summon, which looked for the first type alone, and only where one type was written", () => {
    const files = (tag: string): Files => ({
      ...CONV,
      "named.ts": `${TOP}/** @impl Codec<Date, unknown> */ export const bytes: Codec<Date, unknown> = null!;`,
      "main.ts": `${TOP}import { bytes } from "./named.js";
/** @impl ${tag} */ export const text: Codec<Date> = null!;
export const codec = summon<Codec<Date, unknown>>();
export { bytes };`,
    });
    expect(changes(files("Codec<Date>"))).toEqual([
      "This Codec<Date, unknown> is now bytes. typesugar 0.5 used text",
    ]);
    expect(changes(files("Codec<Date, string>"))).toEqual([]);
  });
});

it("a long tag without an annotation, which 0.5 used only in implicit()", () => {
  expect(
    changes({
      "named.ts": `import type { Eq } from "@typesugar/std";
/** @impl */ export const lines: Eq<string[]> = ${EQ};`,
      "main.ts": `import { implicit, summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import { lines } from "./named.js";
/** @impl Eq<string[]> */
export const words = { equals: (a: string[], b: string[]) => a === b, notEquals: (a: string[], b: string[]) => a !== b };
export const eq = summon<Eq<string[]>>();
export { lines };`,
    })
  ).toEqual(["This Eq<string[]> is now words. typesugar 0.5 used lines"]);
});

describe("derived fields with every instance tagged", () => {
  const FIELD = `import type { Clone, Eq } from "@typesugar/std";
export interface X { n: number }
export interface Box<T = string> { v: T }
`;
  const eq = (name: string, type: string) =>
    `/** @impl */ export const ${name}: Eq<${type}> = null!;\n`;
  const clone = (name: string, type: string) =>
    `/** @impl */ export const ${name}: Clone<${type}> = null!;\n`;

  it.each([
    [
      "an optional field, whose `undefined` 0.5 looked for too",
      `${eq("eqMaybe", "X | undefined")}${eq("eqX", "X")}/** @derive(Eq) */ export interface W { f?: X }`,
      "`f` is now compared by eqX. typesugar 0.5 used eqMaybe",
    ],
    [
      "one that std has an instance for",
      `${eq("eqDay", "Date | undefined")}/** @derive(Eq) */ export interface W { on?: Date }`,
      "`on` is now compared by eqDate. typesugar 0.5 used eqDay",
    ],
    [
      "one that can be null too, where 0.5 looked for the type alone",
      `${eq("eqNull", "X | null")}${eq("eqX", "X")}/** @derive(Eq) */ export interface W { f?: X | null }`,
      "`f` is now compared by eqNull. typesugar 0.5 used eqX",
    ],
    [
      "one that 0.5 copied in place then",
      `${clone("cloneNull", "X | null")}/** @derive(Clone) */ export interface W { f?: X | null }`,
      "`f` is now copied by cloneNull. typesugar 0.5 ignored it",
    ],
    [
      "a function, which 0.5 shared",
      `${clone("cloneFn", "() => void")}/** @derive(Clone) */ export interface W { f: () => void; n: number }`,
      "`f` is now copied by cloneFn. typesugar 0.5 ignored it",
    ],
    [
      "a type with the same fields, which 0.5 copied in place",
      `/** @impl Clone<Box> */ export const cloneBox: Clone<Box> = null!;
/** @derive(Clone) */ export interface W { f: { v: string } }`,
      "`f` is now copied by cloneBox. typesugar 0.5 ignored it",
    ],
    [
      "one that lost a field in 0.5",
      `${clone("cloneX", "X")}/** @derive(Clone) */ export interface W { f: { n: number; more?: string } }`,
      "`f` is now copied by the derive itself. typesugar 0.5 used cloneX",
    ],
    [
      "one with a second instance, which has no tag",
      `${clone("one", "X")}export const two: Clone<X> = null!;
/** @derive(Clone) */ export interface W { f: X }`,
      "`f` is now copied by one. typesugar 0.5 ignored it",
    ],
  ])("%s", (_, code, expected) => {
    expect(changes({ "main.ts": FIELD + code })).toEqual([expected]);
  });

  it("not where 0.5 used the same one, nor for a generic one, which only a program for this version has", () => {
    expect(
      changes({
        "main.ts": `${FIELD}${eq("eqX", "X")}${clone("cloneNull", "X | null")}
export interface Tin<A> { v: A }
/** @impl */ export function cloneTin<A>(A: Clone<A>): Clone<Tin<A>> { return null!; }
/** @derive(Eq, Clone) */ export interface W { a?: X; b: X | null }
/** @derive(Clone) */ export interface V { t: Tin<string>; d?: Date | null }`,
      })
    ).toEqual([]);
  });
});

describe("no warning", () => {
  it.each([
    [
      "for a value beside a tagged one of the file: 0.5 called them ambiguous",
      `${BOX}/** @impl */ const eqBox2: Eq<Box> = { equals: () => false, notEquals: () => true };
export const eq = summon<Eq<Box>>(), same = box === other;`,
    ],
    [
      "for two values without a tag",
      `${BOX}const eqBox2: Eq<Box> = { equals: () => false, notEquals: () => true };\nexport const same = box === other;`,
    ],
    [
      "once the instance to keep is declared",
      `${CASELESS}/** @impl */ const eqText: Eq<string> = eqString;\nexport const eq = summon<Eq<string>>();`,
    ],
    [
      "for a constant that only names the instance that is used",
      `const eqText: Eq<string> = eqString;\nexport const eq = summon<Eq<string>>();`,
    ],
    ["for Object.is", `${BOX}export const same = Object.is(box, other);`],
    [
      "for a parameter, which needs no tag",
      `export const same = <A>(E: Eq<A>, x: A, y: A): boolean => x === y;`,
    ],
  ])("%s", (_, code) => {
    expect(said(code)).toEqual([]);
  });
});
