/**
 * An edit that changes which instance a use gets, or what is said of it, reaches a kept result
 * (PEP-073 and PEP-075). For each place that the lookup of instances reads from: expand with a
 * cache, edit, expand again with the cache and without.
 */

import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createPipeline } from "../src/pipeline.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-instances-")));
fs.symlinkSync(path.resolve(here, "../../../node_modules"), path.join(root, "node_modules"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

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
}

let count = 0;
function run({ files, links = {}, edit, before, after }: Case, onDisk: boolean): void {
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
  expect(again).toBe(now);
}

const SAME = "{ equals: () => true, notEquals: () => false }";
const EQ = `import type { Eq } from "@typesugar/std";\n`;
const summonOf = (type: string, imports = ""): string =>
  `import { summon } from "typesugar";\n${EQ}${imports}export const eq = summon<Eq<${type}>>();\n`;
const TAG = "/** @impl */ ";
const caseless = (tag: string): string =>
  `${EQ}${tag}export const caseless: Eq<string> = ${SAME};\n`;

/** A linked package with a typeclass in `lib/tc`, whose own module is `lib`. */
const LIB: Texts = {
  "../lib/package.json": {
    name: "lib",
    type: "module",
    exports: { ".": "./index.ts", "./tc": "./tc.ts", "./types": "./types.ts" },
  },
  "../lib/tc.ts": "/** @typeclass */ export interface Label<A> { of(): string }\n",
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

const CASES: Record<string, Case> = {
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
  // The typeclass's package.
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
      "node_modules/tags/package.json": {
        name: "tags",
        version: "1.0.0",
        type: "module",
        exports: { ".": { types: "./index.d.ts" }, "./tc": { types: "./tc.d.ts" } },
      },
      "node_modules/tags/tc.d.ts": "/** @typeclass */ export interface Label<A> { of(): string }\n",
      "node_modules/tags/index.d.ts": `${TAG}export declare const plain: import("./tc.js").Label<string>;\n`,
      "src/main.ts": LABEL.replace("lib/tc", "tags/tc"),
      "src/other.ts": "export const z = 1;\n",
    },
    edit: { "src/other.ts": 'export * from "tags";\n' },
    before: "error 9001:",
    after: "i = plain",
  },
  "the only file that imports it stops": {
    files: {
      "node_modules/tags/package.json": {
        name: "tags",
        version: "1.0.0",
        type: "module",
        exports: { ".": { types: "./index.d.ts" }, "./tc": { types: "./tc.d.ts" } },
      },
      "node_modules/tags/tc.d.ts": "/** @typeclass */ export interface Label<A> { of(): string }\n",
      "node_modules/tags/index.d.ts": `${TAG}export declare const plain: import("./tc.js").Label<string>;\n`,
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
