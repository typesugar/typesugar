/**
 * A specialized copy (PEP-074) and the lookup of instances (PEP-073) agree: a copy has the
 * code of the instance that `summon` finds, an instance that a function makes is passed to it,
 * and the checked text and the JavaScript name the same one. The CLI is the built one.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(pkgRoot, "dist", "cli.js");

const LIB = `import "typesugar/required";
import type { Eq } from "typesugar";
import { eqSet, eqString } from "@typesugar/std";
export interface Item { id: string }
/** @impl */ export const eqItem: Eq<Item> = { equals: (a, b) => a.id === b.id, notEquals: (a, b) => a.id !== b.id };
export interface Tag { t: string }
const norm = (s: string) => s.toLowerCase();
/** @impl */ export const eqTag: Eq<Tag> = { equals: (a, b) => norm(a.t) === norm(b.t), notEquals: (a, b) => norm(a.t) !== norm(b.t) };
export interface Bag { tags: Set<string> }
/** @impl */ export const eqBag: Eq<Bag> = { equals: (a, b) => eqSet(eqString).equals(a.tags, b.tags), notEquals: (a, b) => !eqSet(eqString).equals(a.tags, b.tags) };
export interface Box<A> { value: A }
/** @impl */ export function eqBox<A>(E: Eq<A>): Eq<Box<A>> { return { equals: (a, b) => E.equals(a.value, b.value), notEquals: (a, b) => !E.equals(a.value, b.value) }; }
/** @impl */ export const eqBoxItem: Eq<Box<Item>> = { equals: () => true, notEquals: () => false };
/** @impl */ export const eqNums: Eq<number[]> = { equals: (a, b) => a.length === b.length, notEquals: (a, b) => a.length !== b.length };
`;

/** For each type, two values that only the right instance calls equal or not. */
const CASES: Record<string, { a: string; b: string; equal: boolean; isCopied: boolean }> = {
  Item: { a: `{ id: "a" }`, b: `{ id: "a" }`, equal: true, isCopied: true },
  // Its body uses a function of its own file, which the copy couldn't.
  Tag: { a: `{ t: "a" }`, b: `{ t: "A" }`, equal: true, isCopied: false },
  // Its body uses an import that this file doesn't have.
  Bag: {
    a: `{ tags: new Set(["a"]) }`,
    b: `{ tags: new Set(["a"]) }`,
    equal: true,
    isCopied: false,
  },
  // eqBoxItem is the better match, and says that all are equal.
  "Box<Item>": {
    a: `{ value: { id: "a" } }`,
    b: `{ value: { id: "b" } }`,
    equal: true,
    isCopied: true,
  },
  // Made by a function, so it is passed.
  "Box<Tag>": {
    a: `{ value: { t: "a" } }`,
    b: `{ value: { t: "A" } }`,
    equal: true,
    isCopied: false,
  },
  "number[]": { a: `[1]`, b: `[2]`, equal: true, isCopied: true },
  // eqNums is nearer, but only covers the type: std's eqArray(eqNumber) is the better match.
  "Color[]": { a: `[Color.Red]`, b: `[Color.Green]`, equal: false, isCopied: false },
};

const entries = Object.entries(CASES);
const MAIN = `import "typesugar/required";
import { type Eq, summon, implicit } from "typesugar";
import type { Item, Tag, Bag, Box } from "./lib.js";
import { eqNums } from "./lib.js";
import "@typesugar/std/syntax/eq/ops";
export { eqNums };
enum Color { Red, Green }
function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean { return E.equals(a, b); }
export const found: boolean[][] = [
${entries.map(([type, { a, b }]) => `  [same<${type}>(${a}, ${b}), summon<Eq<${type}>>().equals(${a}, ${b})],`).join("\n")}
];
// Locals named like the instances and what makes them.
export function shadowed(eqItem: string, eqBox: string): boolean[] {
  return [same<Item>({ id: eqItem }, { id: eqBox }), same<Box<Tag>>({ value: { t: eqItem } }, { value: { t: eqBox } })];
}
// typesugar rewrites something in each of these, which a copy wouldn't have.
function asks<A>(a: A, t: Set<string>, E: Eq<A> = implicit()): boolean {
  return E.equals(a, a) && summon<Eq<Set<string>>>().equals(t, new Set(t));
}
function compares<A>(a: A, i: Item, E: Eq<A> = implicit()): boolean { return E.equals(a, a) && i === { ...i }; }
const x: Item = { id: "x" };
export const rewritten: boolean[] = [asks(x, new Set(["t"])), compares(x, x)];
`;

describe("a copy and the lookup of instances", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copies-"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.symlinkSync(path.join(pkgRoot, "..", "..", "node_modules"), path.join(dir, "node_modules"));
  fs.writeFileSync(path.join(dir, "package.json"), `{"name":"copies","type":"module"}`);
  const compilerOptions = {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    skipLibCheck: true,
    types: [],
    rootDir: "src",
    outDir: "out",
  };
  const config = JSON.stringify({ compilerOptions, include: ["src"] });
  fs.writeFileSync(path.join(dir, "tsconfig.json"), config);
  fs.writeFileSync(path.join(dir, "src", "lib.ts"), LIB);
  fs.writeFileSync(path.join(dir, "src", "main.ts"), MAIN);
  const node = (...args: string[]) =>
    spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8" });
  const built = node(cli, "build", "--strict", "--emit-expanded", "checked");
  const read = (...file: string[]) => fs.readFileSync(path.join(dir, ...file), "utf8");
  const printed = node(
    "--input-type=module",
    "-e",
    `import * as m from "./out/main.js"; const [a, b] = m.shadowed("a", "A"), c = m.shadowed("a", "a");
     console.log(JSON.stringify({ found: m.found, shadowed: [a, b, ...c], rewritten: m.rewritten }));`
  );

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("builds, and the copy gives the answer of the instance that summon finds", () => {
    expect(built.stdout + built.stderr).not.toContain("error");
    expect(built.status).toBe(0);
    expect(printed.stderr).toBe("");
    expect(JSON.parse(printed.stdout)).toEqual({
      found: entries.map(([, { equal }]) => [equal, equal]),
      shadowed: [false, true, true, true],
      rewritten: [true, true],
    });
  });

  it.each(entries)("copies the function for %s only with the project's own instance", (type, c) => {
    const lines = read("out", "main.js").split("\n");
    const line =
      lines[
        lines.findIndex((l) => l.includes("found =")) + 1 + entries.findIndex(([t]) => t === type)
      ];
    expect(/^\s*\[__typesugar___same_/.test(line)).toBe(c.isCopied);
  });

  it.each(["main", "lib"])("names the same instances in the checked text and in %s.js", (file) => {
    const plain = (text: string) =>
      ts.transpileModule(text, {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          removeComments: true,
        },
      }).outputText;
    const checked = plain(read("checked", "src", `${file}.ts`));
    // The check reads a method's call as it was written, and the JavaScript has the method's code.
    const call = "__eqItem_ts0__.equals(i, { ...i })";
    expect(checked.includes(call)).toBe(file === "main");
    expect(checked.replace(call, "(i.id === ({ ...i }).id)")).toBe(
      plain(read("out", `${file}.js`))
    );
  });
});

describe.skipIf(!fs.existsSync(cli))("a type guard in a copy", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-guards-")));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("is that of the instance that is used, one that a function makes included", () => {
    fs.symlinkSync(path.resolve(pkgRoot, "../../node_modules"), path.join(dir, "node_modules"));
    fs.writeFileSync(path.join(dir, "package.json"), `{ "type": "module", "private": true }`);
    const compilerOptions = { target: "ES2022", module: "NodeNext", strict: true, outDir: "out" };
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { ...compilerOptions, skipLibCheck: true, types: ["node"] },
        files: ["main.ts"],
      })
    );
    fs.writeFileSync(
      path.join(dir, "main.ts"),
      `import "typesugar/required";
import { implicit } from "typesugar";
/** @typeclass */ export interface Guard<A> { is(x: unknown): x is A }
/** @impl */ export const isText: Guard<string> = { is: (x: unknown): x is string => typeof x === "string" && x.length > 0 };
/** @impl */ export function isList<A>(G: Guard<A>): Guard<A[]> {
  return { is: (x: unknown): x is A[] => Array.isArray(x) && x.every((y) => G.is(y)) };
}
function only<A>(xs: unknown[], G: Guard<A> = implicit()): A[] {
  const found: A[] = [];
  for (const x of xs) if (G.is(x)) found.push(x);
  return found;
}
console.log(JSON.stringify([only<string>([1, "a", ""]), only<string[]>([["a"], [1], 2]), only([["b"], 1], isList(isText))]));
`
    );
    const run = (...args: string[]) =>
      spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8" });
    const checked = run(cli, "check", "--check=expanded");
    expect(checked.stdout + checked.stderr).not.toContain("error");
    expect(checked.status).toBe(0);
    expect(run(cli, "build").status).toBe(0);
    const code = fs.readFileSync(path.join(dir, "out", "main.js"), "utf8");
    expect(code).toContain("__typesugar___only_string");
    expect(code).toContain("isList(isText)");
    expect(run(path.join("out", "main.js")).stdout).toBe(`[["a"],[["a"]],[["b"]]]\n`);
  }, 120_000);
});
