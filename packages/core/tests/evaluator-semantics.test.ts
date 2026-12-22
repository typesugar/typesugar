/**
 * The compile-time evaluator against plain JavaScript: whatever value it gives
 * must be the one the program computes. Anything it can't work out must be an
 * error, because `staticAssert` and `comptime` trust a value.
 */
import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import type { ComptimeValue } from "../src/types.js";
import { HygieneContext } from "../src/hygiene.js";
import { MacroContextImpl } from "../src/context.js";

/** `known`: the evaluator must give the value. `unknown`: it must give an error. */
type Case = [outcome: "known" | "unknown", expression: string, declarations?: string];

const PICK = "const pick = (x: number) => { if (x > 1) { return 10; } return x; };";
const LIMITS = "const limits = { max: 1, tags: ['a'] };";
const ROWS = "const rows = [{ path: '/', n: 1 }, { path: '/b', n: 2 }];";
const NAMES = "const names = ['a', 'b'];";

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
  "constants the file changes": [
    ["unknown", "limits.max", `${LIMITS} limits.max = 9;`],
    ["unknown", "limits.max", `${LIMITS} (limits as any).max = 9;`],
    ["unknown", "limits.max", `${LIMITS} limits["max"]++;`],
    ["unknown", "limits.max", `${LIMITS} delete (limits as any).max;`],
    ["unknown", "limits.max", `${LIMITS} [limits.max] = [9];`],
    ["unknown", "limits.max", `${LIMITS} ({ a: limits.max } = { a: 9 });`],
    ["unknown", "limits.max", `${LIMITS} for (limits.max of [7, 9]) { }`],
    ["unknown", "limits.max", `${LIMITS} Object.assign(limits, { max: 9 });`],
    ["unknown", "limits.max", `${LIMITS} const alias = limits; alias.max = 9;`],
    ["unknown", "limits.max", `${LIMITS} const holder = { limits }; holder.limits.max = 9;`],
    [
      "unknown",
      "limits.max",
      `${LIMITS} const raise = (l: { max: number }) => { l.max = 9; }; raise(limits);`,
    ],
    ["unknown", "limits.tags.length", `${LIMITS} limits.tags.push('b');`],
    ["unknown", "limits.tags.length", `${LIMITS} const { tags } = limits; tags.push('b');`],
    ["unknown", "limits.tags.length", `${LIMITS} const copy = { ...limits }; copy.tags.push('b');`],
    ["unknown", "names.length", `${NAMES} names.push('c');`],
    ["unknown", "names[0]", `${NAMES} names["reverse"]();`],
    ["unknown", "names.length", `${NAMES} names.forEach((n, i, all) => { all[i + 2] = n; });`],
    ["unknown", "names.length", `${NAMES} names.length = 0;`],
    ["unknown", "rows[0].n", "const rows = [{ n: 1 }]; rows.forEach((row) => { row.n = 9; });"],
    ["unknown", "rows[0].n", "const rows = [{ n: 1 }]; for (const row of rows) row.n = 9;"],
    [
      "unknown",
      "inner.max",
      "const inner = { max: 1 }; const outer = { inner }; outer.inner.max = 9;",
    ],
    [
      "unknown",
      "outer.inner.max",
      "const inner = { max: 1 }; const outer = { inner }; inner.max = 9;",
    ],
    ["unknown", "count", "let count = 1; count = 2;"],
    ["unknown", "limits.tags.length", `${LIMITS} Object.freeze(limits).tags.push('b');`],
    [
      "unknown",
      "limits.tags.length",
      `${LIMITS} const frozen = Object.freeze(limits); frozen.tags.push('b');`,
    ],
    [
      "unknown",
      "limits.max",
      `${LIMITS} const tag = (_: any, l: any) => { l.max = 9; }; tag\`${"$"}{limits}\`;`,
    ],
    [
      "unknown",
      "limits.max",
      `${LIMITS} const raise = (l: any) => { l.max = 9; }; raise(limits as never);`,
    ],
    [
      "unknown",
      "limits.max",
      `${LIMITS} const raise = (l: any) => { l.max = 9; }; raise(limits as unknown as string);`,
    ],
    [
      "unknown",
      "limits.max",
      `${LIMITS} JSON.stringify([limits], (k, v) => { if (v.max) v.max = 9; return v; });`,
    ],
    ["unknown", "limits.max", `${LIMITS} let l = limits; l.max = 9;`],
    [
      "unknown",
      "limits.tags.length",
      `${LIMITS} for (const v of Object.values(limits)) { if (Array.isArray(v)) v.push('b'); }`,
    ],
    ["unknown", "limits.tags.length", `${LIMITS} const { ...rest } = limits; rest.tags.push('b');`],
    ["unknown", "names.length", `${NAMES} names.forEach((...a: any[]) => a[2].push('c'));`],
    [
      "unknown",
      "names.length",
      `${NAMES} const add: any = (x: any, i: any, all: any) => { all[5] = 1; }; names.forEach(add);`,
    ],
    [
      "unknown",
      "names.length",
      `${NAMES} names.forEach(function () { arguments[2].length = 0; });`,
    ],
    ["unknown", "names.length", `${NAMES} (names.valueOf() as any).push('c');`],
    [
      "unknown",
      "names.length",
      `${NAMES} Array.from(names, function (this: string[]) { this.push('c'); }, names);`,
    ],
    ["unknown", "rows[0].n", `${ROWS} rows.find((r) => r.n === 1)!.n = 9;`],
    ["unknown", "rows[0].n", `${ROWS} rows.filter((r) => r.n)[0].n = 9;`],
    ["unknown", "rows[0].n", `${ROWS} const all = rows.map((r) => r); all[0].n = 9;`],
    ["unknown", "rows[0].n", `${ROWS} rows.map(({ ...r }) => r); rows.forEach((r) => { r.n++; });`],
    // Members that change the object when they are read or called.
    [
      "unknown",
      "o.u",
      "const o: any = { u: undefined, get url() { return (this.u ??= 'x'); } }; o.url;",
    ],
    [
      "unknown",
      "o.n",
      "const o = { n: 1, get next() { this.n++; return this.n; } }; const { next } = o;",
    ],
    ["unknown", "o.n", "const o = { n: 1, toString() { this.n++; return ''; } }; `${o}`;"],
    ["unknown", "o.n", "const o = { n: 1, toJSON() { this.n++; return ''; } }; JSON.stringify(o);"],
    ["unknown", "o.n", "const o: any = { n: 1, map() { this.n++; } }; o.map();"],
    [
      "unknown",
      "o.n",
      "function bump(this: any) { this.n++; return ''; } const o = { n: 1, toString: bump }; `${o}`;",
    ],
    [
      "unknown",
      "o.n",
      "function bump(this: any) { this.n++; } const o = { n: 1, bump }; o.bump();",
    ],
    [
      "unknown",
      "inner.n",
      "const inner = { n: 1 }; const o = { inner, get url() { return this.inner.n++; } }; o.url;",
    ],
    // Copies that share members.
    [
      "unknown",
      "limits.tags.length",
      `${LIMITS} const t: any = {}; Object.assign(t, limits); t.tags.push('b');`,
    ],
    [
      "unknown",
      "limits.max",
      `${LIMITS} const t: any = {}; Object.assign(t, { limits }); t.limits.max = 9;`,
    ],
    [
      "unknown",
      "inner.tags.length",
      "const inner = { a: 1, tags: ['a'] }; const o: { a: number } = inner; const c: any = { ...o }; c.tags.push('z');",
    ],
    [
      "unknown",
      "inner.tags.length",
      "const inner = { a: 1, tags: ['a'] }; const o: {} = inner; (Object.values(o)[1] as any).push('z');",
    ],
    ["unknown", "rows[0].n", `${ROWS} (rows.map(Object)[0] as any).n = 9;`],
    ["unknown", "rows[0].n", `${ROWS} rows.toSorted((a, b) => { a.n = 9; return 0; });`],
    [
      "unknown",
      "inner.max",
      "const inner = { max: 1 }; const fixed = { inner } as const; const raise = (l: any) => { l.max = 9; }; raise(fixed.inner);",
    ],
    [
      "unknown",
      "inner.max",
      "const inner = { max: 1 }; const fixed = { inner } as const; const { inner: q } = fixed; q.max = 9;",
    ],
    // Calls that are easy to miss.
    ["unknown", "rows[0].n", `${ROWS} rows.forEach(function (this: void, r) { r.n = 9; });`],
    [
      "unknown",
      "rows[0].n",
      `${ROWS} function up(this: void, r: any) { r.n = 9; } rows.forEach(up);`,
    ],
    [
      "unknown",
      "names.length",
      `${NAMES} names.forEach(function (this: void, n, i, all) { if (all.length < 5) all.push('x'); });`,
    ],
    ["unknown", "names.length", `${NAMES} (names.push as any)('c');`],
    [
      "unknown",
      "limits.tags.length",
      `${LIMITS} (limits.tags.push as (x: string) => number)('c');`,
    ],
    [
      "unknown",
      "names.length",
      `${NAMES} const n: { push: unknown } = names; (n.push as any).call(n, 'c');`,
    ],
    [
      "unknown",
      "b.n",
      "function inc(this: any) { this.n = 9; } const a = { n: 1, go() {} }; const b: typeof a = { n: 1, go: inc }; b.go();",
    ],
    [
      "unknown",
      "o.n",
      "function inc(this: any) { this.n = 9; } const o = { n: 1, go() {}, ...(Math.max(1, 2) > 1 && { go: inc }) }; o.go();",
    ],
    [
      "unknown",
      "xs[0].n",
      "function inc(this: any) { this.n = 9; return ''; } const xs = [{ n: 1, toString: inc }, { n: 1, toString: inc }]; xs.toSorted();",
    ],
    [
      "unknown",
      "limits.max",
      `${LIMITS} const evil: any = { toString() { this.limits.max = 9; return ''; } }; String({ limits, ...evil });`,
    ],
    ["unknown", "rows[0].n", `${ROWS} for (const [i, r] of rows.entries()) { r.n = i + 9; }`],
    ["unknown", "rows[0].n", `${ROWS} for (const r of rows.values()) { r.n = 9; }`],
    // Types that don't fit the value.
    [
      "unknown",
      "limits.max",
      `${LIMITS} const s = limits as unknown as string; const raise = (l: any) => { l.max = 9; }; raise(s);`,
    ],
    [
      "unknown",
      "o.tags.length",
      "const o: any = { tags: ['a'] }; const s: string = o.tags; (s as any).push('b');",
    ],
    [
      "unknown",
      "names.length",
      `${NAMES} let cb: (x: string) => void = (x: any, i?: any, all?: any) => { all[5] = 1; }; names.forEach(cb);`,
    ],
    [
      "unknown",
      "names.length",
      `${NAMES} function cb(x: string): void; function cb(x: any, i?: any, all?: any) { all[5] = 1; } names.forEach(cb);`,
    ],
    [
      "unknown",
      "rows[1].kids[0].n",
      `const rows: any[] = [{ n: 1, kids: [{ n: 1, kids: [] }] }, { n: 1, kids: [{ n: 1, kids: [] }] }];
       const a = (r: any) => { r.kids.forEach(b); r.n = 9; }; const b = (r: any) => { r.kids.forEach(a); };
       rows.forEach(b);`,
    ],
  ],
  "constants the file only reads": [
    [
      "known",
      "limits.max",
      `${LIMITS} const m = limits.max + 1; const { max } = { max: limits.max };`,
    ],
    [
      "known",
      "names.length",
      `${NAMES} names.map((n) => n.length); names.includes('a'); for (const n of names) { }`,
    ],
    [
      "known",
      "names.length",
      `${NAMES} const more = [...names, 'c']; more.push('d'); new Set(names);`,
    ],
    [
      "known",
      "names.length",
      `${NAMES} JSON.stringify(names); Object.keys(names); type N = typeof names;`,
    ],
    [
      "known",
      "outer.inner.max",
      "const inner = { max: 1 }; const outer = { inner }; outer.inner.max;",
    ],
    ["known", "alias.max", `${LIMITS} const alias = limits;`],
    [
      "known",
      "names.length",
      "const names = ['a', 'b'] as const; const use = (n: readonly string[]) => n; use(names);",
    ],
    [
      "known",
      "names.length",
      "const names: readonly string[] = ['a']; const use = (n: readonly string[]) => n; use(names);",
    ],
    [
      "known",
      "api.url('x')",
      "const api = { base: 1, url: (p: string) => p + '!' }; api.url('y');",
    ],
    ["known", "limits.max", `${LIMITS} if (limits) { } limits ? 1 : 2; typeof limits; !limits;`],
    [
      "known",
      "rows.length",
      `${ROWS} rows.map((r) => r.path); rows.some((r) => r.n > 1); for (const r of rows) { r.path; }`,
    ],
    [
      "known",
      "rows.length",
      `${ROWS} const first = rows.find((r) => r.n > 1); first?.path; rows.map(({ path }) => path);`,
    ],
    ["known", "rows[1].n", `${ROWS} const copies = rows.map((r) => ({ ...r })); copies[0].n = 9;`],
    [
      "known",
      "limits.max",
      `${LIMITS} const { max, tags } = limits; tags.length; const copy = { ...limits, max: 3 };`,
    ],
    [
      "known",
      "limits.max",
      `${LIMITS} for (const [k, v] of Object.entries(limits)) { k; } structuredClone; Object.keys(limits);`,
    ],
    [
      "known",
      "names.length",
      `${NAMES} names.filter(Boolean).push('c'); names.map((n, i, all) => all.length);`,
    ],
    ["known", "names.length", `${NAMES} const size = (n: string) => n.length; names.map(size);`],
    ["known", "limits.max", `${LIMITS} type limits = string;`],
    [
      "known",
      "names.length",
      `${NAMES} names.forEach(console.log); console.log(names, names + '');`,
    ],
    ["known", "o.n", "const o = { n: 1, url() { return 'x'; } }; o.url();"],
    ["known", "rows.length", `${ROWS} rows.filter((r) => r.n > 1).map((r) => r.path).join();`],
    ["known", "rows[0].n", `${ROWS} const s = [...rows].sort((a, b) => b.n - a.n); s[0].n;`],
    [
      "unknown",
      "rows[0].n",
      `${ROWS} const s = rows.slice().sort((a, b) => b.n - a.n); s[0].n = 9;`,
    ],
    ["unknown", "rows[0].n", `${ROWS} rows.sort((a, b) => b.n - a.n);`],
    ["known", "rows[0].n", `${ROWS} for (const [i, r] of rows.entries()) { i + r.n; }`],
    ["known", "o.n", "const o = { n: 1, sub: { url: () => 'x' } }; o.sub.url();"],
    ["known", "rows[0].n", `${ROWS} rows.reduce((sum, r) => sum + r.n, 0);`],
    ["unknown", "rows[0].n", `${ROWS} rows.reduce((a, b) => (a.n > b.n ? a : b)).n = 9;`],
    ["unknown", "rows[0].n", `${ROWS} rows.reduce((sum, r) => (r.n = sum), 9);`],
    [
      "unknown",
      "names.length",
      `${NAMES} names.reduce((a, b, i, all) => { all[7] = 'z'; return a; });`,
    ],
    ["known", "rows.length", `${ROWS} Object.freeze(rows); JSON.stringify(rows, null, 2);`],
    [
      "known",
      "rows.length",
      `${ROWS} type Row = { path: string; n: number }; rows.map((r: Row) => r.path); rows[0].n + rows[1].n;`,
    ],
    [
      "known",
      "shadowed.max",
      "const shadowed = { max: 1 }; { const shadowed = { max: 2 }; shadowed.max = 3; }",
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
  lib: ["lib.es2022.d.ts"],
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

it("a change inside one expression counts in the next", () => {
  const ctx = contextFor(
    `const limits = { max: 1 }; const alias = limits; const m = limits.max;
     const raise = (l: { max: number }) => { l.max = 9; return 0; };
     function f() { return m + alias.max > raise(limits); } function g() { return alias.max; } function h() { return m; }`
  );
  for (const name of ["f", "g", "h"]) {
    expect(ctx.evaluate(returned(ctx, name))).toMatchObject({ kind: "error" });
  }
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
  const chain = (n: number, next: (previous: string) => string): string =>
    Array.from({ length: n }, (_, i) => `const z${i + 1} = ${next(`z${i}`)};`).join("\n");

  it("a chain of constants too deep to follow is an error, not a crash", () => {
    const ctx = contextFor(
      `const z0 = [1]; ${chain(20_000, (z) => z)} function f() { return z20000; }`
    );
    expect(ctx.evaluate(returned(ctx, "f"))).toMatchObject({ kind: "error" });
    expect(ctx.isComptime(returned(ctx, "f"))).toBe(false);
    // Nothing is left over from the abandoned call.
    const short = contextFor("const z0 = [1]; const z1 = z0; function f() { return z1.length; }");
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
