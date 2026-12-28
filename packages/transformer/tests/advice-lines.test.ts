/**
 * The lines that messages say to write. Each is put in as its message says, and the program then
 * has to be right: nothing more to report, also with `--strict`, and the answer that the line promises.
 *
 * The programs of a table are files of one project, which the built CLI checks once as they are, and once with
 * the lines.
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import {
  CLI_TIMEOUT,
  cliProjects,
  hasBuild,
  projectFolder,
  repoRoot,
  tempFolder,
  UNGUARDED,
} from "./cli-project.js";

const ordBy = (field: string): string => `{
  compare: (a, b) => (a.${field} < b.${field} ? -1 : a.${field} > b.${field} ? 1 : 0),
  equals: (a, b) => a.${field} === b.${field},
  notEquals: (a, b) => a.${field} !== b.${field},
  lessThan: (a, b) => a.${field} < b.${field},
  lessThanOrEqual: (a, b) => a.${field} <= b.${field},
  greaterThan: (a, b) => a.${field} > b.${field},
  greaterThanOrEqual: (a, b) => a.${field} >= b.${field},
}`;
const eqBy = (field: string): string =>
  `{ equals: (a, b) => a.${field} === b.${field}, notEquals: (a, b) => a.${field} !== b.${field} }`;

const OPS = `import "@typesugar/std/syntax/eq/ops";\n`;
const NAMES = `import { summon, implicit, extend, type Eq, type Monoid, type Ord, type Semigroup } from "typesugar";
`;
const HEAD = OPS + NAMES;
const ONLY_ORD = `${OPS}import type { Ord } from "typesugar";\n`;

/** `ordVersion` compares the major versions, which are the same. */
const VERSION = `interface Version { major: number; build: number }
const v: Version = { major: 1, build: 1 }, w: Version = { major: 1, build: 2 };
`;
const ORD = `/** @impl */ export const ordVersion: Ord<Version> = ${ordBy("major")};\n`;
const USE = `export const result = [v === w, v !== w];\n`;
/** Two of a type that is the same to its instance. */
const two = (
  type: string
): string => `const i = { major: 1 } as ${type}, j = { major: 1 } as ${type};
export const result = [i === j, i !== j];
`;
const SAME = [true, false];

const P = `interface P { a: number }\n`;
const MAX = `{ empty: () => ({ a: 0 }), combine: (x, y) => (x.a > y.a ? x : y) }`;
const MAX_P = `/** @impl */ const maxP: Monoid<P> = ${MAX};\n`;
const combine = (typeclass: string): string =>
  `export const result = summon<${typeclass}<P>>().combine({ a: 1 }, { a: 2 });\n`;

/** What the programs import. */
const MODULES: Record<string, string> = {
  "lib.ts": `import type { Ord } from "typesugar";
export interface Imp { major: number; z: string }
/** @impl */ export const ordImported: Ord<Imp> = ${ordBy("major")};
export namespace Inner {
  export interface Deep { major: number; q: 1 }
  /** @impl */ export const ordDeep: Ord<Deep> = ${ordBy("major")};
}
`,
  "again.ts": `export { ordImported as ordBar, type Imp as Bar } from "./lib.js";\n`,
  "default.ts": `import type { Ord } from "typesugar";
export interface Def { major: number; y: string }
/** @impl */ const ordDefault: Ord<Def> = ${ordBy("major")};
export default ordDefault;
`,
  "private.ts": `import type { Ord } from "typesugar";
export interface Priv { major: number; p: string }
/** @impl */ const ordPriv: Ord<Priv> = ${ordBy("major")};
export const keep = [ordPriv];
`,
  "companion.ts": `import type { Ord } from "typesugar";
/** @derive(Ord) */ export class Comp { constructor(public major: number) {} }
export type OrdComp = Ord<Comp>;
`,
  "box.ts": `import type { Ord } from "typesugar";
export class Box<A> { #x = 0; constructor(public value: A) {} }
/** @impl */ export function ordBox<A>(o: Ord<A>): Ord<Box<A>> {
  return {
    compare: (a, b) => o.compare(a.value, b.value),
    equals: (a, b) => o.equals(a.value, b.value),
    notEquals: (a, b) => o.notEquals(a.value, b.value),
    lessThan: (a, b) => o.lessThan(a.value, b.value),
    lessThanOrEqual: (a, b) => o.lessThanOrEqual(a.value, b.value),
    greaterThan: (a, b) => o.greaterThan(a.value, b.value),
    greaterThanOrEqual: (a, b) => o.greaterThanOrEqual(a.value, b.value),
  };
}
`,
  "sized.ts": `/** @typeclass */ export interface Sized<A> { size(a: A): number }
/** @typeclass */ export interface Boxed<A> extends Sized<A> { box(a: A): string }
/** @typeclass */ export interface Range<A> { span(a: A): number }
/** @typeclass */ export interface Bounded<A> extends Range<A> { top(a: A): string }
`,
  "sizes.ts": `import { implicit } from "typesugar";
import type { Range, Sized } from "./sized.js";
export const sizeOf = <A>(a: A, S: Sized<A> = implicit()): number => S.size(a);
export const spanOf = <A>(a: A, R: Range<A> = implicit()): number => R.span(a);
`,
  "weighed.ts": `import { implicit } from "typesugar";
/** @typeclass */ interface Weighed<A> { weigh(a: A): number }
export default Weighed;
/** @typeclass */ export interface Scaled<A> extends Weighed<A> { scale(a: A): string }
export const weigh = <A>(a: A, W: Weighed<A> = implicit()): number => W.weigh(a);
export class Stone { #n = 3; get n() { return this.#n; } }
/** @impl */ export const scaledStone: Scaled<Stone> = { weigh: (s) => s.n, scale: () => "" };
`,
  "boxed.ts": `import type { Bounded, Boxed } from "./sized.js";
export class Crate { #n = 3; get n() { return this.#n; } }
/** @impl */ export const boxedCrate: Boxed<Crate> = { size: (c) => c.n, box: () => "" };
/** @impl */ export const boundedCrate: Bounded<Crate> = { span: (c) => c.n, top: () => "" };
`,
  // Its JavaScript is AMBIENT_JS.
  "ambient.d.ts": `import type { Eq, Ord } from "typesugar";
export interface Amb { major: number; m: 1 }
/** @impl */ export declare const ordAmb: Ord<Amb>;
export interface Bare { major: number; b: 1 }
export declare const eqBare: Eq<Bare>;
`,
  "twice.ts": `import { implicit, type Eq } from "typesugar";
export class Key { #k = 0; constructor(public id: number) {} }
/** @impl */ export const eqKey: Eq<Key> = ${eqBy("id")};
/** @impl */ export const eqKeyToo: Eq<Key> = ${eqBy("id")};
export const same = <A>(a: A, b: A, E: Eq<A> = implicit()): boolean => E.equals(a, b);
`,
  "version.ts": `import type { Ord } from "typesugar";
export class Version { #v = 0; constructor(public major: number) {} }
/** @impl */ export const ordVersion: Ord<Version> = ${ordBy("major")};
`,
};

const AMBIENT_JS = `export const ordAmb = ${ordBy("major")};
export const eqBare = ${eqBy("major")};
`;

interface Program {
  readonly text: string;
  /** What `result` is with the line; as the program is, if no message has one. */
  readonly result: unknown;
  /** Some of the line, or of the message where there is none. */
  readonly says: string;
  /** The message gives none. */
  readonly hasNoLine?: true;
}

const program = (text: string, result: unknown, says: string): Program => ({ text, result, says });
/** Its message has no line: there is none that would work. */
const noLine = (text: string, result: unknown, says: string): Program => ({
  text,
  result,
  says,
  hasNoLine: true,
});

const DERIVED = `/** @derive(Ord) */ export interface D { a: number }\n`;
const DERIVED_BOTH = `/** @derive(Eq, Ord) */ export interface D { a: number }\n`;
const SUMMON_D = `summon<Eq<D>>().equals({ a: 1 }, { a: 1 })`;
const LATER_OP = `const same = (x: D, y: D): boolean => x === y;\n`;
const RUN_LATER = `export const result = [same({ a: 1 }, { a: 1 })];\n`;

const PAIR = `class Pair<A> { #x = 0; constructor(public of: A) {} }\n`;
const ORD_PAIR = `/** @impl */ function ordPair<A>(o: Ord<A>): Ord<Pair<A>> {
  return {
    compare: (a, b) => o.compare(a.of, b.of),
    equals: (a, b) => o.equals(a.of, b.of),
    notEquals: (a, b) => o.notEquals(a.of, b.of),
    lessThan: (a, b) => o.lessThan(a.of, b.of),
    lessThanOrEqual: (a, b) => o.lessThanOrEqual(a.of, b.of),
    greaterThan: (a, b) => o.greaterThan(a.of, b.of),
    greaterThanOrEqual: (a, b) => o.greaterThanOrEqual(a.of, b.of),
  };
}
`;

const PROGRAMS: Record<string, Program> = {
  // The name of the typeclass.
  "the file has the typeclass": program(HEAD + VERSION + ORD + USE, SAME, ": Eq<Version> = ordV"),
  "it doesn't": program(
    ONLY_ORD + VERSION + ORD + USE,
    SAME,
    `import type { Eq } from "typesugar" and declare: `
  ),
  "nor any import of a module with it": program(
    `${OPS}import { ordImported, type Imp } from "./lib.js";\nvoid ordImported;\n${two("Imp")}`,
    SAME,
    `import type { Eq } from "typesugar" and declare: `
  ),
  "a typeclass of the project": program(
    `import { Crate, boxedCrate } from "./boxed.js";
import { sizeOf } from "./sizes.js";
void boxedCrate;
export const result = sizeOf(new Crate());
`,
    3,
    `import type { Sized } from "./sized.js" and declare: `
  ),
  "renamed typeclass": program(
    `import { summon, type Monoid as Mon, type Semigroup as Semi } from "typesugar";
${P}${MAX_P.replace("Monoid", "Mon")}${combine("Semi")}`,
    { a: 2 },
    ": Semi<P> = maxP;"
  ),
  "typeclass in a namespace": program(
    `import { summon } from "typesugar";
import type * as T from "typesugar";
${P}${MAX_P.replace("Monoid", "T.Monoid")}${combine("T.Semigroup")}`,
    { a: 2 },
    ": T.Semigroup<P> = maxP;"
  ),
  "an application of the typeclass isn't a name for it": program(
    `${ONLY_ORD}import type * as T from "typesugar";
type EqVersion = T.Eq<Version>;
type EqMany<A> = T.Eq<A[]>;
export type Unused = [EqVersion, EqMany<Version>];
${VERSION}${ORD}${USE}`,
    SAME,
    ": T.Eq<Version> = ordVersion;"
  ),
  "the name is another type's": noLine(
    `${ONLY_ORD}export type Eq = 1;\n${VERSION}${ORD}${USE}`,
    [false, true],
    "`ordVersion` is an `Ord<Version>`"
  ),
  "the name is a global type's": noLine(
    `import { Crate, boundedCrate } from "./boxed.js";
import { spanOf } from "./sizes.js";
export const result = spanOf(new Crate(), boundedCrate);
export const wrong = () => spanOf(new Crate());
`,
    3,
    "`boundedCrate` is a `Bounded<Crate>`"
  ),
  "the typeclass has no name outside its module": noLine(
    `import { scaledStone, Stone, weigh } from "./weighed.js";
export const result = weigh(new Stone(), scaledStone);
export const wrong = () => weigh(new Stone());
`,
    3,
    "`scaledStone` is a `Scaled<Stone>`"
  ),

  // The names of the type and of the instance.
  "renamed instance and type": program(
    `${HEAD}import { ordImported as mine, type Imp as I } from "./lib.js";\nvoid mine;\n${two("I")}`,
    SAME,
    ": Eq<I> = mine;"
  ),
  "only the type is renamed": program(
    `${HEAD}import type { Imp as I } from "./lib.js";\nimport "./lib.js";\n${two("I")}`,
    SAME,
    `import { ordImported } from "./lib.js" and declare: `
  ),
  "import * as lib": program(
    `${HEAD}import * as lib from "./lib.js";\nvoid lib;\n${two("lib.Imp")}`,
    SAME,
    ": Eq<lib.Imp> = lib.ordImported;"
  ),
  "import type * as lib": program(
    `${HEAD}import type * as lib from "./lib.js";\n${two("lib.Imp")}`,
    SAME,
    `import { ordImported } from "./lib.js" and declare: `
  ),
  "in a namespace that is imported": program(
    `${HEAD}import { Inner } from "./lib.js";\nvoid Inner;\n${two("Inner.Deep")}`,
    SAME,
    ": Eq<Inner.Deep> = Inner.ordDeep;"
  ),
  "a default import": program(
    `${HEAD}import ord, { type Def } from "./default.js";\nvoid ord;\n${two("Def")}`,
    SAME,
    ": Eq<Def> = ord;"
  ),
  "a default export that the file doesn't import": program(
    `${HEAD}import { type Def } from "./default.js";\n${two("Def")}`,
    SAME,
    `import ordDefault from "./default.js" and declare: `
  ),
  "not exported": noLine(
    `${HEAD}import { keep, type Priv } from "./private.js";\nvoid keep;\n${two("Priv")}`,
    [false, true],
    ""
  ),
  "exported again under another name": program(
    `${HEAD}import { ordBar, type Bar } from "./again.js";\nvoid ordBar;\n${two("Bar")}`,
    SAME,
    ": Eq<Bar> = ordBar;"
  ),
  "a companion": program(
    `${HEAD}import { Comp } from "./companion.js";
const i = new Comp(1), j = new Comp(1);
export const result = [i === j, i !== j];
`,
    SAME,
    ": Eq<Comp> = Comp.Ord;"
  ),
  "a companion, with an import of the type only": program(
    `${HEAD}import type { Comp } from "./companion.js";\n${two("Comp")}`,
    SAME,
    "import Comp without `type` and declare: "
  ),
  "a companion through a namespace": program(
    `${HEAD}import * as c from "./companion.js";
const i = new c.Comp(1), j = new c.Comp(1);
export const result = [i === j, i !== j];
`,
    SAME,
    ": Eq<c.Comp> = c.Comp.Ord;"
  ),
  "a name that is taken": program(
    `${HEAD}${VERSION}${ORD}const eqVersion = 1;\nvoid eqVersion;\n${USE}`,
    SAME,
    " const myEqVersion: "
  ),
  "a name that a function hides": program(
    `${HEAD}${VERSION}${ORD}const same = (ordVersion: Version, other: Version) => ordVersion === other;
export const result = [same(v, w)];
`,
    [true],
    ": Eq<Version> = ordVersion;"
  ),

  // Types and instances of other kinds.
  "a generic instance, summon": program(
    `${HEAD}import { Box, ordBox } from "./box.js";\nvoid ordBox;
export const result = [summon<Eq<Box<number>>>().equals(new Box(1), new Box(1))];
`,
    [true],
    ": Eq<Box<number>> = ordBox(ordNumber);"
  ),
  "a generic instance, an operator": program(
    `${HEAD}import { Box, ordBox } from "./box.js";\nvoid ordBox;
const i = new Box(1), j = new Box(1);
export const result = [i === j, i !== j];
`,
    SAME,
    ": Eq<Box<number>> = ordBox(ordNumber);"
  ),
  "implicit()": program(
    `${HEAD}${P}${MAX_P}const add = (x: P, y: P, S: Semigroup<P> = implicit()): P => S.combine(x, y);
export const result = add({ a: 1 }, { a: 2 });
`,
    { a: 2 },
    ": Semigroup<P> = maxP;"
  ),
  "a typeclass further up": program(
    `import { summon, type Semigroup } from "typesugar";
import type { Group } from "@typesugar/std";
${P}/** @impl */ const groupP: Group<P> = { ...${MAX}, invert: (x) => x };
${combine("Semigroup")}`,
    { a: 2 },
    ": Semigroup<P> = groupP;"
  ),
  "a value that can be undefined": program(
    `${HEAD}${VERSION}${ORD}const some = [v].find((x) => x.build === 1);
export const result = [some === w, w === some];
`,
    [true, true],
    " = ordVersion;"
  ),
  "an instance of a declaration file": program(
    `${HEAD}import type { Amb } from "./ambient.js";\nimport "./ambient.js";\n${two("Amb")}`,
    SAME,
    `import { ordAmb } from "./ambient.js" and declare: `
  ),
  "one of two typeclasses that the instance's extends": program(
    `import { summon } from "typesugar";
/** @typeclass */ interface One<A> { one(a: A): string }
/** @typeclass */ interface Two<A> { two(a: A): string }
/** @typeclass */ interface Both<A> extends One<A>, Two<A> { both(a: A): string }
class K { #k = 1; get k() { return this.#k; } }
/** @impl */ const bothK: Both<K> = { one: () => "1", two: () => "2", both: () => "3" };
export const result = summon<Two<K>>().two(new K());
`,
    "2",
    ": Two<K> = bothK;"
  ),
  "a global type": program(
    `${HEAD}/** @impl */ const ordUrl: Ord<URL> = ${ordBy("href")};
const i = new URL("http://a.b/"), j = new URL("http://a.b/");
export const result = [i === j, i !== j];
`,
    SAME,
    ": Eq<URL> = ordUrl;"
  ),
  "a type without a name": program(
    `${HEAD}/** @impl */ const ordMajor: Ord<{ major: number }> = ${ordBy("major")};
const i = { major: 1 }, j = { major: 1 };
export const result = [i === j, i !== j];
`,
    SAME,
    ": Eq<{ major: number; }> = ordMajor;"
  ),
  "a field": program(
    `${HEAD}class Ver { #b = 0; constructor(public major: number) {} }
/** @impl */ const ordVer: Ord<Ver> = ${ordBy("major")};
/** @derive(Eq) */ export interface App { ver: Ver }
const i: App = { ver: new Ver(1) }, j: App = { ver: new Ver(1) };
export const result = [i === j, i !== j];
`,
    SAME,
    ": Eq<Ver> = ordVer;"
  ),
  this: program(
    `${HEAD}class Self { constructor(public major: number) {} same(o: Self) { return this === o; } }
/** @impl */ const ordSelf: Ord<Self> = ${ordBy("major")};
export const result = [new Self(1).same(new Self(1))];
`,
    [true],
    "declare below ordSelf: "
  ),

  // The instance comes after the use.
  "an instance below a function that uses it": program(
    `${HEAD}${VERSION}const same = (): boolean[] => [v === w, v !== w];
${ORD}export const result = same();
`,
    SAME,
    "declare below ordVersion: "
  ),
  "an instance below a use that runs first": noLine(
    `${HEAD}${VERSION}const early = [v === w];\n${ORD}export const result = early;\n`,
    [false],
    "`ordVersion` is an `Ord<Version>`"
  ),
  "an instance in the statement of the use, before it": noLine(
    `${HEAD}${VERSION}/** @impl */ export const ordVersion: Ord<Version> = ${ordBy("major")},
  result = [v === w];
`,
    [false],
    "`ordVersion` is an `Ord<Version>`"
  ),
  "an instance in a list below a function that uses it": program(
    `${HEAD}${VERSION}const same = (): boolean[] => [v === w, v !== w];
/** @impl */ const ordVersion: Ord<Version> = ${ordBy("major")}, other = 1;
void other;
export const result = same();
`,
    SAME,
    "declare below ordVersion: "
  ),
  // A function is there from the start of the file.
  "a function below a use that runs first": program(
    `${HEAD}${PAIR}export const result = [new Pair(1) === new Pair(1)];
${ORD_PAIR}`,
    [true],
    " and declare: /** @impl */ const eqPairNumber: Eq<Pair<number>> = ordPair(ordNumber);"
  ),
  "a function below a summon that runs first": program(
    `${HEAD}${PAIR}export const result = summon<Eq<Pair<number>>>().equals(new Pair(1), new Pair(1));
${ORD_PAIR}`,
    true,
    `import { ordNumber } from "@typesugar/std" and declare: `
  ),
  "a function below a function that uses it": program(
    `${HEAD}${PAIR}const same = (): boolean[] => [new Pair(1) === new Pair(1)];
${ORD_PAIR}export const result = same();
`,
    [true],
    `import { ordNumber } from "@typesugar/std" and declare: `
  ),
  "a function below a use that runs first, and what it needs above": program(
    `${HEAD}${PAIR}${VERSION}${ORD}export const result = [new Pair(v) === new Pair(w)];
${ORD_PAIR}`,
    [true],
    "To use it here, declare: "
  ),
  "a function and what it needs below a use that runs first": noLine(
    `${HEAD}${PAIR}${VERSION}export const result = [new Pair(v) === new Pair(w)];
${ORD_PAIR}${ORD}`,
    [false],
    "`ordPair(ordVersion)` is an `Ord<Pair<Version>>`"
  ),
  "a function above a use that runs first, and what it needs below": noLine(
    `${HEAD}${PAIR}${VERSION}${ORD_PAIR}export const result = [new Pair(v) === new Pair(w)];
${ORD}`,
    [false],
    "`ordPair(ordVersion)` is an `Ord<Pair<Version>>`"
  ),
  "a function below what it needs, both below a function that uses it": program(
    `${HEAD}${PAIR}${VERSION}const same = (): boolean[] => [new Pair(v) === new Pair(w)];
${ORD}${ORD_PAIR}export const result = same();
`,
    [true],
    "declare below ordVersion: "
  ),
  "a derive below a function with an operator": program(
    HEAD + LATER_OP + DERIVED + RUN_LATER,
    [true],
    "declare below D: "
  ),
  "a derive below a function with summon": program(
    `${HEAD}const same = (x: D, y: D): boolean => summon<Eq<D>>().equals(x, y);\n${DERIVED}${RUN_LATER}`,
    [true],
    "declare below D: "
  ),
  "a derive below a summon that runs first": noLine(
    `${HEAD}export const result = [${SUMMON_D}];\n${DERIVED}`,
    [true],
    "`D.Ord` is an `Ord<D>`"
  ),
  "a derive below an operator that runs first": noLine(
    `${HEAD}const x: D = { a: 1 }, y: D = { a: 1 };\nexport const result = [x === y];\n${DERIVED}`,
    [false],
    "`D.Ord` is an `Ord<D>`"
  ),
  "a derive of both below a summon that runs first": program(
    `${HEAD}export const result = [${SUMMON_D}];\n${DERIVED_BOTH}`,
    [true],
    "Move the declaration of D above this use"
  ),
  "a derive of both below an operator that runs first": program(
    `${HEAD}const [x, y] = [{ a: 1 }, { a: 1 }] as D[];\nexport const result = [x === y];\n${DERIVED_BOTH}`,
    [true],
    "Move the declaration of 'D' above this line"
  ),
  "a derive above the use": program(
    `${HEAD}${DERIVED}const [x, y] = [{ a: 1 }, { a: 1 }] as D[];\nexport const result = [x === y];\n`,
    [true],
    "To use it here, declare: "
  ),

  // Other messages with such a line.
  "TS9009, for an instance that lacks a tag its author has to add": program(
    `${HEAD}import type { Bare } from "./ambient.js";
import "./ambient.js";
const [i, j] = [{ major: 1 }, { major: 1 }] as Bare[];
export const result = summon<Eq<Bare>>().equals(i, j);
`,
    true,
    `(first import { eqBare } from "./ambient.js")`
  ),
  "TS9052, for a file without the name": program(
    `import { eqKey, eqKeyToo, Key, same } from "./twice.js";
void [eqKey, eqKeyToo];
export const result = same(new Key(1), new Key(1));
`,
    true,
    `(first import type { Eq } from "typesugar")`
  ),
  "TS9052, for a renamed type": program(
    `${HEAD}import { eqKey as one, eqKeyToo as two, Key as KK } from "./twice.js";
void [one, two];
export const result = summon<Eq<KK>>().equals(new KK(1), new KK(1));
`,
    true,
    ": Eq<KK> = one;"
  ),
  "TS9052, for a type in a namespace": program(
    `${HEAD}import * as twice from "./twice.js";
import { eqKey, eqKeyToo } from "./twice.js";
void [eqKey, eqKeyToo];
export const result = summon<Eq<twice.Key>>().equals(new twice.Key(1), new twice.Key(1));
`,
    true,
    ": Eq<twice.Key> = eqKey;"
  ),
  "TS9009, for a renamed type": program(
    `${HEAD}import { eqBare as mine, type Bare as Plain } from "./ambient.js";
void mine;
const [i, j] = [{ major: 1 }, { major: 1 }] as Plain[];
export const result = summon<Eq<Plain>>().equals(i, j);
`,
    true,
    "Declare it here: /** @impl */ const eqPlain: Eq<Plain> = mine;"
  ),
  "TS9009, for a type in a namespace": program(
    `${HEAD}import * as amb from "./ambient.js";
void amb;
const [i, j] = [{ major: 1 }, { major: 1 }] as amb.Bare[];
export const result = summon<Eq<amb.Bare>>().equals(i, j);
`,
    true,
    ": Eq<amb.Bare> = amb.eqBare;"
  ),
};

/** Of a project that can import `typesugar`, and not the packages that it is made of. */
const WITH_ONLY_TYPESUGAR: Record<string, Program> = {
  TS9052: program(
    `import { eqKey, eqKeyToo, Key, same } from "./twice.js";
void [eqKey, eqKeyToo];
export const result = same(new Key(1), new Key(1));
`,
    true,
    `(first import type { Eq } from "typesugar")`
  ),
  TS9001: program(
    `import { ordVersion, Version } from "./version.js";
import { same } from "./twice.js";
void ordVersion;
export const result = same(new Version(1), new Version(1));
`,
    true,
    `import type { Eq } from "typesugar" and declare: `
  ),
};

/** `text`, the source of `file`, with what `message`, which is about its `line`, says to write. */
function followed(file: string, text: string, line: number, message: string): string | undefined {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const at = source.getPositionOfLineAndCharacter(line - 1, 0);
  const use = source.statements.find((s) => at < s.end)!;
  const declaring = (name: string): ts.Statement =>
    source.statements.find((s) => {
      const [declared] = ts.isVariableStatement(s) ? s.declarationList.declarations : [s];
      return (declared as ts.NamedDeclaration).name?.getText() === name;
    })!;
  const [, moved] = /Move the declaration of '?(\w+)'? above this/.exec(message) ?? [];
  if (moved) {
    const { pos, end } = declaring(moved);
    const above = text.slice(0, use.pos) + text.slice(pos, end);
    return above + text.slice(use.pos, pos) + text.slice(end);
  }
  const found =
    /(?:, |^)((?:import .*? and )*)declare(?: below (\S+))?: (.*;)$/m.exec(message) ??
    /()()(\/\*\* @impl \*\/ const .*?;)(?: \(first (.*?)\))?/.exec(message);
  if (!found) return undefined;
  const [, before, below, declared, first = ""] = found;
  const place = below ? declaring(below).end : use.pos;
  let made = `${text.slice(0, place)}\n${declared}\n${text.slice(place)}`;
  for (const how of (before + first).split(" and ").filter(Boolean)) {
    const [, name] = /^import (\S+) without `type`$/.exec(how) ?? [];
    made = name
      ? made.replace(`import type { ${name} }`, `import { ${name} }`)
      : `${how};\n${made}`;
  }
  return made;
}

/** The first message of `output` about each file, with its line. */
function messagesIn(output: string): Map<string, { line: number; text: string }> {
  const all = new Map<string, { line: number; text: string }>();
  for (const part of output.split(/^(?=\S+\.ts[(:]\d+)/m)) {
    const [, file, line] = /^(\S+\.ts)[(:](\d+)/.exec(part) ?? [];
    const text = part.replace(/^ {2}(?:= )?/gm, "");
    const name = file && path.basename(file);
    if (name && !all.has(name)) all.set(name, { line: Number(line), text });
  }
  return all;
}

/** The packages of this repo that are `names`, as if no other were installed. */
function onlyPackages(...names: string[]): string {
  const root = tempFolder("only");
  for (const name of names) {
    const target = fs.realpathSync(path.join(repoRoot, "node_modules", name));
    fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
    fs.symlinkSync(target, path.join(root, "node_modules", name), "junction");
  }
  return root;
}

const TABLES = [
  ["", { programs: PROGRAMS, folder: () => projectFolder("lines"), options: {} }],
  [
    ", with only typesugar installed",
    {
      programs: WITH_ONLY_TYPESUGAR,
      folder: () => onlyPackages("typesugar"),
      options: { types: [] },
    },
  ],
] as const;

describe.skipIf(!hasBuild).each(TABLES)(
  "a line that a message gives, put in as it says%s",
  (_, table) => {
    const { programs, folder, options } = table;
    const project = cliProjects(folder());
    const names = Object.keys(programs);
    const fileOf = (name: string): string => `p${names.indexOf(name)}.ts`;
    const settings = { files: names.map(fileOf), pkg: UNGUARDED, options };
    let said: Map<string, { line: number; text: string }>;
    let left: Map<string, { line: number; text: string }>[];
    let results: Record<string, unknown>;

    beforeAll(async () => {
      const asIs = Object.fromEntries(names.map((name) => [fileOf(name), programs[name].text]));
      const before = project("before", { ...MODULES, ...asIs }, settings);
      said = messagesIn((await before.cli("check")).output);
      const taken = Object.entries(asIs).map(([file, text]): [string, string] => {
        const { line, text: message } = said.get(file) ?? { line: 1, text: "" };
        return [file, followed(file, text, line, message) ?? text];
      });
      const after = project("after", { ...MODULES, ...Object.fromEntries(taken) }, settings);
      const runs = [["check"], ["check", "--strict"], ["build"]].map((args) => after.cli(...args));
      left = (await Promise.all(runs)).map(({ output }) => messagesIn(output));
      // One process for all: a program that throws gives its error.
      const run = `const results = {};
for (const file of ${JSON.stringify(settings.files)}) {
  const module = "./" + file.replace(".ts", ".js");
  results[file] = await import(module).then((m) => m.result, (error) => String(error));
}
console.log(JSON.stringify(results));`;
      fs.writeFileSync(path.join(after.dir, "out", "ambient.js"), AMBIENT_JS);
      fs.writeFileSync(path.join(after.dir, "out", "run.js"), run);
      results = after.run("run.js") as Record<string, unknown>;
    }, 2 * CLI_TIMEOUT);

    it.each(names.filter((name) => !programs[name].hasNoLine))("%s", (name) => {
      const { says, result } = programs[name];
      const file = fileOf(name);
      expect(said.get(file)?.text ?? "").toContain(says);
      expect(left.map((of) => of.get(file)?.text)).toEqual([undefined, undefined, undefined]);
      expect(results[file]).toEqual(result);
    });

    it.each(names.filter((name) => programs[name].hasNoLine))("no line: %s", (name) => {
      const { says, result } = programs[name];
      const file = fileOf(name);
      const text = said.get(file)?.text ?? "";
      expect(text).toContain(says);
      expect(text).not.toMatch(/declare\b.*:|@impl \*\/ const .*;/);
      expect(results[file]).toEqual(result);
    });
  }
);
