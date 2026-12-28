// remove-in 1.0.0: this file, with TS9805
/**
 * A `Monoid<P>` where a `Semigroup<P>` is asked for: nothing uses it, and the messages say that it
 * is there (PEP-073's Wave 5 will use it).
 */
import { describe, expect, it } from "vitest";
import {
  CLI_TIMEOUT,
  cliProjects,
  hasBuild,
  linkPackagesWith7,
  tempFolder,
} from "./cli-project.js";
import { saidIn } from "./external-types-harness.js";

/** With the operators of `Eq` and of `Ord`. */
const OPS = `import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";
import type { Eq, Ord } from "typesugar";
`;
const VERSION = `interface Version { major: number; build: number }
declare const v: Version, w: Version;
`;
const ORD_BODY = `{
  compare: (a, b) => (a.major < b.major ? -1 : 1),
  equals: (a, b) => a.major === b.major,
  notEquals: (a, b) => a.major !== b.major,
  lessThan: (a, b) => a.major < b.major,
  lessThanOrEqual: (a, b) => a.major <= b.major,
  greaterThan: (a, b) => a.major > b.major,
  greaterThanOrEqual: (a, b) => a.major >= b.major,
}`;
const ord = (name: string, type = "Version"): string =>
  `/** @impl */ export const ${name}: Ord<${type}> = ${ORD_BODY};\n`;
const EQ_BODY = `{ equals: () => true, notEquals: () => false }`;

const HEAD = `import { derived, implicit, summon, type Monoid, type Semigroup } from "typesugar";
interface P { a: number }
`;
const MAX_P = `/** @impl */ const maxP: Monoid<P> = { empty: () => ({ a: 0 }), combine: (x) => x };\n`;
const IS_MAX_P = "`maxP` is a `Monoid<P>`, which extends `Semigroup<P>`. To use it here, declare: ";
const SEMIGROUP_P = "/** @impl */ const semigroupP: Semigroup<P> = maxP;";

const said = (text: string, more: Record<string, string> = {}): string =>
  saidIn({ "main.ts": text, ...more }).join("\n");

describe("summon, implicit() and a derive name it", () => {
  it.each([
    ["summon", "export const s = [summon<Semigroup<P>>()];"],
    [
      "implicit()",
      `const add = (x: P, S: Semigroup<P> = implicit()): P => S.combine(x, x);
export const s = add({ a: 1 });`,
    ],
  ])("TS9009, %s", (_name, use) => {
    const text = said(`${HEAD}${MAX_P}${use}`);
    expect(text).toContain("TS9009");
    expect(text).toContain(IS_MAX_P + SEMIGROUP_P);
    expect(said(`${HEAD}${MAX_P}${SEMIGROUP_P}\n${use}`)).toBe("");
  });

  it("TS9001, where nothing can be derived", () => {
    const text = said(`import { summon, type Monoid, type Semigroup } from "typesugar";
interface F { run: () => void }
/** @impl */ const runs: Monoid<F> = { empty: () => ({ run() {} }), combine: (a) => a };
export const s = summon<Semigroup<F>>();`);
    expect(text).toContain("TS9001");
    expect(text).toContain("`runs` is a `Monoid<F>`, which extends `Semigroup<F>`");
    expect(text).toContain("/** @impl */ const semigroupF: Semigroup<F> = runs;");
  });

  it("TS9106, for a field", () => {
    const text = said(`import type { Eq, Ord } from "typesugar";
class Version { #build = 0; constructor(public major: number) {} }
${ord("ordVersion")}/** @derive(Eq) */ export interface App { version: Version }`);
    expect(text).toContain("TS9106");
    expect(text).toContain("`ordVersion` is an `Ord<Version>`, which extends `Eq<Version>`");
    expect(text).toContain("/** @impl */ const eqVersion: Eq<Version> = ordVersion;");
  });

  const UNTAGGED = `const eqVersion: Eq<Version> = { equals: () => true, notEquals: () => false };
`;
  it.each([
    ["summon", "export const s = summon<Eq<Version>>();"],
    [
      "implicit()",
      `const same = (x: Version, E: Eq<Version> = implicit()): boolean => E.equals(x, x);
export const s = same(new Version(1));`,
    ],
    ["a derive", "/** @derive(Eq) */ export interface App { version: Version }"],
  ])("one of the typeclass itself that only lacks a tag comes first, %s", (_name, use) => {
    const text = said(`import { implicit, summon, type Eq, type Ord } from "typesugar";
void [implicit, summon];
class Version { #build = 0; constructor(public major: number) {} }
${UNTAGGED}${ord("ordVersion")}${use}`);
    expect(text).toContain("eqVersion");
    expect(text).not.toContain("which extends");
  });

  it.each([
    ["summon", "TS9001", "export const s = summon<Eq<Version>>();"],
    ["a derive", "TS9106", "/** @derive(Eq) */ export interface App { version: Version }"],
    [
      "what an instance needs",
      "TS9001",
      `import { eqSet } from "@typesugar/std";
void eqSet;
export const s = summon<Eq<Set<Version>>>();`,
    ],
  ])("so does one that the file can import, %s", (_name, code, use) => {
    const text = (more: Record<string, string>): string =>
      said(
        `import { summon, type Eq, type Ord } from "typesugar";
import { Version } from "./version.js";
void summon;
${ord("ordVersion")}${use}`,
        {
          "version.ts": `export class Version { #build = 0; constructor(public major: number) {} }`,
          ...more,
        }
      );
    expect(text({})).toContain(code);
    expect(text({})).toContain("`ordVersion` is an `Ord<Version>`, which extends `Eq<Version>`");
    const eqs = `import type { Eq } from "typesugar";
import type { Version } from "./version.js";
/** @impl */ export const eqVersion: Eq<Version> = ${EQ_BODY};`;
    const importable = text({ "eqs.ts": eqs });
    expect(importable).toContain(code);
    expect(importable).toContain('import { eqVersion } from "./eqs.js"');
    expect(importable).not.toContain("which extends");
  });

  it("for a typeclass that has no derive, and after an untagged one", () => {
    const main = (own: string): string =>
      said(`import { implicit } from "typesugar";
/** @typeclass */ interface Name<A> { name(a: A): string }
/** @typeclass */ interface Label<A> extends Name<A> { label(a: A): string }
interface F { n: number }
/** @impl */ const labelF: Label<F> = { name: () => "", label: () => "" };
${own}const name = (f: F, N: Name<F> = implicit()): string => N.name(f);
export const s = name({ n: 1 });`);
    const text = main("");
    expect(text).toContain("TS9001");
    expect(text).toContain("`labelF` is a `Label<F>`, which extends `Name<F>`");
    expect(text).toContain("/** @impl */ const nameF: Name<F> = labelF;");
    const untagged = main(`const nameF: Name<F> = { name: () => "" };\n`);
    expect(untagged).toContain("nameF");
    expect(untagged).toContain("no @impl tag");
    expect(untagged).not.toContain("which extends");
  });

  it("nothing where the typeclass has an instance of its own", () => {
    const text = said(`${HEAD}${MAX_P}
/** @impl */ const own: Semigroup<P> = { combine: (x) => x };
export const s = summon<Semigroup<P>>();`);
    expect(text).toBe("");
  });
});

describe("by the declarations", () => {
  const eqish = (heritage: string): string => `import { summon, type Eq } from "typesugar";
/** @typeclass */ interface Near<A>${heritage} { near(a: A, b: A): boolean }
interface F { run: () => void }
/** @impl */ const nearF: Near<F> = { near: () => true, equals: () => true, notEquals: () => false };
export const s = summon<Eq<F>>();`;

  it("a project's typeclass that extends std's counts, one that has only the methods doesn't", () => {
    expect(said(eqish(" extends Eq<A>"))).toContain(
      "`nearF` is a `Near<F>`, which extends `Eq<F>`"
    );
    const own = said(
      eqish("").replace(
        "near(a",
        "equals(a: A, b: A): boolean; notEquals(a: A, b: A): boolean; near(a"
      )
    );
    expect(own).toContain("TS9001");
    expect(own).not.toContain("nearF");
  });

  it("one that extends another type of the name doesn't", () => {
    const text = said(`import { summon, type Eq as StdEq } from "typesugar";
/** @typeclass */ interface Eq<A> { equals(a: A, b: A): boolean }
/** @typeclass */ interface Near<A> extends Eq<A> { near(a: A, b: A): boolean }
interface F { run: () => void }
/** @impl */ const nearF: Near<F> = { near: () => true, equals: () => true };
export const s = summon<StdEq<F>>();`);
    expect(text).toContain("TS9001");
    expect(text).not.toContain("nearF");
  });

  it("one that extends it for another type doesn't", () => {
    const text = said(`import { summon, type Eq } from "typesugar";
/** @typeclass */ interface Keys<A> extends Eq<A[]> { key(a: A): string }
interface F { run: () => void }
/** @impl */ const keysF: Keys<F> = { key: () => "", equals: () => true, notEquals: () => false };
export const s = summon<Eq<F>>();`);
    expect(text).toContain("TS9001");
    expect(text).not.toContain("keysF");
  });

  it("nor does one for two types", () => {
    const text = said(`import { summon, type Eq } from "typesugar";
/** @typeclass */ interface Conv<A, B> extends Eq<A> { conv(a: A): B }
interface F { run: () => void }
/** @impl */ const convF: Conv<F, string> = { conv: () => "", equals: () => true, notEquals: () => false };
export const s = summon<Eq<F>>();`);
    expect(text).toContain("TS9001");
    expect(text).not.toContain("convF");
  });

  it("nor one for one of the two types that are asked for", () => {
    const text = said(`import { summon } from "typesugar";
/** @typeclass */ interface Conv<A, B> { conv(a: A): B }
/** @typeclass */ interface Text<A> extends Conv<A, string> { text(a: A): string }
interface F { run: () => void }
/** @impl */ const textF: Text<F> = { conv: () => "", text: () => "" };
export const s = summon<Conv<F, number>>();`);
    expect(text).toContain("TS9001");
    expect(text).not.toContain("textF");
  });

  it("nor an instance that the file imports in no way", () => {
    const files = {
      "f.ts": "export interface F { run: () => void }",
      "near.ts": `import type { Eq } from "typesugar";
import type { F } from "./f.js";
/** @typeclass */ export interface Near<A> extends Eq<A> { near(a: A, b: A): boolean }
/** @impl */ export const nearF: Near<F> = { near: () => true, equals: () => true, notEquals: () => false };`,
    };
    const main = (imports: string): string =>
      said(
        `import { summon, type Eq } from "typesugar";
import type { F } from "./f.js";
${imports}export const s = summon<Eq<F>>();`,
        files
      );
    expect(main("")).toContain("TS9001");
    expect(main("")).not.toContain("nearF");
    expect(main('import "./near.js";\n')).toContain("`nearF` is a `Near<F>`");
  });

  it("through a typeclass between them", () => {
    const text = said(`import { summon, type Semigroup } from "typesugar";
import type { Group } from "@typesugar/std";
interface F { run: () => void }
/** @impl */ const groupF: Group<F> = { empty: () => ({ run() {} }), combine: (a) => a, invert: (a) => a };
export const s = summon<Semigroup<F>>();`);
    expect(text).toContain("`groupF` is a `Group<F>`, which extends `Semigroup<F>`");
  });

  it("two: the file's own before an imported one, and both if they are equally near", () => {
    const lib = `import type { Ord } from "typesugar";
export interface Version { major: number; build: number }
${ord("libOrd")}`;
    const main = (own: string): string =>
      said(
        `import { summon, type Eq, type Ord } from "typesugar";
import { libOrd, type Version } from "./lib.js";
void libOrd;
${own}export const s = [summon<Eq<Version>>()];`,
        { "lib.ts": lib }
      );
    expect(main("")).toContain("`libOrd` is an `Ord<Version>`");
    const near = main(ord("ownOrd"));
    expect(near).toContain("`ownOrd` is an `Ord<Version>`");
    expect(near).not.toContain("libOrd");
    const both = main(ord("ownOrd") + ord("otherOrd"));
    expect(both).toContain("`ownOrd` is an");
    expect(both).toContain("`otherOrd` is an");
  });
});

describe("TS9805: an operator that stays JavaScript's", () => {
  const eqVersion = "/** @impl */ const eqVersion: Eq<Version> = ordVersion;";
  const main = (use: string, own = ord("ordVersion")): string =>
    said(`${OPS}${VERSION}${own}export const is = ${use};`);

  it.each([["==="], ["!=="], ["=="], ["!="]])("%s compares references", (op) => {
    const text = main(`v ${op} w`);
    expect(text).toContain("TS9805");
    expect(text).toContain(`This ${op} compares references: no instance for \`Eq<Version>\``);
    expect(text).toContain(`which extends \`Eq<Version>\`. To use it here, declare: ${eqVersion}`);
    expect(text).toContain(`${op.startsWith("!") ? "!" : ""}Object.is(v, w)`);
  });

  it("once, where two typeclasses have the operator", () => {
    const text = said(`import "@typesugar/std/syntax/eq/ops";
import type { Ord } from "typesugar";
/** @typeclass */ interface Same<A> {
  /** @op === */
  same(a: A, b: A): boolean;
}
/** @typeclass */ interface Twin<A> extends Same<A> { twin(a: A): A }
/** @impl */ const twinVersion: Twin<Version> = { same: () => true, twin: (a) => a };
${VERSION}${ord("ordVersion")}export const is = v === w;`);
    expect(text.match(/TS9805/g)).toHaveLength(1);
  });

  it.each(["v === w", "~v"])("not where an import would do (TS9804): %s", (use) => {
    const eqs = `import type { Eq } from "typesugar";
/** @typeclass */ export interface Size<A> {
  /** @op ~ */
  size(a: A): number;
}
export interface Version { major: number; build: number }
/** @impl */ export const eqVersion: Eq<Version> = ${EQ_BODY};
/** @impl */ export const sizeVersion: Size<Version> = { size: () => 1 };`;
    const text = said(
      `import { eqVersion, sizeVersion, type Version } from "./eqs.js";
/** @typeclass */ interface Same<A> {
  /** @op === */
  same(a: A, b: A): boolean;
  /** @op ~ */
  turn(a: A): A;
}
/** @typeclass */ interface Twin<A> extends Same<A> { twin(a: A): A }
/** @impl */ const twinVersion: Twin<Version> = { same: () => true, turn: (a) => a, twin: (a) => a };
void [eqVersion, sizeVersion];
declare const v: Version, w: Version;
export const is = ${use};`,
      { "eqs.ts": eqs }
    );
    expect(text).toContain("TS9804");
    expect(text).not.toContain("TS9805");
  });

  it("not another operator of the typeclass that has the instance", () => {
    expect(main("v <= w")).toBe("");
  });

  it("any operator of any typeclass, also a unary one", () => {
    const text = said(`/** @typeclass */ interface Neg<A> {
  /** @op - */
  neg(a: A): A;
}
/** @typeclass */ interface Ring<A> extends Neg<A> { zero(): A }
interface S { n: number }
/** @impl */ const ringS: Ring<S> = { neg: (a) => ({ n: -a.n }), zero: () => ({ n: 0 }) };
declare const s: S;
export const is = -s;`);
    expect(text).toContain("TS9805");
    expect(text).toContain("This - stays JavaScript's: no instance for `Neg<S>`");
    expect(text).toContain("`ringS` is a `Ring<S>`, which extends `Neg<S>`");
  });

  it.each([
    ["with the instance it asks for", `v === w`, `${ord("ordVersion")}${eqVersion}`],
    ["for Object.is", "Object.is(v, w)", ord("ordVersion")],
    ["with no instance at all", "v === w", ""],
    ["for null", "v === null", ord("ordVersion")],
    ["for a primitive", "v.major === w.major", ord("ordVersion")],
    ["for another type", "other === other", `${ord("ordVersion")}declare const other: Date;\n`],
  ])("quiet %s", (_name, use, own) => {
    expect(main(use, own)).not.toContain("TS9805");
  });

  it("quiet in a file without the operators of Eq, or that opts out", () => {
    const ords = OPS.replace(/.*eq\/ops.*\n/, "");
    const rest = `${VERSION}${ord("ordVersion")}export const is = v === w;`;
    expect(said(ords + rest)).toBe("");
    expect(said(`"use no typesugar operators";\n${OPS}${rest}`)).toBe("");
    expect(said(`${OPS}${rest} // @ts-no-typesugar operators`)).toBe("");
  });

  it("quiet inside the instance itself, which would call itself", () => {
    const own = ord("ordVersion").replace("a.major === b.major", "a === b || a.major === b.major");
    expect(main("1", own)).toBe("");
  });

  it("quiet for a brand, whose operators an Eq<string> could serve", () => {
    const text = said(`${OPS}import { eqString } from "@typesugar/std";
void eqString;
type Id = string & { readonly __id: "id" };
declare const i: Id, j: Id;
/** @impl */ const ordId: Ord<Id> = {} as Ord<Id>;
export const is = i === j;`);
    expect(text).not.toContain("TS9805");
  });

  it("quiet where the other operand isn't one that the method takes", () => {
    const text = main("v === part", `${ord("ordVersion")}declare const part: { major: number };\n`);
    expect(text).not.toContain("TS9805");
  });
});

describe.skipIf(!hasBuild).concurrent("the built CLI", () => {
  const files = {
    "main.ts": `import "typesugar/required";
import { summon, type Monoid, type Semigroup } from "typesugar";
${OPS}interface P { a: number }
${MAX_P}export const s = [summon<Semigroup<P>>()];
interface Version { major: number; build: number }
${ord("ordVersion")}const [v, w]: Version[] = [{ major: 1, build: 1 }, { major: 1, build: 2 }];
export const is = v === w;
console.log(JSON.stringify([s[0].combine({ a: 1 }, { a: 2 }), is]));
`,
  };
  const project = cliProjects();
  const with7 = tempFolder("extending-7");
  linkPackagesWith7(with7);
  const checkers = [
    { name: "TypeScript 6", make: project, checker: "built-in" },
    { name: "the project's 7.1", make: cliProjects(with7), checker: "project" },
  ];

  it.each(checkers)(
    "check with $name",
    async ({ make, checker }) => {
      const dir = make(checker, files, { pkg: { typesugar: { checker } } });
      const { output, failed } = await dir.cli("check");
      expect(failed).toBe(false);
      expect(output).not.toContain("TS9706");
      expect(output).toContain(IS_MAX_P + SEMIGROUP_P);
      expect(output).toContain("This === compares references: no instance for `Eq<Version>`");
    },
    CLI_TIMEOUT
  );

  it(
    "not one that only the package of its typeclass has, which another file brings in",
    async () => {
      const near = `import type { Eq } from "typesugar";
/** @typeclass */ export interface Near<A> extends Eq<A> { near(a: A, b: A): boolean }
/** @impl */ export declare const nearRegExp: Near<RegExp>;
`;
      const main = (imports: string): string => `import "typesugar/required";
import { summon, type Eq } from "typesugar";
${imports}export const s = summon<Eq<RegExp>>();
`;
      const dir = project(
        "package",
        {
          "main.ts": main(""),
          "beside.ts": main('import "near";\n'),
          "node_modules/near/package.json": JSON.stringify({ name: "near", types: "index.d.ts" }),
          "node_modules/near/index.d.ts": near,
        },
        { files: ["main.ts", "beside.ts"] }
      );
      const { output } = await dir.cli("check");
      const [beside, own] = ["beside", "main"].map((file) =>
        output
          .split(/^(?=\S*\.ts\()/m)
          .filter((said) => said.includes(`${file}.ts(`))
          .join("")
      );
      expect(beside).toContain("`nearRegExp` is a `Near<RegExp>`");
      expect(own).toContain("TS9001");
      expect(own).not.toContain("nearRegExp");
    },
    CLI_TIMEOUT
  );

  it(
    "fix leaves the choice to you",
    async () => {
      const dir = project("fix", files);
      const { output } = await dir.cli("fix", "--dry-run", "--code", "TS9009");
      expect(output).toContain("Nothing to fix automatically");
      expect(output).toContain("fix to review: Declare semigroupP");
    },
    CLI_TIMEOUT
  );

  const TYPES = `export interface Inner { n: number }
export interface Outer { box: Box<Inner> }
export class Box<A> { #x = 0; constructor(public value: A) {} }
`;
  const use = (code: string, type: string) => (isThere: boolean) => `import "typesugar/required";
import { derived, summon, type Eq, type Ord } from "typesugar";
import { Box, type Inner, type Outer } from "./types.js";
void [derived, summon, Box];
/** @impl */ function eqBox<A>(e: Eq<A>): Eq<Box<A>> {
  return { equals: (a, b) => e.equals(a.value, b.value), notEquals: (a, b) => !e.equals(a.value, b.value) };
}
void eqBox;
${isThere ? `/** @impl */ export const there: Ord<${type}> = {} as Ord<${type}>;\n` : ""}${code}
`;

  it.each([
    ["TS9001", "what an instance needs", "Inner", "export const s = summon<Eq<Box<Inner>>>();"],
    ["TS9001", "what is summoned", "Outer", "export const s = summon<Eq<Outer>>();"],
    ["TS9106", "a field", "Inner", "/** @derive(Eq) */ export interface App { box: Box<Inner> }"],
  ])(
    "fix leaves the choice to you for %s, %s",
    async (code, name, type, text) => {
      const main = use(text, type);
      const fixes = [true, false].map(async (isThere) => {
        const files = { "main.ts": main(isThere), "types.ts": TYPES };
        const dir = project(`${name}-${isThere}`.replaceAll(" ", "-"), files);
        return (await dir.cli("fix", "--dry-run", "--code", code)).output;
      });
      const [there, not] = await Promise.all(fixes);
      expect(there).toContain(`\`there\` is an \`Ord<${type}>\``);
      expect(there).toContain("fix to review: Add @derive(Eq) to Inner");
      expect(not).toContain(`${code} Add @derive(Eq) to Inner`);
    },
    CLI_TIMEOUT
  );
});
