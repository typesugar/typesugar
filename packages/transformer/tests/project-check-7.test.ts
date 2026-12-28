/**
 * A project with TypeScript 7.1: that checks what the macros made, and writes it
 * (PEP-071). What 7.1 can and TypeScript 6 can't, and where its errors and source
 * maps lead. That both find the same is in `checked-text-agreement.test.ts`, and the
 * declarations are in `declarations-expanded.test.ts`.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire, SourceMap } from "node:module";
import * as path from "node:path";
import * as ts from "typescript";
import { cliProjects, CLI_TIMEOUT, found, hasBuild, linkPackagesWith7 } from "./cli-project.js";
import { createPipeline } from "../src/pipeline.js";
import { stopApis } from "../src/project-checker/api.js";

const GUARD = `import "typesugar/required";\n`;
const IS_WINDOWS = process.platform === "win32";
const project = cliProjects();
let count = 0;
/** One with TypeScript 7.1, unless `version` is another. */
function make(texts: Record<string, string>, options: object = {}, files?: string[]) {
  const made = project(`p${count++}`, texts, { options, files });
  linkPackagesWith7(made.dir);
  return made;
}

describe.runIf(hasBuild)("a project with TypeScript 7.1", { timeout: CLI_TIMEOUT }, () => {
  it("can use syntax that TypeScript 6 doesn't know, and derive from a type in such a file", async () => {
    const { dir, cli } = make(
      {
        "wasm.ts": `import source add from "./add.wasm";
export const module: WebAssembly.Module = add;
export interface Vec { x: number; y: number }
`,
        "add.d.wasm.ts": `declare const module: WebAssembly.Module;\nexport default module;\n`,
        "app.ts": `${GUARD}import { summon } from "typesugar";
import { Eq } from "@typesugar/std";
import type { Vec } from "./wasm.js";
/** @derive(Eq) */
export interface Named extends Vec { name: string }
export const isSame = (a: Named, b: Named) => summon<Eq<Named>>().equals(a, b);
`,
      },
      {
        module: "ESNext",
        moduleResolution: "Bundler",
        allowArbitraryExtensions: true,
        lib: ["ESNext", "DOM"],
      }
    );
    fs.writeFileSync(path.join(dir, "add.wasm"), Buffer.from("\0asm\x01\0\0\0", "latin1"));
    expect((await cli("build")).output).toBe("");
    const out = (name: string) => fs.readFileSync(path.join(dir, "out", name), "utf8");
    expect(out("wasm.js")).toContain(`import source add from "./add.wasm";`);
    expect(out("app.js")).toMatch(/a\.x === b\.x && a\.y === b\.y/);
  });

  it("writes a string that holds a directive as it is", async () => {
    const { dir, cli } = make({
      "app.ts": `${GUARD}import { comptime } from "typesugar";
const text = \`
// @ts-ignore
// @ts-expect-error
\`;
// @ts-expect-error: applied as written
const wrong: string = comptime(() => 1);
console.log(text, wrong);
`,
    });
    expect((await cli("build")).output).toBe("");
    const { stdout } = spawnSync(process.execPath, ["out/app.js"], { cwd: dir, encoding: "utf8" });
    expect(stdout).toBe("\n// @ts-ignore\n// @ts-expect-error\n 1\n");
  });

  it("gives a function that compose makes the type of what it takes", async () => {
    const text = `${GUARD}import { compose } from "typesugar";
const double = (x: number) => x * 2;
const text = (x: unknown) => String(x);
const same = <T>(x: T): T => x;
const late = () => double;
export const plain = compose(text, double);
export const generic = compose(double, same);
export const hoisted = compose(text, late());
export const nothing = compose(double, () => 3);
export const either = compose(double, (x?: number) => x ?? 7);
export const other = compose(double, (x = 7) => x);
const seven: () => number = (x?: number) => x ?? 7;
const nested = compose(text, compose(double, () => 3));
console.log(plain(2), generic(3), hoisted(4), nothing(), either(), either(1), other());
console.log(nested(), compose(double, seven)(5));
`;
    const { dir, cli } = make({ "app.ts": text }, { declaration: true });
    expect((await cli("build")).output).toBe("");
    // A JavaScript file can't hold the type: the call is checked, a `Function`.
    const js = `${GUARD}import { compose } from "typesugar";
import { twice } from "./twice.js";
/** @param {number} x */
const double = (x) => x * 2;
export const nothing = compose(double, () => 3);
compose(double, double);
export const h = twice.of(2);
/** @type {string} */
export const mine = double(1);
`;
    const twice = `${GUARD}/** @typeclass */
export interface Twice<A> { of(a: A): A }
/** @impl Twice<number> */
export const twice: Twice<number> = { of: (a) => a * 2 };
`;
    const { output } = await make(
      { "plain.js": js, "twice.ts": twice },
      { allowJs: true, checkJs: true }
    ).cli("check");
    expect(found(output)).toEqual(["plain.js(10,14) TS2322"]);
    const { stdout } = spawnSync(process.execPath, ["out/app.js"], { cwd: dir, encoding: "utf8" });
    expect(stdout).toBe("4 6 8 6 14 2 14\n6 10\n");
    const types = fs.readFileSync(path.join(dir, "out", "app.d.ts"), "utf8");
    expect(types).toContain("export declare const plain: (");
    expect(types.match(/: number\) => string/g)).toHaveLength(2);
    expect(types).toMatch(/generic: \(\w+\?: any\) => number/);
    expect(types).toMatch(/nothing: \(\w+\?: any\) => number/);
  });

  it("reports every error of a JavaScript file, however its code is laid out", async () => {
    const js = `${GUARD}import { compose } from "typesugar";
/** @param {number} x */
const double = (x) => x * 2;
export const three = compose(double, () => 3);
/** @param {string} url */
export const load = (url) => url;
load("/users", {
  method: "POST",
  body: "x",
});
load("/users",{a:1});
load("/users", 'a'+'b',2);
// @ts-expect-error
load("/users", [
  1,2,
]);
export const rest = (...all) => all;
export const list = (x=[]) => x;
export const pick = ({a=[],b:{ c }}) => [a, c];
export function noted(/* first */ one,two) { return [one, two]; }
// @ts-expect-error
export const known = (... all) => all;
`;
    const { cli } = make({ "plain.js": js }, { allowJs: true, checkJs: true });
    // What `tsc` reports.
    const errors = [
      "plain.js(12,15) TS2554",
      "plain.js(13,16) TS2554",
      "plain.js(18,22) TS7019",
      "plain.js(19,22) TS7006",
      "plain.js(20,23) TS7031",
      "plain.js(20,32) TS7031",
      "plain.js(21,35) TS7006",
      "plain.js(21,39) TS7006",
      "plain.js(8,16) TS2554",
    ];
    expect(found((await cli("check")).output)).toEqual(errors);
    expect(found((await cli("check", "--strict")).output)).toEqual(errors);
  });

  it.each(["ts", "js"])("checks a pipe as the call that was written: .%s", async (kind) => {
    const typed = (parameter: string, type: string) =>
      kind === "ts" ? `(${parameter}: ${type})` : `(/** @type {${type}} */ ${parameter})`;
    const text = `${GUARD}import { compose, comptime, pipe } from "typesugar";
import * as sugar from "typesugar";
import { pipe as through } from "typesugar";
import { twice } from "./twice.js";
const double = ${typed("x", "number")} => x * 2;
const orZero = ${typed("x", "number")} => ${typed("y", "number")} => x + (y || 0);
const load = ${typed("url", "string")} => url;
const nothing = ${typed("a", "number")} => () => a;
const both = ${typed("...a", "[number, number]")} => a.length;
console.log(
  pipe(1, () => 3), pipe(1, double, (x) => x + 1), through(1, double), sugar.pipe(2, double),
  pipe(pipe(3, double), double), pipe(comptime(() => 5), double), pipe(3, (n) => twice.of(n)),
  pipe(2, twice.of), -pipe(-1, (x) => -x), pipe(Math.abs(-2), Math.abs), pipe(4, orZero)(1),
  compose(() => 1, double)(2), compose(double, Math.pow)(4), compose(double, nothing(6))(),
  compose(both, double)(1)
);
// @ts-expect-error
load("/u", pipe(
  1,
  double
));
// @ts-expect-error
load("/u", compose(
  double,
  double
));
load("/x", () => {});
load("/x", function () {});
load("/x", [ ]);
load("/x", class{});
// @ts-expect-error
load("/x", () => {});
pipe("a", double);
`;
    const twice = `${GUARD}/** @typeclass */
export interface Twice<A> { of(a: A): A }
/** @impl Twice<number> */
export const twice: Twice<number> = { of: (a) => a * 2 };
`;
    const { dir, cli } = make(
      { [`app.${kind}`]: text, "twice.ts": twice },
      { allowJs: true, checkJs: true, noUnusedLocals: true }
    );
    const lines = (output: string) => found(output).map((e) => e.replace(/^.*\((\d+),.*\)/, "$1"));
    const errors = ["28 TS2554", "29 TS2554", "30 TS2554", "31 TS2554", "34 TS2345"];
    expect(lines((await cli("check")).output)).toEqual(errors);
    expect(lines((await cli("check", "--strict")).output)).toEqual(errors);
    expect(lines((await cli("build")).output)).toEqual(errors);
    const { stdout } = spawnSync(process.execPath, ["out/app.js"], { cwd: dir, encoding: "utf8" });
    expect(stdout.split(/\s+/)).toEqual("3 3 2 4 12 10 6 4 -1 2 5 1 NaN 12 1 ".split(" "));
    const js = fs.readFileSync(path.join(dir, "out", "app.js"), "utf8");
    expect(js).not.toContain(`from "typesugar"`);
  });

  it("sees that the code cfg leaves out uses a name", async () => {
    const text = `${GUARD}import { cfg } from "typesugar";
import { log } from "./log.js";
class Service {
  private name = "a";
  start(): void { cfg("nope", log(this.name), undefined); }
}
new Service().start();
const unused = cfg("nope", 1, 2);
`;
    const { cli } = make(
      { "app.ts": text, "log.ts": `export const log = (text: string) => void text;\n` },
      { noUnusedLocals: true }
    );
    expect(found((await cli("check")).output)).toEqual(["app.ts(9,7) TS6133"]);
  });

  it("places an error about code without a name in it", async () => {
    const text = `${GUARD}import { comptime } from "typesugar";
export const one = comptime(() => 1);
const load = (url: string, f?: string) => url;
load(
  "/x",
  // @ts-expect-error
  () => {}
);
const all: string[] = [
  "a",
  // @ts-expect-error
  async () => {},
];
new Set<string>(["a"]).forEach(
  // @ts-expect-error
  function () {}, 1, 2
);
one.toFixed(
  comptime(() => 1),
  // @ts-expect-error
  class {}
);
/** @extension */
function both(s: string[], name: string, f?: string) { return name + s.length + f; }
all.both(
  "a",
  // @ts-expect-error
  () => {}
);
load("/y",
  () => { /* nothing */ });
load("/y", (() => {}));
console.log(all);
`;
    const { cli } = make({ "app.ts": text });
    const errors = ["app.ts(32,3) TS2345", "app.ts(33,13) TS2345"];
    expect(found((await cli("check")).output)).toEqual(errors);
    expect(found((await cli("check", "--strict")).output)).toEqual(errors);
  });

  it("keeps the parentheses of what a call became", async () => {
    const text = `${GUARD}import { compose } from "typesugar";
/** @typeclass */
interface Choice<A> {
  or(a: A | undefined, b: A): A;
  same(a: A, b: A): boolean;
  less(a: A, b: A): boolean;
  more(a: A, b: A): boolean;
  minus(a: A): A;
  has(key: string, of: object): boolean;
}
/** @impl Choice<number> */
const T: Choice<number> = {
  or: (a, b) => a ?? b,
  same: (a, b) => a === b,
  less: (a, b) => a < b,
  more: (a, b) => a > b,
  minus: (a) => -a,
  has: (key, of) => key in of,
};
type Yes = boolean & { yes?: 1 };
const f = (x: number) => x * 2;
const g = (x: number) => x + 1;
const u: number | undefined = [5, undefined][0];
const [n, m] = [20, 3];
const out: unknown[] = [];
if (T.or(u, n) as number > 9) out.push("wrong");
out.push(T.or(u, n) as number || 7, T.same(n, m) as Yes, T.less(m, n) satisfies boolean);
out.push((compose(f, g) as (n: number) => number)(3), (T.or(u, n) as number) & 4);
out.push(T.less(n, m), T.more(m, (n + 1) * 2), T.minus(m) ** 2);
out.push(...[T.less(m, n), m > (n + 1) * 2]);
for (let i = T.has("a", {}) ? 1 : 0; i < 1; i++) out.push(i);
console.log(...out);
`;
    const { dir, cli } = make({ "app.ts": text });
    const run = () =>
      spawnSync(process.execPath, ["out/app.js"], { cwd: dir, encoding: "utf8" }).stdout;
    expect((await cli("build")).output).toBe("");
    expect(run()).toBe("5 false true 8 4 false false 9 true false 0\n");
    // The text that a bundler plugin and `typesugar run` give on.
    const pipeline = createPipeline(path.join(dir, "tsconfig.json"));
    const { code } = pipeline.transform(path.join(dir, "app.ts"));
    const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.ESNext } });
    fs.writeFileSync(path.join(dir, "out", "app.js"), js.outputText);
    expect(run()).toBe("5 false true 8 4 false false 9 true false 0\n");
  });

  it("checks an inlined call as the call that was written", async () => {
    const text = `${GUARD}/** @typeclass */
interface Make<A> {
  adder(a: A): (x: number) => number;
  curried(a: A): (x: number, ...more: string[]) => (y?: A) => string;
  record(a: A): { run: (x: number) => number; readonly extra?: 1 };
  generic(a: A): <T>(x: T) => [T, A];
  width(a: A): (width?: number) => string;
  on(a: A): (event: string) => number;
  checks(a: A): Array<(x: A) => boolean>;
  maybe(a: A): ((x: A) => A) | undefined;
  same(a: A, b: A): boolean;
  or(a: A | undefined, b: A): A;
  negated(a: A): A;
}
/** @impl Make<number> */
const M: Make<number> = {
  adder: (a) => (x) => x + a,
  curried: (a) => (x, ...more) => (y) => [a, x, ...more, y].join(),
  record: (a) => ({ run: (x) => x * a, more: 2 }),
  generic: (a) => (x) => [x, a],
  width: (a) => (width) => String(a).padStart(width ?? 0, "0"),
  on: (a) => () => a,
  checks: (a) => [(x) => x > a],
  maybe: (a) => (x) => x + a,
  same: (a, b) => a === b,
  or: (a, b) => a ?? b,
  negated: (a) => -a,
};
type Cents = number & { readonly __cents: true };
/** @typeclass */
interface Signed<A> {
  neg(a: A): A;
  pow(a: A, b: number): number;
}
/** @impl Signed<Cents> */
const C: Signed<Cents> = { neg: (a) => -a as Cents, pow: (a, b) => a ** b };
let cost = 3 as Cents;
console.log(C.neg(C.neg(cost)), -C.neg(cost), -(C.neg(cost)), C.pow(C.neg(cost), 2), cost);
console.log(M.negated(M.negated(4)), -M.negated(M.negated(4)));
const add = M.adder(3);
const list = [M.adder(1), M.adder(2)];
const later = (a: number) => M.adder(a);
const join = M.curried(1);
const record = M.record(5);
const pair = M.generic(6);
const mapped = [1, 2].map(M.adder(3));
const wide: unknown = M.adder(later(1)(2));
function inCopy<A>(a: A, make: Make<A>): number {
  const own = make.adder(a);
  return own(1) + make.record(a).run(2);
}
console.log(add(1), list.map((f) => f(1)), later(2)(3), join(2, "a")(3), record.run(2), pair("b"), mapped);
console.log(typeof wide, inCopy(7, M));
const [OK, GONE] = [200, 410] as const;
const [first] = M.checks(1);
let maybe = M.maybe(1);
const one = maybe?.(1);
maybe = undefined;
let five = 5;
console.log(M.width(5)(), M.on(6)("click"), first(2), one, M.same(OK, GONE), M.or(3, 5));
console.log(-(M.negated(five) as number), (M.negated(five) as number) ** 2, five);
`;
    const { dir, cli } = make({ "app.ts": text });
    expect((await cli("build")).output).toBe("");
    const { stdout } = spawnSync(process.execPath, ["out/app.js"], { cwd: dir, encoding: "utf8" });
    expect(stdout).toBe(
      "3 3 3 9 3\n4 -4\n4 [ 2, 3 ] 5 1,2,a,3 10 [ 'b', 6 ] [ 4, 5 ]\nfunction 22\n5 6 true 2 false 3\n5 25 5\n"
    );
    const js = fs.readFileSync(path.join(dir, "out", "app.js"), "utf8");
    expect(js).toMatch(/const add = \(?x\)? => x \+ 3/);
  });

  it("reports what stops a declaration from being written where the code is written", async () => {
    const { cli } = make(
      {
        "app.ts": `${GUARD}import { comptime } from "typesugar";
export const four = comptime(() => {
  return 2 + 2;
});
export const Hidden = class { private secret = four; read() { return this.secret; } };
`,
      },
      { declaration: true }
    );
    expect(found((await cli("check")).output)).toEqual(["app.ts(6,14) TS4094"]);
    expect(found((await cli("build")).output)).toEqual(["app.ts(6,14) TS4094"]);
  });

  it("reports an import that leads nowhere, though a macro removes it", async () => {
    const { cli } = make({
      "app.ts": `${GUARD}import { pipe } from "@typesugar/std";
import { comptime } from "typesugar";
export const two = pipe(1, (n: number) => n + 1);
export const three = comptime(() => 3);
`,
    });
    expect(found((await cli("check")).output)).toEqual(["app.ts(2,10) TS2305"]);
  });

  it.each([[{ sourceMap: true }], [{ inlineSourceMap: true, inlineSources: true }]])(
    "writes source maps that lead to the text as written: %j",
    async (options) => {
      const text = `${GUARD}import "@typesugar/std/syntax/do";
import { comptime } from "typesugar";
const list = seq: { a << [1, 2] } yield: { a + 1 };
const plain = comptime(() => 5) + list.length; const marked = "here";
`;
      const { dir, cli } = make({ "app.ts": `${text}export { plain, marked };\n` }, options);
      expect((await cli("build")).output).toBe("");
      const js = fs.readFileSync(path.join(dir, "out/app.js"), "utf8");
      const inline = /sourceMappingURL=data:application\/json;base64,(\S+)/.exec(js);
      const map = inline
        ? Buffer.from(inline[1], "base64").toString()
        : fs.readFileSync(path.join(dir, "out/app.js.map"), "utf8");
      if (inline) expect(JSON.parse(map).sourcesContent[0]).toContain("seq: {");
      const lines = js.split("\n");
      const line = lines.findIndex((l) => l.includes(`"here"`));
      const column = lines[line].indexOf(`"here"`);
      const at = new SourceMap(JSON.parse(map)).findEntry(line, column);
      const written = text.split("\n");
      const wrote = written.findIndex((l) => l.includes(`"here"`));
      expect(at).toMatchObject({
        originalLine: wrote,
        originalColumn: written[wrote].indexOf(`"here"`),
      });
    }
  );

  it.each([{}, { inlineSourceMap: true }])(
    "leaves a string that looks like a source map alone: %j",
    async (options) => {
      const line = (data: string) => `//# sourceMappingURL=data:application/json;base64,${data}\n`;
      const map = Buffer.from(`{"version":3,"sources":["x.ts"],"mappings":"AAAA"}`);
      const { dir, cli } = make(
        {
          "app.ts": `${GUARD}import { comptime } from "typesugar";
export const n = comptime(() => 5);
export const valid = \`x();\n${line(map.toString("base64"))}\`;
export const broken = \`x();\n${line("AAAA")}\`;
`,
        },
        options
      );
      expect((await cli("build")).output).toBe("");
      const js = fs.readFileSync(path.join(dir, "out/app.js"), "utf8");
      expect(js).toContain(line(map.toString("base64")));
      expect(js).toContain(line("AAAA"));
      if (!options.inlineSourceMap) return;
      const own = js.trimEnd().split("base64,").pop()!;
      expect(JSON.parse(Buffer.from(own, "base64").toString()).sources).toEqual(["../app.ts"]);
    }
  );

  it("reports each error about the options once, and names the project", async () => {
    const old = make({ "app.ts": "export const a = 1;\n" }, { downlevelIteration: true });
    const composite = make(
      { "app.ts": `import { b } from "./b.js";\nexport const a = b;\n` },
      { composite: true, declaration: true },
      ["app.ts"]
    );
    fs.writeFileSync(path.join(composite.dir, "b.ts"), "export const b = 1;\n");
    const [removed, unlisted] = await Promise.all([old.cli("check"), composite.cli("check")]);
    expect(removed.output.match(/error TS\d+/g)).toEqual(["error TS5102"]);
    expect(unlisted.output).toMatch(/TS6307: .*project '[^']*tsconfig\.json'/);
  });

  it.each<[object, string]>([
    [{ importsNotUsedAsValues: "error" }, "TS5023"],
    [{ target: "ES3" }, "TS6046"],
    [{ module: "None" }, "TS6046"],
    [{ paths: { a: "b" } }, "TS5063"],
  ])("fails on %o, with the error that tsc has", async (options, code) => {
    const { cli } = make({ "app.ts": "export const a = 1;\n" }, options);
    const [checked, built] = await Promise.all([cli("check"), cli("build")]);
    for (const { output, failed } of [checked, built]) {
      expect(output.match(/error TS\d+/g)).toEqual([`error ${code}`]);
      expect(output).toMatch(/tsconfig\.json\(\d+,\d+\)/);
      expect(failed).toBe(true);
    }
  });

  it("watch finds where an import leads after package.json has changed", async () => {
    const { write, watch } = make({
      "app.ts": `import { a } from "#a";\nexport const n: number = a;\n`,
      "one.ts": "export const a = 1;\n",
      "two.ts": "export const a = `2`;\n",
    });
    const leadsTo = (name: string) =>
      write("package.json", JSON.stringify({ type: "module", imports: { "#a": `./${name}.ts` } }));
    leadsTo("one");
    const { finds, stop } = watch();
    try {
      await finds([]);
      leadsTo("two");
      await finds(["app.ts(2,14) TS2322"]);
    } finally {
      stop();
    }
  });

  it("watch follows the files and the options of the project", async () => {
    const { write, dir, watch } = make({ "app.ts": "export const a: number = 1;\n" });
    const options = JSON.parse(fs.readFileSync(path.join(dir, "tsconfig.json"), "utf8"));
    delete options.files;
    options.exclude = ["out"];
    write("tsconfig.json", JSON.stringify(options));
    const { finds, stop } = watch();
    try {
      await finds([]);
      write("more.ts", "const unused = 1;\nexport const b: string = 2;\n");
      await finds(["more.ts(2,14) TS2322"]);
      options.compilerOptions.noUnusedLocals = true;
      write("tsconfig.json", JSON.stringify(options));
      await finds(["more.ts(1,7) TS6133", "more.ts(2,14) TS2322"]);
      write("more.ts", "export const b: string = `2`;\n");
      await finds([]);
      expect(fs.readFileSync(path.join(dir, "out/more.js"), "utf8")).toContain("`2`");
      // Named like the folder of installed packages, whose files 7 reads itself.
      const uses = (name: string) => `import { b } from "./${name}.js";\nexport const c = b;\n`;
      write("node_modules-list.ts", "export const b = 1;\n");
      await finds([]);
      write("app.ts", uses("node_modules-list"));
      await finds([]);
      write("node_modules-list.ts", "export const b: number = `3`;\n");
      await finds(["node_modules-list.ts(1,14) TS2322"]);
      fs.rmSync(path.join(dir, "node_modules-list.ts"));
      await finds(["app.ts(1,19) TS2307"]);
      write("node_modules-list.ts", "export const b = 4;\n");
      await finds([]);
      expect(fs.readFileSync(path.join(dir, "out/node_modules-list.js"), "utf8")).toContain("4");
    } finally {
      stop();
    }
  });

  it("doesn't write over the project's own files, nor what two of them would write", async () => {
    const js = "export const one = 1;\n";
    const { dir, cli } = make(
      {
        "j.js": js,
        "app.ts": `import { one } from "./j.js";\nexport const two = one + 1;\n`,
        "same.ts": "export const a = 1;\n",
        "same.tsx": "export const b = 1;\n",
      },
      { allowJs: true, outDir: undefined, rootDir: undefined, jsx: "preserve", sourceMap: true }
    );
    const jsx = make(
      { "same.ts": "export const a = 1;\n", "same.tsx": "export const b = 1;\n" },
      { jsx: "react-jsx", types: [], declaration: true }
    );
    const [inPlace, twice] = await Promise.all([cli("build"), jsx.cli("build")]);
    expect(inPlace.output.match(/TS5055/g)).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, "j.js"), "utf8")).toBe(js);
    expect(fs.existsSync(path.join(dir, "j.js.map"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "app.js"))).toBe(true);
    expect(twice.output.match(/TS5056: .*?\.(js|d\.ts)'/g)).toHaveLength(2); // one for each output
    expect(fs.existsSync(path.join(jsx.dir, "out"))).toBe(false);
  });

  it("reports an error that is in no file, and those of a file that doesn't parse alone", async () => {
    const generator = "export function* count() { yield 1; }\n";
    const old = make({ "app.ts": generator }, { lib: ["ES5"], types: [] });
    const broken = make({ "app.ts": `const a: string = 1;\nconst b = ;\nexport { a, b };\n` });
    const [lost, unparsed] = await Promise.all([old.cli("check"), broken.cli("check")]);
    expect(lost.output).toMatch(/error TS2318: .*'IterableIterator'|error TS2318: .*'Generator'/);
    expect(found(unparsed.output)).toEqual(["app.ts(2,11) TS1109"]);
  });

  it("holds the options against what the command writes", async () => {
    const texts = { "src/app.ts": `import { a } from "./a.ts";\nexport const b = a;\n` };
    const options = { allowImportingTsExtensions: true, declaration: true, rootDir: undefined };
    const { dir, cli } = make({}, options, ["src/app.ts"]);
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src/app.ts"), texts["src/app.ts"]);
    fs.writeFileSync(path.join(dir, "src/a.ts"), "export const a = 1;\n");
    const [check, build] = await Promise.all([cli("check"), cli("build")]);
    expect(check.output).not.toMatch(/error/);
    expect(build.output).toMatch(/TS5096/);
    fs.rmSync(path.join(dir, "out"), { recursive: true, force: true });
    const only = await cli("build", "--emitDeclarationOnly");
    expect(only.output).not.toMatch(/TS5096/);
  });

  it("writes JSON, a byte order mark and a string with any text as tsc does", async () => {
    const { dir, cli } = make(
      {
        "d.json": `{ "a": 1 }\n`,
        "app.ts": `import d from "./d.json" with { type: "json" };\nexport const text = "a@ts~b" + d.a;\n`,
      },
      { resolveJsonModule: true, declaration: true, emitBOM: true, sourceMap: true }
    );
    expect((await cli("build")).output).toBe("");
    expect(fs.readdirSync(path.join(dir, "out")).sort()).toEqual([
      "app.d.ts",
      "app.js",
      "app.js.map",
      "d.json",
    ]);
    const out = (name: string) => fs.readFileSync(path.join(dir, "out", name), "utf8");
    expect(out("app.js")).toMatch(/^\uFEFF[^\uFEFF]/);
    expect(out("app.d.ts")).toMatch(/^\uFEFF[^\uFEFF]/);
    expect(out("app.js")).toContain(`"a@ts~b"`);
    expect(JSON.parse(out("app.js.map")).sources).toEqual(["../app.ts"]);
  });

  /** A `typescript` in `dir` of its own: the project's files, and a platform package if `tsc` is given. */
  function installOther(dir: string, change: object, tsc?: (file: string) => void): void {
    const installed = path.join(dir, "node_modules/typescript");
    const real = fs.realpathSync(installed);
    fs.unlinkSync(installed);
    fs.mkdirSync(installed);
    for (const name of fs.readdirSync(real)) {
      if (name === "package.json" || name === "node_modules") continue;
      fs.symlinkSync(path.join(real, name), path.join(installed, name));
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8"));
    fs.writeFileSync(
      path.join(installed, "package.json"),
      JSON.stringify({ ...manifest, ...change })
    );
    if (!tsc) return;
    const name = `@typescript/typescript-${process.platform}-${process.arch}`;
    const platform = path.dirname(
      createRequire(path.join(real, "package.json")).resolve(`${name}/package.json`)
    );
    const copy = path.join(installed, "node_modules", name);
    fs.mkdirSync(path.join(copy, "lib"), { recursive: true });
    fs.copyFileSync(path.join(platform, "package.json"), path.join(copy, "package.json"));
    for (const file of fs.readdirSync(path.join(platform, "lib"))) {
      const [from, to] = [platform, copy].map((folder) => path.join(folder, "lib", file));
      if (/^tsc(\.exe)?$/.test(file)) tsc(to);
      else fs.symlinkSync(from, to);
    }
  }

  const script = (text: string) => (file: string) => fs.writeFileSync(file, text, { mode: 0o755 });
  /** A program that ends with an error. */
  const ending = (file: string) =>
    IS_WINDOWS
      ? fs.copyFileSync(path.join(process.env.SystemRoot!, "System32", "whoami.exe"), file)
      : script("#!/bin/sh\nexit 3\n")(file);
  it.each([
    [
      "an API that can't be used",
      { version: "7.0.2" },
      script(""),
      /TypeScript 7\.0\.2, which can't be asked/,
    ],
    [
      "no package for this machine",
      { name: "other" },
      undefined,
      /TypeScript 7\S+ without its package for/,
    ],
    [
      "a tsc that isn't a program",
      {},
      (file: string) => fs.writeFileSync(file, "", { mode: 0o644 }),
      IS_WINDOWS ? /can't be started \(spawn/ : /can't be started \(EACCES/,
    ],
    // On Windows, TypeScript probably tries its pipe until the time is up: it sees no exit meanwhile.
    ["a tsc that ends at once", {}, ending, /can't be started \(/],
  ] as const)(
    "has one with %s checked by TypeScript 6, and says so",
    async (_, change, tsc, why) => {
      const { dir, cli } = make({ "app.ts": "export const a: string = 1;\n" });
      installOther(dir, change, tsc);
      const { output } = await cli("check");
      expect(output).toMatch(/Checking with TypeScript 6\S+: the project has /);
      expect(output).toMatch(why);
      expect(found(output)).toEqual(["app.ts(1,14) TS2322"]);
    }
  );
});

/** Ends the TypeScript processes that this one has started, and waits until they have. */
function endProcesses(): void {
  const list =
    "Get-CimInstance Win32_Process | % { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.Name }";
  const { stdout } = IS_WINDOWS
    ? spawnSync("powershell", ["-NoProfile", "-Command", list], { encoding: "utf8" })
    : spawnSync("ps", ["-Ao", "pid=,ppid=,comm="], { encoding: "utf8" });
  const pids = stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([, parent, name]) => Number(parent) === process.pid && /tsc(\.exe)?$/.test(name))
    .map(([pid]) => Number(pid));
  expect(pids.length).toBeGreaterThan(0);
  for (const pid of pids) process.kill(pid, "SIGKILL");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
}

describe("a bundler plugin's check with TypeScript 7.1", { timeout: CLI_TIMEOUT }, () => {
  afterEach(stopApis);
  afterAll(stopApis);

  it("sees each edit, and starts again when the process has ended", () => {
    const { dir, write } = make({
      "app.ts": `import { one } from "./one.js";\nexport const a: number = one;\n`,
      "one.ts": "export const one = 1;\n",
    });
    const pipeline = createPipeline(path.join(dir, "tsconfig.json"), { strict: "incremental" });
    const codes = () => pipeline.strictTypecheck().map((d) => d.code);
    expect(codes()).toEqual([]);
    write("one.ts", "export const one = `1`;\n");
    pipeline.invalidate(path.join(dir, "one.ts"));
    expect(codes()).toEqual([2322]);
    // As when the system ends it. Nothing tells the API.
    endProcesses();
    expect(codes()).toEqual([2322]);
    endProcesses();
    write("one.ts", "export const one = 2;\n");
    pipeline.invalidate(path.join(dir, "one.ts"));
    expect(codes()).toEqual([]);
    write("one.ts", "export const one = 3;\n");
    pipeline.invalidate(path.join(dir, "one.ts"));
    expect(codes()).toEqual([]);
    fs.rmSync(path.join(dir, "one.ts"));
    pipeline.invalidate(path.join(dir, "one.ts"));
    expect(codes()).toContain(2307);
    write("one.ts", "export const one = 4;\n");
    pipeline.invalidate(path.join(dir, "one.ts"));
    expect(codes()).toEqual([]);
  });
});
