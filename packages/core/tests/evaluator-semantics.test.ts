/**
 * The compile-time evaluator against plain JavaScript: whatever value it gives
 * must be the one the program computes. Anything it can't work out must be an
 * error, because `staticAssert` and `comptime` trust a value.
 */
import { describe, expect, it, vi } from "vitest";
import * as ts from "typescript";
import type { ComptimeValue } from "../src/types.js";
import { ConstReads } from "../src/const-reads.js";
import { HygieneContext } from "../src/hygiene.js";
import { MacroContextImpl } from "../src/context.js";

/** `known`: the evaluator must give the value. `unknown`: it must give an error. */
type Case = [outcome: "known" | "unknown", expression: string, declarations?: string];

const PICK = "const pick = (x: number) => { if (x > 1) { return 10; } return x; };";
const CASES: Record<string, Case[]> = {
  "object literals": [
    ["known", "{ ...base, b: 2 }", "const base = { a: 1, b: 1 };"],
    ["known", "{ b: 2, ...base }", "const base = { a: 1, b: 1 };"],
    ["known", "{ a, b: 2 }", "const a = 1;"],
    ["known", "{ 1: 'x', 0x10: 'y', b: 2 }"],
    ["known", "{ [key]: 1, [1 + 1]: 2 }", "const key = 'z';"],
    ["known", "{ 'foo-bar': 1, b: 2 }"],
    ["known", "{ ...(false && { a: 1 }), ...null, ...undefined, b: 2 }"],
    ["unknown", "{ ...'ab' }"],
    ["unknown", "{ ...[1, 2] }"],
    ["unknown", "{ get a() { return 1; } }.a"],
    ["unknown", "{ a() { return 1; } }"],
    ["unknown", "{ ['__proto__']: 1 }"],
    ["unknown", "({ __proto__: { a: 1 } } as any).a"],
    ["unknown", "({} as any)['toString'] === undefined"],
    ["known", "({ a: 1 } as any)['b']"],
  ],
  "objects with a member that isn't known": [
    [
      "known",
      "config.retries",
      "const config = { retries: 3, get url() { return ''; }, now: Date.now() };",
    ],
    ["known", "config.retries", "const config = { retries: 3, url() { return ''; } };"],
    ["unknown", "config.url", "const config = { retries: 3, get url() { return ''; } };"],
    ["unknown", "config", "const config = { retries: 3, url() { return ''; } };"],
    ["unknown", "[config]", "const config = { nested: { url() { return ''; } } };"],
    ["unknown", "{ a: 1, ...rest }.a", "const rest: { a?: number } = JSON.parse('{\"a\":2}');"],
    ["unknown", "{ a: 1, [key]: 2 }.a", "const key = String('a');"],
  ],
  "function calls": [
    ["known", "pick(3)", PICK],
    ["known", "pick(1)", PICK],
    ["known", "f(2)", "const f = (x: number) => { if (x < 0) return -1; else return x + 1; };"],
    [
      "known",
      "f(1)",
      "const f = (x: number) => { let y; const z = x + 1; { const x = z; return x; } };",
    ],
    [
      "unknown",
      "sum(4)",
      "const sum = (n: number) => { let t = 0; for (let i = 0; i < n; i++) t += i; return t; };",
    ],
    ["unknown", "f(1)", "const f = (x: number) => { x = 5; return x; };"],
    ["unknown", "f(1)", "const f = (x: number) => { x++; return x; };"],
    ["unknown", "f([1])", "const f = (xs: number[]) => { xs.push(2); return xs.length; };"],
    ["unknown", "f(1)", "const f = (x: number) => { while (x < 3) { return 7; } return x; };"],
    ["unknown", "f(1)", "const f = (x: number) => { switch (x) { case 1: return 7; } return x; };"],
    ["unknown", "f(1)", "const f = (x: number) => { try { return 7; } finally { } };"],
    ["unknown", "f(1)", "const x = 9; const f = (n: number) => { { var x = n; } return x; };"],
    ["unknown", "f(5)", "const f = (x: number) => { var x: number; return x; };"],
    [
      "unknown",
      "g(5)",
      "const g = (x: number) => { const f = (c: boolean) => { if (c) { var x = 1; } return x; }; return f(false); };",
    ],
    [
      "unknown",
      "g(5)",
      "const g = (x: number) => { const f = () => { return x; for (var x of [1]) { } }; return f(); };",
    ],
    ["unknown", "g(5)", "const g = (b: number) => { const h = (a = b, b = 2) => a; return h(); };"],
    ["known", "comptime(() => 1)", "const comptime = (f: () => number) => 5;"],
    [
      "unknown",
      "guard(-1)",
      "const guard = (x: number) => { if (x < 0) { throw new Error('no'); } return x; };",
    ],
    [
      "known",
      "guard(1)",
      "const guard = (x: number) => { if (x < 0) { throw new Error('no'); } return x; };",
    ],
    ["known", "leak(10)", "const x = 1; const a = x + 1; const leak = (x: number) => a + 0 * x;"],
    ["known", "f(1)", "const f = (n: number, m = n + 4) => n + m;"],
    ["known", "f(1, undefined)", "const f = (n: number, m = 5) => n + m;"],
    ["known", "f(1, 2, 3)", "const f = (n: number, ...rest: number[]) => rest.length;"],
    ["unknown", "f({ a: 1 })", "const a = 2; const f = ({ a }: { a: number }) => a;"],
    [
      "unknown",
      "f([3])",
      "const a = 2; const f = (xs: number[]) => { const [a] = xs; return a; };",
    ],
    [
      "unknown",
      "f()",
      "const later = 1; const f = () => { const v = later; const later = 2; return v; };",
    ],
    [
      "known",
      "f()",
      "const f = () => { const get = () => later; const later = 2; return get(); };",
    ],
    ["known", "fact(5)", "const fact = (n: number): number => (n <= 1 ? 1 : n * fact(n - 1));"],
    [
      "known",
      "f(5)",
      "const f = (n: number): number => { const go = (k: number): number => (k < 1 ? 0 : k + go(k - 1)); return go(n); };",
    ],
    ["unknown", "forever(1)", "const forever = (n: number): number => forever(n + 1);"],
    ["unknown", "typeof f(1)", "const f = async (x: number) => x;"],
    [
      "unknown",
      "f(1)",
      "const g = () => 1; const f = (x: number) => { return g(); function g() { return x + 1; } };",
    ],
    ["known", "((x: number) => { const k = () => x; return ((x: number) => k())(2); })(1)"],
  ],
  "constants the file uses": [
    ["unknown", "count", "let count = 1; count = 2;"],
    ["known", "limits.max", "const limits = { max: 1 }; type limits = string;"],
    [
      "known",
      "shadowed.max",
      "const shadowed = { max: 1 }; { const shadowed = { max: 2 }; shadowed.max = 3; }",
    ],
    // A name for the constant's own object is a use of it, whichever of the two is asked for.
    ["unknown", "alias.max", "const limits = { max: 1 }; const alias = limits;"],
    ["unknown", "outer.inner.max", "const inner = { max: 1 }; const outer = { inner };"],
    ["known", "outer.inner.max", "const inner = { max: 1 } as const; const outer = { inner };"],
    // The way out has to be `as const`: a cast or a readonly type doesn't say it.
    [
      "unknown",
      "names.length",
      "const names: readonly string[] = ['a']; const use = (n: readonly string[]) => n; use(names);",
    ],
    [
      "known",
      "limits.max",
      "const limits = { max: 1 } as const satisfies { max: number }; const use = (l: object) => l; use(limits);",
    ],
    [
      "unknown",
      "limits.max",
      "const limits: { max: number } = { max: 1 } as const; limits.max = 9;",
    ],
    // `this` in the object is another name for it.
    ["known", "o.n", "const o = { n: 1, get() { return this.n; } };"],
    ["unknown", "o.n", "const o = { n: 1, self() { return this; } };"],
    ["known", "o.n", "const o = { n: 1, self() { return this; } } as const;"],
    ["unknown", "o.n", "const o = { n: 1, get next() { return this.n++; } };"],
    ["unknown", "o.n", "const o = { n: 1, get next() { return (this as any).n++; } } as const;"],
    ["unknown", "o.l.length", "const o = { l: [1], add() { this.l.push(2); } } as const;"],
    ["known", "o.n", "const o = { n: 1, other: new (class { n = 1; up() { this.n++; } })() };"],
    // Members that evaluation doesn't know go by their type.
    ["known", "o.n", "const o = { n: 1, now: Date.now() }; const later = o.now + 1;"],
    [
      "unknown",
      "o.n",
      "const o = { n: 1, at: new Date(0) }; const use = (d: Date) => d; use(o.at);",
    ],
    ["unknown", "o.n", "const o = { n: 1, f: () => 1 }; const { f } = o;"],
    ["unknown", "o.n", "const o = { n: 1, f: () => 1 }; o.f();"],
    [
      "unknown",
      "o.a.length",
      "const o: any = { a: ['a'], b: { c: 1 } }; const f = (k: string) => o[k].map((x: any, i: any, all: any) => all.push('b'));",
    ],
    [
      "unknown",
      "o.b.n",
      "function up(this: any) { this.n = 9; } const o: any = { a: ['a'], b: { n: 1, includes: up } }; const f = (k: string) => o[k].includes('a'); f('b');",
    ],
    // A method the value doesn't have: an extension's, which is given the object.
    ["unknown", "o.n", "const o: any = { n: 1 }; o.bump();"],
    ["unknown", "os[0].n", "const os: any = [{ n: 1 }]; os[0].bump();"],
    // An object that a function makes can hold the function's locals.
    [
      "unknown",
      "o.n",
      "const mk = () => ({ n: 0, get next() { return ++this.n; } }); const o = mk(); o.next;",
    ],
    [
      "known",
      "f(1)",
      "const o = { n: 1, get two() { return 2; } }; const f = (x: number) => o.n + x;",
    ],
    [
      "unknown",
      "o.l.length",
      "const mk = () => { const l = [1]; return { l, get next() { l.push(2); return 1; } }; }; const o = mk(); o.next;",
    ],
    [
      "unknown",
      "o.l.length",
      "const mk = () => { const l = [1]; return { l, add: () => { l.push(2); } }; }; const o = mk(); o.add();",
    ],
  ],
  names: [
    ["known", "undefined"],
    ["known", "[undefined, null]"],
    ["unknown", "first", "const first: any = second; const second: any = first;"],
    ["unknown", "E.B", "enum E { A, B }"],
    ["unknown", "a", "const { a } = { a: 1 };"],
    ["unknown", "f(5)", "const f = (k: number) => Infinity;"],
    ["known", "f(5)", "const f = (undefined: any) => undefined;"],
  ],
  Math: [
    ["known", "Math.max(1, 2, 3)"],
    ["known", "Math.PI"],
    [
      "unknown",
      "Math.max(1, 2)",
      "const Math = { max: (...xs: number[]) => { let t = 0; for (const x of xs) t += x; return t; } };",
    ],
    ["known", "Math.max(1, 2)", "const Math = { max: (a: number, b: number) => a + b };"],
    [
      "known",
      "f({ max: (a: number, b: number) => a + b })",
      "const f = (Math: any) => Math.max(1, 2);",
    ],
    ["unknown", "Math.max('3' as any, 1)"],
    ["unknown", "typeof Math.toString"],
    ["unknown", "typeof Math.constructor"],
  ],
  "strings and arrays": [
    ["known", "[null].includes(null)"],
    ["known", "[undefined].includes(undefined)"],
    ["known", "[0 / 0].includes(0 / 0)"],
    ["known", "[1, 2].includes(1, 1)"],
    ["known", "[1, 2].includes(2, -1)"],
    ["known", "[1, '1'].includes('1')"],
    ["known", "([[1]] as any).includes(1)"],
    ["unknown", "[a].includes(a)", "const a = [1];"],
    ["known", "'abc'.includes('a', 1)"],
    ["known", "'abc'.startsWith('b', 1)"],
    ["known", "'abc'.endsWith('b', 2)"],
    ["known", "'abc'.includes('b')"],
    ["unknown", "'null'.includes(null as any)"],
    ["unknown", "('undefined' as any).includes()"],
    ["known", "[1, 2][1]"],
    ["known", "[1, 2][1.5]"],
    ["known", "[1, 2][-1]"],
    ["known", "[1, 2][5]"],
    ["unknown", "[1, , 2].length"],
    ["known", "`${1.5}|${true}|${null}|${[1, [2, null]]}`"],
    ["known", "`${{ a: 1 }}`"],
    ["unknown", "`${{ toString: () => 'x' }}`"],
    ["unknown", "`${[{ toString: () => 'x' }]}`"],
    ["unknown", "`${() => 1}`"],
    ["known", "'a' + 1 + 2"],
    ["unknown", "'a' + ({ toString: () => 'x' } as any)"],
  ],
  operators: [
    ["known", "-5 % 3"],
    ["known", "-1 >>> 0"],
    ["known", "1 / 0"],
    ["known", "-0"],
    ["known", "0 ?? 5"],
    ["known", "'' || 'x'"],
    ["known", "typeof null"],
    ["known", "typeof (() => 1)"],
    ["unknown", "(1, 2)"],
    ["unknown", "1n + 2n"],
  ],
};

const LIMITS = ["limits", "{ max: 1, tags: ['a'], tls: { min: 1 } }"] as const;
const NAMES = ["names", "['a', 'b']"] as const;
const FLAGS = ["flags", "{ beta: true, dark: false }"] as const;
const ROWS = ["rows", "[{ n: 1, tags: ['a'] }, { n: 2, tags: ['b'] }]"] as const;

/**
 * What a use of a constant does to it, by the rule in `const-reads.ts`.
 * `reads`: it is known. `other`: only with `as const`. `writes`: never.
 */
const USES: Record<
  "reads" | "other" | "writes",
  [constant: readonly [name: string, initializer: string], ...uses: string[]][]
> = {
  reads: [
    [
      LIMITS,
      "const m = limits.max + 1;",
      "const { max } = { max: limits.max };",
      "`${limits.max}`; limits['max']; limits.tls!.min; (limits as any).max;",
      "limits.tags.length; limits.tags[0]; limits.tags.at(-1); limits.tags.includes('a');",
      "for (const t of limits.tags) { t; }",
      "const { min } = limits.tls; const copy = { ...limits.tls, min: 2 };",
      "const get = (k: 'a' | 'b') => ({ a: 1, b: 2 })[k] + limits.max;",
      "'max' in limits;",
      "console.log('limits:', limits);",
      "type L = typeof limits; type K = keyof typeof limits;",
    ],
    [
      NAMES,
      "const get = (i: number) => names[i];",
      "names.indexOf('a'); names.lastIndexOf('a'); names.join();",
      "for (const n of names) { n; }",
      "const more = [...names, 'c']; more.push('d'); Math.max(...names.map(Number));",
      "const [first, ...rest] = names; rest.push('c');",
      "new Set(names).add('c');",
      "names.map((n) => n.length); names.filter(Boolean); names.some((n, i) => i > 1);",
      "names.reduce((sum, n, i) => sum + n.length + i, 0);",
      "const size = (n: string) => n.length; names.map(size);",
      "function size(n: string) { return n.length; } names.map(size);",
      "names.slice().reverse(); [...names].sort(); names.toSorted();",
      "names.concat('c').push('d');",
    ],
    [
      FLAGS,
      "const on = (k: 'beta' | 'dark') => flags[k];",
      "for (const k in flags) { k; }",
      "for (const [k, v] of Object.entries(flags)) { k; v; }",
      "Object.keys(flags).push('c'); Object.values(flags).includes(true);",
      "const copy = { ...flags, dark: true }; copy.beta = false;",
      "const { beta } = flags; const { ...rest } = flags; rest.beta = false;",
    ],
    [
      ROWS,
      "rows.length; rows[0].n; rows[1].tags[0]; rows.at(-1)!.n;",
      "for (let i = 0; i < rows.length; i++) { rows[i].n; rows[i].tags.length; }",
      "for (const t of rows[0].tags) { t; }",
      "const tags = (i: number) => rows[i].tags.map((t) => t.length);",
    ],
  ],
  other: [
    [
      LIMITS,
      "const alias = limits;",
      "const holder = { limits };",
      "const holder = { l: limits };",
      "const use = (l: object) => l; use(limits);",
      "const use = (l: object) => l; use(limits.tls);",
      "const use = (l: string) => l; use(limits as unknown as string);",
      "const get = () => limits;",
      "const get = (k: 'max' | 'tags') => limits[k];",
      "const { tags } = limits;",
      "const copy = { ...limits };",
      "for (const v of Object.values(limits)) { v; }",
      "Object.assign({}, limits);",
      "const Object = { keys: (x: any) => x }; Object.keys(limits.tls);",
      "JSON.stringify(limits);",
      "`${limits}`;",
      "const console = { log: (x: any) => x }; console.log(limits);",
      "new Map([['a', limits]]);",
      "limits ?? 1;",
      "limits.toString();",
    ],
    [
      NAMES,
      "const use = (n: unknown) => n; use(names);",
      "names.map((n, i, all) => all.length);",
      "names.reduce((a, b, i, all) => a + all.length, '');",
      "names.map((...a: any[]) => a.length);",
      "names.map(function () { return arguments.length; });",
      "let size: any = (n: string) => n.length; names.map(size);",
      "const Boolean: any = (...a: any[]) => a.length; names.filter(Boolean);",
      "const method: any = 'at'; (names as any)[method](0);",
      "names.valueOf();",
    ],
    [
      ROWS,
      "for (const row of rows) { row.n; }",
      "rows.map((r) => r.n);",
      "rows.find((r) => r.n === 1)?.n;",
      "const copy = [...rows];",
      "const first = rows.at(0);",
      "const [first] = rows;",
      "rows.slice(); rows.toSorted((a, b) => a.n - b.n); new Set(rows);",
    ],
  ],
  writes: [
    [
      LIMITS,
      "limits.max = 9;",
      "(limits as any).max = 9;",
      "limits['max']++;",
      "--limits!.tls.min;",
      "delete (limits as any).max;",
      "[limits.max] = [9];",
      "({ a: limits.max } = { a: 9 });",
      "[...limits.tags] = ['z', 'y'];",
      "for (limits.max of [7, 9]) { }",
      "const raise = (n: number) => { limits.max = n; };",
      "const set = (k: string) => { (limits as any)[k] = 9; };",
      "limits.tags.push('b');",
      "limits.tags['push']('b');",
      "(limits.tags.push as any)('b');",
      "limits.tags.push.call(limits.tags, 'b');",
      "limits.tags.length = 0;",
      "Object.assign(limits, { max: 9 });",
      "Object.assign(limits.tls, { min: 9 });",
      "Object.defineProperty(limits, 'max', { value: 9 });",
      "Reflect.set(limits, 'max', 9);",
    ],
    [
      NAMES,
      "names.push('c');",
      "names.pop();",
      "names.shift();",
      "names.unshift('z');",
      "names.splice(0, 1);",
      "names.sort();",
      "names.reverse();",
      "names.fill('z');",
      "names.copyWithin(0, 1);",
      "names[0] = 'z';",
      "names.map((n, i) => (names[i] = n));",
    ],
    [
      ROWS,
      "rows[0].n = 9;",
      "rows.at(0)!.n = 9;",
      "const f = (i: number) => rows[i].tags.push('z');",
    ],
  ],
};

for (const [use, constants] of Object.entries(USES)) {
  for (const asConst of [false, true]) {
    const outcome = use === "reads" || (use === "other" && asConst) ? "known" : "unknown";
    CASES[`${use}, ${asConst ? "as const" : "plain"}`] = constants.flatMap(
      ([[name, value], ...uses]) =>
        uses.map((text): Case => {
          const declaration = `const ${name} = ${value}${asConst ? " as const" : ""};`;
          return [outcome, `[${name}]`, `${declaration} ${text}`];
        })
    );
  }
}

const flat = Object.entries(CASES).flatMap(([group, cases]) =>
  cases.map(([outcome, expression, declarations = ""]) => ({
    group,
    outcome,
    expression,
    declarations,
  }))
);

// One program: each case sits in a function of its own, so names don't clash.
const source = flat
  .map((c, i) => `function case${i}() { ${c.declarations}\n return (${c.expression}); }`)
  .join("\n");
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  types: [],
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
};

function contextFor(text: string, packages: Record<string, string> = {}): MacroContextImpl {
  const file = ts.createSourceFile("/cases.ts", text, ts.ScriptTarget.ES2022, true);
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile.bind(host);
  const libDirectory = host.getDefaultLibLocation!();
  host.getCurrentDirectory = () => "/";
  host.fileExists = (name) => name === "/cases.ts" || name in packages;
  host.readFile = (name) => (name.startsWith(libDirectory) ? readFile(name) : packages[name]);
  host.directoryExists = () => true;
  host.realpath = undefined;
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, target) =>
    name === "/cases.ts" ? file : getSourceFile(name, target);
  const program = ts.createProgram(["/cases.ts"], options, host);
  return new MacroContextImpl(
    program,
    program.getTypeChecker(),
    file,
    ts.factory,
    undefined as unknown as ts.TransformationContext,
    new HygieneContext()
  );
}

function returned(ctx: MacroContextImpl, name: string): ts.Expression {
  const fn = ctx.sourceFile.statements.find(
    (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name
  )!;
  return (fn.body!.statements.at(-1) as ts.ReturnStatement).expression!;
}

function toJs(value: ComptimeValue): unknown {
  switch (value.kind) {
    case "null":
      return null;
    case "undefined":
      return undefined;
    case "array":
      return value.elements.map(toJs);
    case "object":
      return Object.fromEntries([...value.properties].map(([k, v]) => [k, toJs(v)]));
    case "function":
    case "type":
    case "error":
      throw new Error(`not a plain value: ${value.kind}`);
    default:
      return value.value;
  }
}

function inPlainJs(index: number): { value: unknown } | { thrown: unknown } {
  const { declarations, expression } = flat[index];
  const js = ts.transpileModule(`function run() { ${declarations}\n return (${expression}); }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  try {
    return { value: (new Function(`${js}\nreturn run();`) as () => unknown)() };
  } catch (thrown) {
    return { thrown };
  }
}

describe("compile-time evaluation agrees with JavaScript", () => {
  const ctx = contextFor(source);
  for (const [i, c] of flat.entries()) {
    it(`${c.group}: ${c.declarations} ${c.expression} is ${c.outcome}`, () => {
      const result = ctx.evaluate(returned(ctx, `case${i}`));
      if (c.outcome === "unknown") {
        expect(result).toMatchObject({ kind: "error" });
        return;
      }
      expect(result.kind === "error" ? result.message : "").toBe("");
      const js = inPlainJs(i);
      expect(js).toHaveProperty("value");
      expect(toJs(result)).toStrictEqual((js as { value: unknown }).value);
    });
  }
});

describe("isComptime", () => {
  const constant = (text: string): boolean => {
    const ctx = contextFor(`function f() { ${text} }`);
    return ctx.isComptime(returned(ctx, "f"));
  };

  it("is false for constants that depend on each other", () => {
    expect(constant("const a: any = b; const b: any = a; return a;")).toBe(false);
  });

  it("follows one constant used twice", () => {
    expect(constant("const a = 1; const b = a + a; return b + a;")).toBe(true);
  });

  it("is false for literals evaluate() has no value for", () => {
    expect(constant("return 1n;")).toBe(false);
    expect(constant("return /a/;")).toBe(false);
  });

  it("is false for expressions evaluate() gives an error for", () => {
    expect(constant("return (1, 2);")).toBe(false);
    expect(constant("let a = 1; return ++a;")).toBe(false);
    expect(constant("return { ['a' + g()]: 1 };")).toBe(false);
  });
});

it("a constant passed to a macro that evaluates it is still known", () => {
  const ctx = contextFor(
    `import { comptime as ct, pipe } from "@typesugar/macros";
     import { comptime } from "elsewhere";
     const read = { max: 1 }; ct(read);
     const piped = { max: 1 }; pipe(piped);
     const other = { max: 1 }; comptime(other);
     function f() { return read.max; }
     function g() { return piped.max; }
     function h() { return other.max; }`,
    {
      "/node_modules/@typesugar/macros/index.d.ts":
        "export declare function comptime<T>(x: T): T; export declare function pipe<T>(x: T): T;",
      "/node_modules/elsewhere/index.d.ts": "export declare function comptime<T>(x: T): T;",
    }
  );
  expect(ctx.evaluate(returned(ctx, "f"))).toEqual({ kind: "number", value: 1 });
  expect(ctx.evaluate(returned(ctx, "g"))).toMatchObject({ kind: "error" });
  expect(ctx.evaluate(returned(ctx, "h"))).toMatchObject({ kind: "error" });
});

it("as const inside comptime marks its value as fixed", () => {
  const ctx = contextFor(
    `import { comptime } from "typesugar"; const use = (x: unknown) => {};
     const a = comptime(() => [{ n: 1 }] as const); for (const x of a) use(x);
     const b = comptime([{ n: 1 }] as const); use(b);
     const c = comptime(() => [{ n: 1 }]); for (const x of c) use(x);
     function f() { return a.length; } function g() { return b.length; } function h() { return c.length; }`
  );
  expect(ctx.evaluate(returned(ctx, "f"))).toEqual({ kind: "number", value: 1 });
  expect(ctx.evaluate(returned(ctx, "g"))).toMatchObject({ kind: "error" });
  expect(ctx.evaluate(returned(ctx, "h"))).toMatchObject({ kind: "error" });
});

it("the expression being evaluated may use the constant in any way", () => {
  const ctx = contextFor(`const names = ["a"]; function f() { return names; }`);
  expect(ctx.evaluate(returned(ctx, "f"))).toMatchObject({ kind: "array" });
});

it("a write inside one expression counts in the next", () => {
  const ctx = contextFor(
    `const limits = { max: 1 }; const m = limits.max;
     function f() { return m > (limits.max = 9); } function g() { return limits.max; } function h() { return m; }`
  );
  for (const name of ["f", "g", "h"]) {
    expect(ctx.evaluate(returned(ctx, name))).toMatchObject({ kind: "error" });
  }
});

it("the error names the line, and as const only where it helps", () => {
  const why = (declarations: string): string => {
    const ctx = contextFor(`${declarations}\nfunction f() { return c.n; }`);
    const result = ctx.evaluate(returned(ctx, "f"));
    return result.kind === "error" ? result.message.replace(/^.*time: /, "") : "";
  };
  const use = "const use = (x: unknown) => x;";
  expect(why(`${use} const c = { n: 1 };\nuse(c);\n`)).toBe(
    "line 2 may change it; 'as const' marks it as fixed"
  );
  expect(why(`${use} const c = { n: 1 };\nuse(c);\nc.n = 2;`)).toBe("line 3 changes it");
  const make = `${use} const make = () => ({ n: 1 });`;
  expect(why(`${make} const c = make();\nuse(c);`)).toBe(
    "line 2 may change it; '{ ...x } as const' makes a copy that is fixed"
  );
  expect(why(`${make} const c = { ...make() } as const;\nuse(c);`)).toBe("");
  expect(why("const c = {\n n: 1, up() { this.n++; } } as const;")).toBe(
    "line 2 changes it through 'this'; move the value into a constant of its own"
  );
});

it("a namespace's constant is written to by its full name", () => {
  const ctx = contextFor(
    `namespace A {
       export const lim = { max: 1 } as const; export const other = { max: 1 };
       const values = [lim.max, other.max];
     }
     (A.lim as any).max = 9; A.other.max;`
  );
  const { body } = ctx.sourceFile.statements[0] as ts.ModuleDeclaration;
  const last = (body as ts.ModuleBlock).statements.at(-1) as ts.VariableStatement;
  const values = last.declarationList.declarations[0].initializer as ts.ArrayLiteralExpression;
  expect(ctx.evaluate(values.elements[0])).toMatchObject({ kind: "error" });
  expect(ctx.evaluate(values.elements[1])).toEqual({ kind: "number", value: 1 });
});

it("only typesugar's own comptime is the macro", () => {
  const ctx = contextFor(
    `import { comptime as real } from "typesugar"; import { comptime } from "./mine";
     function f() { return real(() => 1); } function g() { return comptime(() => 1); }`
  );
  expect(ctx.evaluate(returned(ctx, "f"))).toEqual({ kind: "number", value: 1 });
  expect(ctx.evaluate(returned(ctx, "g"))).toMatchObject({ kind: "error" });
  const declared = contextFor(
    "declare function comptime(f: any): number; function f() { return comptime(() => 1); }"
  );
  expect(declared.evaluate(returned(declared, "f"))).toMatchObject({ kind: "error" });
});

describe("large input", () => {
  it("the uses of a constant are checked once, however often it is read", () => {
    const check = vi.spyOn(ConstReads.prototype, "whyUnknown");
    const ctx = contextFor(
      `const T = [0, 1]; const f = (n: number): number => (n < 2 ? T[n] : f(n - 1) + f(n - 2));
       function g() { return f(10); }`
    );
    expect(ctx.evaluate(returned(ctx, "g"))).toEqual({ kind: "number", value: 55 });
    expect(check).toHaveBeenCalledTimes(1);
    check.mockRestore();
  });

  it("a helper that takes too many steps is an error, and the next expression isn't", () => {
    const ctx = contextFor(
      `const fib = (n: number): number => (n < 2 ? n : fib(n - 1) + fib(n - 2));
       function f() { return fib(60); } function g() { return fib(10); }`
    );
    expect(ctx.evaluate(returned(ctx, "f"))).toMatchObject({ kind: "error" });
    expect(ctx.evaluate(returned(ctx, "g"))).toEqual({ kind: "number", value: 55 });
  });

  const chain = (n: number, next: (previous: string) => string): string =>
    Array.from({ length: n }, (_, i) => `const z${i + 1} = ${next(`z${i}`)};`).join("\n");

  it("a chain of constants too deep to follow is an error, not a crash", () => {
    const ctx = contextFor(
      `const z0 = [1]; ${chain(20_000, (z) => z)} function f() { return z20000; }`
    );
    expect(ctx.evaluate(returned(ctx, "f"))).toMatchObject({ kind: "error" });
    expect(ctx.isComptime(returned(ctx, "f"))).toBe(false);
    // Nothing is left over from the abandoned call.
    const short = contextFor("const z0 = [1]; const z1 = z0.length; function f() { return z1; }");
    expect(short.evaluate(returned(short, "f"))).toEqual({ kind: "number", value: 1 });
  });

  it("a constant used twice at every step is worked out once", () => {
    const ctx = contextFor(
      `const z0 = 1; ${chain(60, (z) => `${z} + ${z}`)} function f() { return z60; }`
    );
    expect(ctx.isComptime(returned(ctx, "f"))).toBe(true);
    expect(ctx.evaluate(returned(ctx, "f"))).toEqual({ kind: "number", value: 2 ** 60 });
  });
});
