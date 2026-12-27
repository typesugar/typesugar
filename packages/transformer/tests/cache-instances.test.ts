/**
 * An edit that changes which instance a use gets, or what is said of it, reaches a kept result
 * (PEP-073 and PEP-075). For each place that the lookup of instances reads from: expand with a
 * cache, edit, expand again with the cache and without.
 */

import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { createPipeline } from "../src/pipeline.js";
import { projectFolder } from "./cli-project.js";
import { ALWAYS_EQUAL as SAME } from "./external-types-harness.js";

const root = projectFolder("instances");

type Texts = Record<string, string | object | undefined>;

interface Case {
  readonly files: Texts;
  /** The packages of the project that are links to these folders. */
  readonly links?: Record<string, string>;
  /** `undefined` deletes the file. */
  readonly edit: Texts;
  /** What the code or the messages have, and no longer have after the edit; and the other way round. */
  readonly before?: string;
  readonly after?: string;
  /** What they have before and after. */
  readonly always?: string;
}

let count = 0;
function run({ files, links = {}, edit, before, after, always }: Case, onDisk: boolean): void {
  const dir = path.join(root, `p${count++}`, "app");
  const write = (texts: Texts): void => {
    for (const [file, text] of Object.entries(texts)) {
      const to = path.join(dir, file);
      if (text === undefined) {
        fs.rmSync(to);
        continue;
      }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, typeof text === "string" ? text : JSON.stringify(text));
    }
  };
  write({
    "package.json": { name: "app", type: "module", private: true },
    "tsconfig.json": {
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        strict: true,
        skipLibCheck: true,
        types: [],
      },
      include: ["src"],
    },
    ...files,
  });
  for (const [link, to] of Object.entries(links)) {
    fs.mkdirSync(path.dirname(path.join(dir, link)), { recursive: true });
    fs.symlinkSync(path.join(dir, to), path.join(dir, link));
  }
  const open = (diskCache: string | false) =>
    createPipeline(path.join(dir, "tsconfig.json"), { diskCache });
  const cache = onDisk ? path.join(dir, ".cache") : false;
  let kept = open(cache);
  const expand = (pipeline = kept): string => {
    const { code, diagnostics } = pipeline.transform(path.join(dir, "src/main.ts"));
    return [code, ...diagnostics.map((d) => `${d.severity} ${d.code}: ${d.message}`)].join("\n");
  };
  const expandAgain = (): string => {
    if (onDisk) {
      kept.cleanup();
      kept = open(cache);
    }
    return expand();
  };
  const first = expand();
  if (before) expect(first).toContain(before);
  if (always) expect(first).toContain(always);
  if (after) expect(first).not.toContain(after);
  expect(expandAgain()).toBe(first);
  const { diskCache } = kept as unknown as { diskCache: { stats: { hits: number } } | null };
  expect(diskCache?.stats.hits).toBe(onDisk ? 1 : undefined);
  write(edit);
  // A host reports an edit of the project's own files, and a new file.
  for (const file of Object.keys(edit)) {
    if (!onDisk && (file.startsWith("src/") || !(file in files)))
      kept.invalidate(path.join(dir, file));
  }
  const again = expandAgain();
  kept.cleanup();
  const fresh = open(false);
  const now = expand(fresh);
  fresh.cleanup();
  if (after) expect(now).toContain(after);
  if (before) expect(now).not.toContain(before);
  if (always) expect(now).toContain(always);
  expect(again).toBe(now);
}

const EQ = `import type { Eq } from "@typesugar/std";\n`;
const summonOf = (type: string, imports = ""): string =>
  `import { summon } from "typesugar";\n${EQ}${imports}export const eq = summon<Eq<${type}>>();\n`;
const TAG = "/** @impl */ ";
const caseless = (tag: string): string =>
  `${EQ}${tag}export const caseless: Eq<string> = ${SAME};\n`;

/** A file that needs an `Eq` of an alias in another file, twice. */
const LABELS = `import { summon } from "typesugar";
${EQ}import type { Label } from "./label.js";
import "./by.js";
/** @derive(Eq) */ export interface Order { labels: Set<Label> }
export const asked = summon<Eq<Set<Label>>>();
`;
const BOXED = 'import type { Box } from "./box.js";\nexport type Label = Box<number>;\n';
const boxOf = (tag: string): string => `${EQ}export interface Box<T> { value: T }
${tag}export function eqBox<A>(E: Eq<A>): Eq<Box<A>> { return null!; }
`;

/** A linked package with a typeclass in `lib/tc`, whose own module is `lib`. */
const LIB: Texts = {
  "../lib/package.json": {
    name: "lib",
    type: "module",
    exports: { ".": "./index.ts", "./tc": "./tc.ts", "./types": "./types.ts" },
  },
  "../lib/tc.ts": "/** @typeclass */ export interface Label<A> { of(): string }\n",
};
/** The same installed, with an instance in its own module. */
const TAGS: Texts = {
  "node_modules/tags/package.json": {
    name: "tags",
    version: "1.0.0",
    type: "module",
    exports: { ".": { types: "./index.d.ts" }, "./tc": { types: "./tc.d.ts" } },
  },
  "node_modules/tags/tc.d.ts": "/** @typeclass */ export interface Label<A> { of(): string }\n",
  "node_modules/tags/index.d.ts": `${TAG}export declare const plain: import("./tc.js").Label<string>;\n`,
};
const LINK = { "node_modules/lib": "../lib" };
const label = (name: string, tag = TAG): string =>
  `${tag}export const ${name}: import("./tc.js").Label<string> = { of: () => "" };\n`;
const LISTS = `import type { Label } from "./tc.js";
${TAG}export function list<A>(A: Label<A>): Label<A[]> { return null!; }
${label("plain")}`;
const NEAR = LISTS.replaceAll("./tc.js", "lib/tc");
const LINES = `import type { Label } from "./tc.js";
${TAG}export const lines: Label<string[]> = null!;
`;
const LABEL = `import { summon } from "typesugar";
import type { Label } from "lib/tc";
export const i = summon<Label<string>>();
`;

/** An installed package with a `show` of its own for numbers, which only another file imports. */
const PRETTY: Texts = {
  "src/other.ts": 'export { other } from "pretty";\n',
  "node_modules/pretty/package.json": { name: "pretty", version: "1.0.0", types: "index.d.ts" },
  "node_modules/pretty/index.d.ts": `/** @typeclass */ export interface Pretty<A> { show(a: A): string }
${TAG}export declare const prettyNumber: Pretty<number>;
export declare const other: number;
`,
};
const extendOf = (from: string, imports = ""): string =>
  `import { extend } from "${from}";\n${imports}export const l = extend(5).show();\n`;

/** Functions for `METHOD` to call as methods. */
const OPS: Texts = {
  "src/ops.ts": `import { implicit } from "typesugar";
import type { Label } from "lib/tc";
${EQ}export const same = <A,>(self: A, other: A, E: Eq<A> = implicit()): boolean => E.equals(self, other);
export const label = <A,>(self: A, L: Label<A> = implicit()): string => L.of();
`,
};
const METHOD = `import "typesugar/required";
import { label, same } from "./ops.js";
import "./by.js";
void [label, same];
`;

/** How a module can pass on what `deep.ts` has: `one`, and `two` or `three`. */
const PASSED_ON: Record<string, Texts> = {
  "`export { x } from`": { "src/by.ts": 'export { one, two } from "./deep.js";\n' },
  "`export { x as y } from`": {
    "src/by.ts": 'export { a as one, b as two } from "./deep.js";\n',
  },
  "`export { default as x } from`": {
    "src/by.ts": 'export { default as one, two } from "./deep.js";\n',
  },
  "`import { x }` and `export { x }`": {
    "src/by.ts": 'import { one, two } from "./deep.js";\nexport { one, two };\n',
  },
  "two re-exports": {
    "src/by.ts": 'export { c as one, d as two } from "./then.js";\n',
    "src/then.ts": 'export { a as c, b as d } from "./deep.js";\n',
  },
  "a re-export of what a module imports": {
    "src/by.ts": 'export { c as one, d as two } from "./then.js";\n',
    "src/then.ts": 'import { a as c, b as d } from "./deep.js";\nexport { c, d };\n',
  },
};
/** `deep.ts`, with the tag on the instance that `by.ts` calls `one`, or on `two`, or on none. */
const deep = (passed: Texts, tagged: string): string => {
  const uses = (name: string): boolean => Object.values(passed).join().includes(name);
  const declared = (name: string, called: string): string =>
    `${tagged === called ? TAG : ""}export const ${name}: Eq<string> = ${SAME};\n`;
  if (uses("default")) {
    const one = `${tagged === "one" ? TAG : ""}const own: Eq<string> = ${SAME};\n`;
    return `${EQ}${one}export default own;\n${declared("two", "two")}`;
  }
  const [one, two] = uses("a as") ? ["a", "b"] : ["one", "two"];
  return EQ + declared(one, "one") + declared(two, "two");
};
const behind = (passed: Texts, edited: string | undefined, after: string): Case => ({
  files: {
    "src/main.ts": summonOf("string", 'import "./by.js";\n'),
    ...passed,
    "src/deep.ts": deep(passed, "one"),
  },
  edit: { "src/deep.ts": edited },
  before: "eq = one",
  after,
});

const CASES: Record<string, Case> = {
  // A module that the file imports names another, which is what changes. A program made from the
  // last one keeps the first, with its nodes and symbols.
  ...Object.fromEntries(
    Object.entries(PASSED_ON).flatMap(([how, passed]) => [
      [
        `an instance behind ${how} loses its tag`,
        behind(passed, deep(passed, "none"), "eq = eqString"),
      ],
      [
        `behind ${how}, another instance has the tag now`,
        behind(passed, deep(passed, "two"), "eq = two"),
      ],
      [`the module behind ${how} is removed`, behind(passed, undefined, "eq = eqString")],
    ])
  ),
  "a base of the typeclass, in another file, starts to give its type back": {
    files: {
      "src/main.ts": `import { summon } from "typesugar";
import type { Label } from "./tc.js";
import "./by.js";
export const i = summon<Label<"a">>();
`,
      "src/tc.ts": `import type { Base } from "./base.js";
/** @typeclass */ export interface Label<A> extends Base<A> { of(a: A): string }
`,
      "src/base.ts": "export interface Base<A> { on(a: A): void }\n",
      "src/by.ts": `import type { Label } from "./tc.js";
${TAG}export const plain: Label<string> = null!;
`,
    },
    edit: { "src/base.ts": "export interface Base<A> { make(): A }\n" },
    before: "i = plain",
    after: "error 9001:",
  },
  "what a function calls is no longer typesugar's `implicit`, in a third file": {
    files: {
      "src/main.ts": `${EQ}import { given } from "./given.js";
export const ask = <A>(a: A, E: Eq<A> = given()) => E;
export const eq = ask("a");
`,
      "src/given.ts": `import { implicit } from "./by.js";
export function given<T>(value?: T): T {
  if (value) return value;
  return implicit<T>();
}
`,
      "src/by.ts": 'export { implicit } from "typesugar";\n',
    },
    edit: { "src/by.ts": "export const implicit = <T>(): T => null!;\n" },
    before: "implicit()",
  },
  "the file changes, and not the module whose tag names nothing": {
    files: {
      "src/main.ts": summonOf("string", 'import "./by.js";\n'),
      "src/by.ts": `/** @impl Gone<string> */ export const x = ${SAME};\n`,
    },
    edit: { "src/main.ts": `// More\n${summonOf("string", 'import "./by.js";\n')}` },
    always: "its @impl tag names 'Gone', which is not a type in scope there",
  },
  "another module changes, and not the file, nor the one whose tag names nothing": {
    files: {
      "src/main.ts": summonOf("string", 'import "./by.js";\nimport "./deep.js";\n'),
      "src/by.ts": `/** @impl Gone<string> */ export const x = ${SAME};\n`,
      "src/deep.ts": caseless(""),
    },
    edit: { "src/deep.ts": caseless(TAG) },
    before: "eq = eqString",
    after: "eq = caseless",
    always: "its @impl tag names 'Gone', which is not a type in scope there",
  },
  // Modules that the file imports.
  "a constant gets a tag, in a module that comes with a side-effect import": {
    files: {
      "src/main.ts": summonOf("string", 'import "./by.js";\n'),
      "src/by.ts": 'export * from "./deep.js";\n',
      "src/deep.ts": caseless(""),
    },
    edit: { "src/deep.ts": caseless(TAG) },
    before: "eq = eqString",
    after: "eq = caseless",
  },
  "a tagged constant is added to a file that had none": {
    files: {
      "src/main.ts": summonOf("string", 'import "./by.js";\n'),
      "src/by.ts": "export const other = 1;\n",
    },
    edit: { "src/by.ts": caseless(TAG) },
    before: "eq = eqString",
    after: "eq = caseless",
  },
  "a file is added that an import leads to": {
    files: {
      "src/main.ts": summonOf("string", 'import "./by.js";\n'),
      "src/by.ts": 'export * from "./deep.js";\n',
    },
    edit: { "src/deep.ts": caseless(TAG) },
    before: "eq = eqString",
    after: "eq = caseless",
  },
  // Modules that come with a type.
  "the type of a field of the type loses its companion": {
    files: {
      "src/main.ts": summonOf("Order", 'import type { Order } from "./order.js";\n'),
      "src/order.ts": `import type { Money } from "./money.js";
/** @derive(Eq) */ export interface Order { total: Money }
`,
      "src/money.ts": `${EQ}/** @derive(Eq) */ export interface Money { cents: number }\n`,
    },
    edit: { "src/money.ts": "export interface Money { cents: number }\n" },
    before: ".Eq.equals(a.total, b.total)",
    after: "error 9001:",
  },
  "a type argument's own companion comes": {
    files: {
      "src/main.ts": summonOf("Set<Money>", 'import type { Money } from "./money.js";\n'),
      "src/money.ts": "export interface Money { cents: number }\n",
    },
    edit: {
      "src/money.ts": `${EQ}/** @derive(Eq) */ export interface Money { cents: number }\n`,
    },
    before: "error 9001:",
    after: ".Eq))",
  },
  "the package of a type exports it under another name": {
    files: {
      ...LIB,
      "../lib/index.ts": 'export { Money } from "./types.js";\n',
      "../lib/types.ts": `${EQ}/** @derive(Eq) */ export class Money { cents = 0 }\n`,
      "src/main.ts": summonOf("Order", 'import type { Order } from "./order.js";\n'),
      "src/order.ts": `import type { Money } from "lib/types";
export interface Order { total: Set<Money> }
`,
      "src/other.ts": 'export * from "lib";\n',
    },
    links: LINK,
    edit: { "../lib/index.ts": 'export { Money as Cash } from "./types.js";\n' },
    before: "Money.Eq",
    after: "Cash.Eq",
  },
  "the type of a field is an alias in another file, which starts to bring a generic instance": {
    files: {
      "src/main.ts": LABELS,
      "src/label.ts": "export type Label = string;\n",
      "src/by.ts": "export const other = 1;\n",
    },
    edit: {
      "src/box.ts": boxOf(TAG),
      "src/label.ts": BOXED,
      "src/by.ts": 'export * from "./box.js";\n',
    },
    before: "eqSet(eqString)",
    after: "eqSet(eqBox(eqNumber))",
  },
  "that generic instance loses its tag": {
    files: {
      "src/main.ts": LABELS,
      "src/box.ts": boxOf(TAG),
      "src/label.ts": BOXED,
      "src/by.ts": 'export * from "./box.js";\n',
    },
    edit: { "src/box.ts": boxOf("") },
    before: "eqSet(eqBox(eqNumber))",
  },
  // The typeclass's package.
  "what a generic instance needs is another one now, in the typeclass's package": {
    files: {
      ...LIB,
      "../lib/index.ts": LISTS.replace(label("plain"), 'export * from "./text.js";\n'),
      "../lib/text.ts": label("plain"),
      "src/main.ts": LABEL.replace("Label<string>", "Label<string[]>"),
      "src/other.ts": 'export * from "lib";\n',
    },
    links: LINK,
    edit: { "../lib/text.ts": label("other") },
    before: "list(plain)",
    after: "list(other)",
  },
  "an instance in the typeclass's package gets a tag": {
    files: {
      ...LIB,
      "../lib/index.ts": 'export * from "./tc.js";\nexport * from "./text.js";\n',
      "../lib/text.ts": label("plain", ""),
      "src/main.ts": LABEL,
      "src/other.ts": 'export * from "lib";\n',
    },
    links: LINK,
    edit: { "../lib/text.ts": label("plain") },
    before: "error 9001:",
    after: "i = plain",
  },
  "another file starts to import the typeclass's package": {
    files: {
      ...LIB,
      "../lib/index.ts": label("plain"),
      "src/main.ts": LABEL,
      "src/other.ts": "export const z = 1;\n",
    },
    links: LINK,
    edit: { "src/other.ts": 'export * from "lib";\n' },
    before: "error 9001:",
    after: "i = plain",
  },
  "the only file that imports the typeclass's package stops": {
    files: {
      ...LIB,
      "../lib/index.ts": label("plain"),
      "src/main.ts": LABEL,
      "src/other.ts": 'export * from "lib";\n',
    },
    links: LINK,
    edit: { "src/other.ts": "export const z = 1;\n" },
    before: "i = plain",
    after: "error 9001:",
  },
  "the module of the typeclass's package is added": {
    files: { ...LIB, "src/main.ts": LABEL, "src/other.ts": 'export * from "lib";\n' },
    links: LINK,
    edit: { "../lib/index.ts": label("plain") },
    before: "error 9001:",
    after: "i = plain",
  },
  "the module of the typeclass's package is added, and has a better match": {
    files: {
      ...LIB,
      // Without an import of typesugar, whose `/instances` would be looked up as well.
      "src/main.ts": 'import { ask } from "./near.js";\nexport const i = ask();\n',
      "src/near.ts": `import { implicit } from "typesugar";
${NEAR}export const ask = (L: Label<string[]> = implicit()) => L;
`,
      "src/other.ts": 'export * from "lib";\n',
    },
    links: LINK,
    edit: { "../lib/index.ts": LINES },
    before: "list(plain))",
    after: "ask(lines)",
  },
  "another file starts to import the typeclass's package, which has a better match": {
    files: {
      ...LIB,
      "../lib/index.ts": LINES,
      "src/main.ts": LABEL.replace("Label<string>", "Label<string[]>") + 'import "./near.js";\n',
      "src/near.ts": NEAR,
      "src/other.ts": "export const z = 1;\n",
    },
    links: LINK,
    edit: { "src/other.ts": 'export * from "lib";\n' },
    before: "= list(plain))",
    after: "i = lines",
  },
  "a file is added that the typeclass's package exports": {
    files: {
      ...LIB,
      "../lib/index.ts": 'export * from "./text.js";\n',
      "src/main.ts": LABEL,
      "src/other.ts": 'export * from "lib";\n',
    },
    links: LINK,
    edit: { "../lib/text.ts": label("plain") },
    before: "error 9001:",
    after: "i = plain",
  },
  "an instance that `<package>/instances` passes on": {
    files: {
      ...LIB,
      "../lib/index.ts": label("plain"),
      "../facade/package.json": {
        name: "facade",
        type: "module",
        exports: { ".": "./index.ts", "./instances": "./instances.ts" },
      },
      "../facade/index.ts": 'export type { Label } from "lib/tc";\nimport "./instances.js";\n',
      "../facade/instances.ts": 'export * from "lib";\n',
      "src/main.ts": LABEL.replace("lib/tc", "facade"),
    },
    links: { "node_modules/facade": "../facade", "../facade/node_modules/lib": "../lib" },
    edit: { "../lib/index.ts": label("other") },
    before: "i = plain",
    after: "i = other",
  },
  // Installed packages.
  "a new version of a package, whose instance has a tag": {
    files: {
      "node_modules/boxes/package.json": { name: "boxes", version: "1.0.0", types: "index.d.ts" },
      "node_modules/boxes/index.d.ts": `${EQ}export declare const loose: Eq<string>;\n`,
      "src/main.ts": summonOf("string", 'import "boxes";\n'),
    },
    edit: {
      "node_modules/boxes/package.json": { name: "boxes", version: "1.1.0", types: "index.d.ts" },
      "node_modules/boxes/index.d.ts": `${EQ}${TAG}export declare const loose: Eq<string>;\n`,
    },
    before: "eq = eqString",
    after: "eq = loose",
  },
  "another file starts to import an installed package that has the typeclass": {
    files: {
      ...TAGS,
      "src/main.ts": LABEL.replace("lib/tc", "tags/tc"),
      "src/other.ts": "export const z = 1;\n",
    },
    edit: { "src/other.ts": 'export * from "tags";\n' },
    before: "error 9001:",
    after: "i = plain",
  },
  "the only file that imports it stops": {
    files: {
      ...TAGS,
      "src/main.ts": LABEL.replace("lib/tc", "tags/tc"),
      "src/other.ts": 'export * from "tags";\n',
    },
    edit: { "src/other.ts": "export const z = 1;\n" },
    before: "i = plain",
    after: "error 9001:",
  },
  // What 0.5 used, for TS9054.
  "a constant without a tag comes: TS9054": {
    files: {
      "src/main.ts": summonOf("string[]", 'import "./by.js";\n'),
      "src/by.ts": "export const other = 1;\n",
    },
    edit: { "src/by.ts": `${EQ}export const lines: Eq<string[]> = ${SAME};\n` },
    after: "warning 9054:",
  },
  "a constant without a tag goes: no TS9054": {
    files: {
      "src/main.ts": summonOf("string[]", 'import "./by.js";\n'),
      "src/by.ts": `${EQ}export const lines: Eq<string[]> = ${SAME};\n`,
    },
    edit: { "src/by.ts": "export const other = 1;\n" },
    before: "warning 9054:",
  },
  "a constant without a tag comes to the typeclass's package: TS9054": {
    files: {
      ...LIB,
      "../lib/index.ts": 'export * from "./text.js";\n',
      "../lib/text.ts": LISTS,
      "src/main.ts": LABEL.replace("Label<string>", "Label<string[]>"),
      "src/other.ts": 'export * from "lib";\n',
    },
    links: LINK,
    edit: { "../lib/text.ts": `${LISTS}export const words: Label<string[]> = null!;\n` },
    after: "warning 9054:",
  },
  // Calls that are written as a method, which the program has as calls of the function.
  "a constant gets a tag, for a call that is written as a method": {
    files: {
      ...OPS,
      "src/main.ts": `${METHOD}export const eq = "a".same("b");\n`,
      "src/by.ts": caseless(""),
    },
    edit: { "src/by.ts": caseless(TAG) },
    before: '"b", eqString)',
    after: '"b", caseless)',
  },
  "a constant without a tag comes, for a call that is written as a method: TS9054": {
    files: {
      ...OPS,
      "src/main.ts": `${METHOD}export const eq = ["a"].same(["b"]);\n`,
      "src/by.ts": "export const other = 1;\n",
    },
    edit: { "src/by.ts": `${EQ}export const lines: Eq<string[]> = ${SAME};\n` },
    after: "warning 9054:",
  },
  "another file starts to import the typeclass's package, for a call that is written as a method": {
    files: {
      ...LIB,
      ...OPS,
      "../lib/index.ts": label("plain"),
      "src/main.ts": `${METHOD}export const l = "a".label();\n`,
      "src/by.ts": "export const other = 1;\n",
      "src/other.ts": "export const z = 1;\n",
    },
    links: LINK,
    edit: { "src/other.ts": 'export * from "lib";\n' },
    before: "error 9001:",
    after: '"a", plain)',
  },
  // Methods of an instance, which ask the lookup of `summon`.
  "a constant gets a tag, for a method of an instance": {
    files: {
      "src/main.ts": `import "typesugar/required";
import "@typesugar/std/syntax/eq";
import { eqString } from "@typesugar/std";
import "./by.js";
void eqString;
export const eq = "a".equals("b");
`,
      "src/by.ts": `${EQ}export const other: Eq<Date> = ${SAME};\n`,
    },
    edit: { "src/by.ts": `${EQ}${TAG}export const only: Eq<"a"> = ${SAME};\n` },
    before: 'eqString.equals("a", "b")',
    after: "eq = true", // the body of `only.equals`
  },
  "the import that offers a method loses its tag": {
    files: {
      "src/main.ts": `import "typesugar/required";
import { sameBox, type Box } from "./by.js";
declare const box: Box;
export const eq = box.equals(box);
void sameBox;
`,
      "src/by.ts": `${EQ}export interface Box { n: number }
${TAG}export const sameBox: Eq<Box> = ${SAME};
`,
    },
    edit: {
      "src/by.ts": `${EQ}export interface Box { n: number }
export const sameBox: Eq<Box> = ${SAME};
`,
    },
    before: "const eq = true",
    after: "eq = box.equals(box)",
  },
  "the function that offers a method gets a tag": {
    files: {
      "src/main.ts": `import "typesugar/required";
import { sameBox, type Box } from "./by.js";
declare const box: Box<string>;
export const eq = box.equals(box);
void sameBox;
`,
      "src/by.ts": `${EQ}export interface Box<A> { a: A }
export function sameBox<A>(E: Eq<A>): Eq<Box<A>> { return { equals: (a, b) => E.equals(a.a, b.a), notEquals: () => false }; }
`,
    },
    edit: {
      "src/by.ts": `${EQ}export interface Box<A> { a: A }
${TAG}export function sameBox<A>(E: Eq<A>): Eq<Box<A>> { return { equals: (a, b) => E.equals(a.a, b.a), notEquals: () => false }; }
`,
    },
    before: "box.equals(box)",
    after: "sameBox(eqString)",
  },
  "another file starts to import the typeclass's package, for `extend(x).m()`": {
    files: {
      ...LIB,
      "../lib/index.ts": label("plain"),
      "src/main.ts": `import { extend } from "typesugar";
import type { Label } from "lib/tc";
export const l = extend("a").of();
export type L = Label<string>;
`,
      "src/other.ts": "export const z = 1;\n",
    },
    links: LINK,
    edit: { "src/other.ts": 'export * from "lib";\n' },
    before: "there is no Label instance",
    after: 'plain.of("a")',
  },
  "another file declares a typeclass with the method, for `extend(x).m()`": {
    files: {
      "src/main.ts": `import { extend } from "typesugar";
export const l = extend("a").of();
`,
      "src/other.ts": "export const z = 1;\n",
    },
    edit: { "src/other.ts": "/** @typeclass */ export interface Tag<A> { of(a: A): string }\n" },
    before: "there is no extension 'of'",
    after: "there is no Tag instance",
  },
  "another file stops to import a typeclass with the method, for `extend(x).m()`": {
    files: { ...PRETTY, "src/main.ts": extendOf("typesugar") },
    edit: { "src/other.ts": "export const other = 1;\n" },
    always: "showNumber.show(5)",
  },
  "another file starts to import one": {
    files: { ...PRETTY, "src/main.ts": extendOf("typesugar"), "src/other.ts": "export {};\n" },
    edit: { "src/other.ts": 'export { other } from "pretty";\n' },
    always: "showNumber.show(5)",
  },
  "the file starts to import the other package that has the method, for `extend(x).m()`": {
    files: { ...PRETTY, "src/main.ts": extendOf("typesugar") },
    edit: { "src/main.ts": extendOf("typesugar", 'import "pretty";\n') },
    before: "showNumber.show(5)",
    after: "Ambiguous method 'show'",
  },
  "the file stops to import it": {
    files: { ...PRETTY, "src/main.ts": extendOf("typesugar", 'import "pretty";\n') },
    edit: { "src/main.ts": extendOf("typesugar") },
    before: "Ambiguous method 'show'",
    after: "showNumber.show(5)",
  },
  "a module two files away starts to export the typeclass, for `extend(x).m()`": {
    files: {
      ...PRETTY,
      "src/main.ts": extendOf("./sugar.js", 'import "./types.js";\n'),
      "src/sugar.ts": 'export { extend } from "typesugar";\n',
      "src/types.ts": 'export * from "./more.js";\n',
      "src/more.ts": "export {};\n",
    },
    edit: { "src/more.ts": 'export type { Pretty as Nice } from "pretty";\n' },
    before: "no typeclass that this file has gives it one",
    after: "prettyNumber.show(5)",
  },
  // Declarations that no import leads to.
  "a file adds an instance to a module": {
    files: {
      "src/main.ts": summonOf("string", 'import "./by.js";\n'),
      "src/by.ts": "export const other = 1;\n",
      "src/more.ts": "export {};\n",
    },
    edit: {
      "src/more.ts": `declare module "./by.js" {
  ${TAG}export const loose: import("@typesugar/std").Eq<string>;
}
export {};
`,
    },
    before: "eq = eqString",
    after: "eq = loose",
  },
  "a global type gets another field, with an instance of its own": {
    files: {
      "src/main.ts": summonOf("Glob", 'import "./by.js";\n'),
      "src/by.ts": caseless(TAG),
      "src/glob.d.ts": "interface Glob { a: number }\n",
    },
    edit: { "src/glob.d.ts": "interface Glob { b: string }\n" },
    before: "a.a ===",
    after: "caseless.equals(a.b, b.b)",
  },
};

describe.each([
  ["in memory", false],
  ["on disk", true],
])("the cache %s notices that", (_, onDisk) => {
  it.each(Object.entries(CASES))("%s", (_name, example) => run(example, onDisk));
});
