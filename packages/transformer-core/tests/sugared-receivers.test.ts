/**
 * `.method()` on a value that TypeScript has no type for, because an extension
 * call made it: a second call of an extension declared in the same file, and
 * a property, an element or a native method's result of an extension's result.
 *
 * Each was left as written (`mapAll([1], f).mapAll(f)`) and threw at run time.
 * The checker says nothing about a method of an error type, so `check` had
 * no error either.
 *
 * Each test transforms a real on-disk program and executes the output.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";

import "@typesugar/macros";

import { transformCode, type TransformCodeResult } from "../src/transform.js";

const EXT = `
export function mapAll<A, B>(self: readonly A[], f: (a: A) => B): B[] { return self.map(f); }
export function firstOf<A>(self: readonly A[]): A | undefined { return self[0]; }
export function twice(self: number): number { return self * 2; }
export function shout(self: string): string { return self.toUpperCase() + "!"; }
export interface Team {
  name: string;
  people: { name: string; age: number }[];
  byId: Record<string, { age: number }>;
  pair: [string, number];
}
const team = (name: string): Team =>
  ({ name, people: [{ name: "ann", age: 3 }], byId: { x: { age: 4 } }, pair: ["p", 5] });
export function toTeam(self: string): Team { return team(self); }
export function load(self: string): Promise<Team> { return Promise.resolve(team(self)); }
`;

/** A published package with an `@opaque` type, and what its functions do. */
const OPT = `
/** @opaque A | null */
export interface Opt<A> {
  map<B>(f: (a: A) => B): Opt<B>;
  orElse(other: A): A;
}
export declare function map<A, B>(o: Opt<A>, f: (a: A) => B): Opt<B>;
export declare function orElse<A>(o: Opt<A>, other: A): A;
export declare function firstOpt<A>(self: readonly A[]): Opt<A>;
`;
const OPT_RUNTIME = {
  map: (o: unknown, f: (a: unknown) => unknown) => (o === null ? null : f(o)),
  orElse: (o: unknown, other: unknown) => o ?? other,
  firstOpt: (self: readonly unknown[]) => (self.length > 0 ? self[0] : null),
};

const FILES: Record<string, string> = {
  "ext.ts": EXT,
  "node_modules/opt/package.json": JSON.stringify({ name: "opt", types: "index.d.ts" }),
  "node_modules/opt/index.d.ts": OPT,
};

function transform(main: string, options: ts.CompilerOptions = {}): TransformCodeResult {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sugared-receivers-")));
  try {
    for (const [name, content] of Object.entries({ ...FILES, "main.ts": main })) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    const fileName = path.join(dir, "main.ts");
    const program = ts.createProgram([fileName], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
      ...options,
    });
    return transformCode(program.getSourceFile(fileName)!.text, { program, fileName });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function load(code: string, args: Record<string, unknown> = {}): Record<string, unknown> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exported = {};
  const require = (m: string) => (m === "opt" ? OPT_RUNTIME : load(EXT));
  new Function("exports", "require", ...Object.keys(args), js)(
    exported,
    require,
    ...Object.values(args)
  );
  return exported;
}

const HEAD = `
import { mapAll, firstOf, twice, shout, toTeam, load } from "./ext";
import { firstOpt } from "opt";
declare function log(v: unknown): void;
const inc = (n: number) => n + 1;
`;

/** The transform of `body`, what it logs, and its diagnostics. */
function run(body: string, options?: ts.CompilerOptions) {
  const { code, diagnostics } = transform(HEAD + body, options);
  const logged: unknown[] = [];
  load(code, { log: (v: unknown) => logged.push(v) });
  return { code, logged, diagnostics: diagnostics.map((d) => `${d.severity}: ${d.message}`) };
}

describe("an extension called on what another one returned", () => {
  it("declared in the same file", () => {
    const { code, logged, diagnostics } = run(`
/** @extension */
function addTo(self: number[], n: number): number[] { return self.map((x) => x + n); }
/** @extension */
const Lists = { total(self: number[]): number { return self.reduce((a, b) => a + b, 0); } };
log([1, 2].addTo(1).addTo(2));
const more = [1, 2].addTo(3);
log(more.addTo(1).total());`);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("addTo(addTo([1, 2], 1), 2)");
    expect(code).toContain("Lists.total(addTo(more, 1))");
    expect(logged).toEqual([[4, 5], 11]);
  });

  it("one of this file's and one imported, both ways around", () => {
    const { logged, diagnostics } = run(`
/** @extension */
function addTo(self: readonly number[], n: number): number[] { return self.map((x) => x + n); }
/** @extension */
function count<A>(self: readonly A[]): number { return self.length; }
log([1, 2].addTo(1).mapAll(inc));
log(["ab"].mapAll(String).count());`);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([[3, 4], 1]);
  });

  it.each([
    [`"a".toTeam().name.shout()`, "A!"],
    [`"a".toTeam().people[0].name.shout()`, "ANN!"],
    [`"a".toTeam().people[0]!.age.twice()`, 6],
    [`"a".toTeam().byId["x"].age.twice()`, 8],
    [`"a".toTeam().byId.x.age.twice()`, 8],
    [`"a".toTeam().pair[1].twice()`, 10],
    [`"a".toTeam()["name"].shout()`, "A!"],
    [`"a".toTeam().people.length.twice()`, 2],
    [`[1, 2].mapAll(inc).filter((n: number) => n > 2).mapAll(inc)`, [4]],
    [`[1, 2].mapAll(inc).concat([9]).slice(1).mapAll(inc)`, [4, 10]],
    [`[1, 2].mapAll(inc).map((n: number) => n * 2).mapAll(inc)`, [5, 7]],
    [`[1, 2].mapAll(inc).join("").shout()`, "23!"],
    [`("a".toTeam()).name.slice(0).shout()`, "A!"],
  ])("a part of the result: %s", (expr, value) => {
    const { logged, diagnostics } = run(`log(${expr});\nconst v = ${expr};\nlog(v);`);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([value, value]);
  });

  it("the value of a promise", () => {
    const { code, diagnostics } = run(
      `export async function f() { const t = await "a".load(); return [t.name.shout(), (await "b".load()).name.shout()]; }`
    );
    expect(diagnostics).toEqual([]);
    expect(code).toContain("shout(t.name)");
    expect(code).toContain(`shout((await load("b")).name)`);
  });

  it("a method of an @opaque type", () => {
    const { code, logged, diagnostics } = run(
      `log([1, 2].firstOpt().map(inc).orElse(0));\nconst o = [5].firstOpt();\nlog(o.map(inc).orElse(0));`
    );
    expect(diagnostics).toEqual([]);
    expect(code).toMatch(/orElse\w*\(map\w*\(firstOpt\(\[1, 2\]\), inc\), 0\)/);
    expect(logged).toEqual([2, 6]);
  });

  it("many calls deep", () => {
    const calls = 60;
    const { logged, diagnostics } = run(`log([0]${".mapAll(inc)".repeat(calls)});`);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual([[calls]]);
  });
});

describe("a receiver whose type can't be told", () => {
  const warning = (name: string, method: string) =>
    expect.stringMatching(
      new RegExp(
        `^warning: .*can't tell the type of ${name}, so it left '\\.${method}\\(\\)' as it is`
      )
    );
  const it_ = "the value it is called on";

  it.each([
    // The value of a type parameter, which the public checker API can't infer.
    [`const n = [1, 2].mapAll(inc)[0]; export const f = () => n.twice();`, "'n'", "twice"],
    [`export const f = () => [1, 2].firstOf()!.twice();`, it_, "twice"],
    [`export const f = () => { const n = [1].firstOf(); return n!.twice(); };`, it_, "twice"],
    // Two overloads that return different types.
    [
      `export const f = () => "a".toTeam().people.reduce((s: string) => s, "").shout();`,
      it_,
      "shout",
    ],
    // What the walk doesn't look into.
    [`const [n] = [1, 2].mapAll(inc); export const f = () => n.twice();`, "'n'", "twice"],
    [`export function f() { for (const n of [1].mapAll(inc)) n.twice(); }`, "'n'", "twice"],
    [
      `const make = () => [1].mapAll(inc); export const f = () => make().mapAll(inc);`,
      it_,
      "mapAll",
    ],
    [
      `export const f = () => (Math.random() > 1 ? [1].mapAll(inc) : [2]).mapAll(inc);`,
      it_,
      "mapAll",
    ],
  ])("is a warning when an extension has that name: %s", (body, name, method) => {
    expect(run(body).diagnostics).toEqual([warning(name, method)]);
  });

  it("an element that can be undefined is one, and with a `!` it is not", () => {
    const options = { noUncheckedIndexedAccess: true };
    expect(
      run(`export const f = () => "a".toTeam().people[0].name.shout();`, options).diagnostics
    ).toEqual([warning(it_, "shout")]);
    const { logged, diagnostics } = run(`log("a".toTeam().people[0]!.name.shout());`, options);
    expect(diagnostics).toEqual([]);
    expect(logged).toEqual(["ANN!"]);
  });

  it.each([
    ["a method of its own", `log([1, 2].mapAll(inc)[0].toFixed(1));`, "2.0"],
    ["a declared any", `const v: any = { twice: () => 1 }; log(v.twice());`, 1],
    [
      "a value of an unresolved module",
      `// @ts-ignore\nimport * as gone from "./gone";\nexport const f = () => gone.list().mapAll(inc);\nlog(1);`,
      1,
    ],
  ])("is no warning for %s", (_, body, value) => {
    const source = body.includes("./gone") ? undefined : run(body);
    if (source) {
      expect(source.diagnostics).toEqual([]);
      expect(source.logged).toEqual([value]);
    } else {
      expect(transform(HEAD + body).diagnostics).toEqual([]);
    }
  });

  it("a method that the result surely lacks is still an error", () => {
    const { diagnostics } = run(`export const f = () => "a".toTeam().name.twice();`);
    expect(diagnostics).toEqual([
      expect.stringMatching(/^error: 'twice' is not a method of 'string', the type typesugar/),
    ]);
  });
});
