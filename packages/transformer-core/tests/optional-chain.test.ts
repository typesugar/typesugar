/**
 * `?.` before a call that typesugar rewrites means what it means in JavaScript.
 *
 * The judge is the same program with ordinary methods: each case is written once,
 * over a `User` whose `label()`, `friend()`, … are methods of a class in one
 * version and extensions of an interface in the other. Both are run, and both are
 * type-checked, so nothing here says by hand what a chain should give.
 */

import { describe, it, expect } from "vitest";
import * as path from "path";
import { fileURLToPath } from "url";
import * as ts from "typescript";
import { defineExpressionMacro, filterDiagnostics, globalRegistry } from "@typesugar/core";
import { registerAllDiagnosticSuppressionRules } from "@typesugar/macros";
import { transformCode } from "../src/transform.js";

registerAllDiagnosticSuppressionRules();

const base: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  esModuleInterop: true,
  skipLibCheck: true,
  types: [],
};
const libs = new Map<string, ts.SourceFile | undefined>();

/** Where the files of the cases would be: `import "typesugar"` is found from here. */
const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..", "chains");
const MAIN = path.join(DIR, "main.ts");
const MAYBE = path.join(DIR, "maybe.ts");

function programOf(files: Record<string, string>, options: ts.CompilerOptions): ts.Program {
  const host = ts.createCompilerHost(options);
  const fromDisk = host.getSourceFile.bind(host);
  host.getSourceFile = (fn, lang) => {
    if (files[fn] !== undefined) return ts.createSourceFile(fn, files[fn], lang, true);
    if (!libs.has(fn)) libs.set(fn, fromDisk(fn, lang));
    return libs.get(fn);
  };
  host.fileExists = (fn) => fn in files || ts.sys.fileExists(fn);
  host.directoryExists = (dir) => dir === DIR || ts.sys.directoryExists(dir);
  host.readFile = (fn) => files[fn] ?? ts.sys.readFile(fn);
  return ts.createProgram(Object.keys(files), options, host);
}

function errorsOf(program: ts.Program, file: string): string[] {
  const sf = program.getSourceFile(file)!;
  return program
    .getSemanticDiagnostics(sf)
    .map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

const NO_ERRORS = { errorsLeft: [], errors: [], strictErrors: [] };

interface Expanded {
  code: string;
  /** The text the type check and the declarations are made from. */
  checked: string;
  /** What `typesugar check` and the editor report of TypeScript's own errors. */
  errorsLeft: string[];
  /** typesugar's own errors. */
  errors: string[];
  /** TypeScript's errors in the checked text. */
  strictErrors: string[];
}

function expand(
  files: Record<string, string>,
  more: ts.CompilerOptions = {},
  entry = MAIN
): Expanded {
  const options = { ...base, ...more };
  const program = programOf(files, options);
  const sf = program.getSourceFile(entry)!;
  const result = transformCode(sf.text, { program, fileName: entry });
  const errorsLeft = filterDiagnostics(
    program.getSemanticDiagnostics(sf),
    program.getTypeChecker(),
    (fn) => program.getSourceFile(fn),
    { program }
  ).map((d) => `TS${d.code} ${sf.text.slice(d.start!, d.start! + d.length!)}`);
  const { code, diagnostics } = result;
  const checked = result.checked?.code ?? code;
  return {
    code,
    checked,
    errorsLeft,
    errors: diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    strictErrors: errorsOf(programOf({ ...files, [entry]: checked }, options), entry),
  };
}

/** The `out` export of the module `code`, or what it threw. `modules` are by name: `"./maybe.js"`. */
async function outOf(
  code: string,
  modules: Record<string, string> = {},
  target = ts.ScriptTarget.ES2022
): Promise<unknown> {
  const loaded: Record<string, Record<string, unknown>> = {};
  const run = (text: string, exports: Record<string, unknown> = {}): Record<string, unknown> => {
    const { outputText } = ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target },
    });
    const load = (name: string) => (name in modules ? (loaded[name] ??= run(modules[name])) : {});
    new Function("exports", "require", outputText)(exports, load);
    return exports;
  };
  try {
    return await run(code).out;
  } catch (error) {
    return `${(error as Error).name}`;
  }
}

/** Every function logs its name when it runs, so the order of evaluation is a part of the result. */
const HEAD = `const log: string[] = [];
const say = <T,>(what: string, value: T): T => { log.push(what); return value; };
`;

const METHODS = `${HEAD}class User {
  constructor(readonly name: string, readonly boss?: User, public run?: (x: number) => User | undefined) {}
  label(mark = "!"): string { return say("label", this.name + mark); }
  friend(): User { return say("friend", new User(this.name + "'s friend", this)); }
  chief(): User | undefined { return say("chief", this.boss); }
  isNamed(name: string): boolean { return say("isNamed", this.name === name); }
  tools(): { mark: string; tag(): string; next?: { mark: string } } {
    return say("tools", { mark: this.name, tag() { return "<" + this.mark + ">"; } });
  }
  async later(x: number): Promise<string> { return say("later", this.name + x); }
  kind(): "admin" | "guest" { return say("kind", this.boss ? "admin" : "guest"); }
  born(): Date | undefined { return say("born", this.boss && new Date(0)); }
  orAnyone(): string { return say("orAnyone", this.name); }
}
const user = (...args: ConstructorParameters<typeof User>): User => new User(...args);
`;

const EXTENSIONS = `${HEAD}interface User {
  readonly name: string; readonly boss?: User; run?: (x: number) => User | undefined;
}
const user = (name: string, boss?: User, run?: (x: number) => User | undefined): User => ({ name, boss, run });
/** @extension */
function label(self: User, mark = "!"): string { return say("label", self.name + mark); }
/** @extension */
function friend(self: User): User { return say("friend", user(self.name + "'s friend", self)); }
/** @extension */
function chief(self: User): User | undefined { return say("chief", self.boss); }
/** @extension */
function isNamed(self: User, name: string): boolean { return say("isNamed", self.name === name); }
/** @extension */
function tools(self: User): { mark: string; tag(): string; next?: { mark: string } } {
  return say("tools", { mark: self.name, tag() { return "<" + this.mark + ">"; } });
}
/** @extension */
async function later(self: User, x: number): Promise<string> { return say("later", self.name + x); }
/** @extension */
function kind(self: User): "admin" | "guest" { return say("kind", self.boss ? "admin" : "guest"); }
/** @extension */
function born(self: User): Date | undefined { return say("born", self.boss && new Date(0)); }
/** @extension */
function orAnyone(self: User | undefined): string { return say("orAnyone", self ? self.name : "anyone"); }
`;

/** `body` ends in a `return`; it is run for a user and for a missing one. */
const both = (body: string): string => `
const once = async (it: User | undefined, none: User | null) => { ${body} };
const attempt = async (it: User | undefined, none: User | null) => {
  try { return await once(it, none); } catch (e) { return (e as Error).name; }
};
export const out = (async () => [
  await attempt(user("Ann", user("Bo"), (x) => user("run" + x)), user("Cy")), log.splice(0),
  await attempt(undefined, null), log.splice(0),
  await attempt(user("Di"), null), log.splice(0),
])();
`;

const CASES: Record<string, string> = {
  "a name": `return [it?.label(), none?.label("?")];`,
  "the arguments aren't evaluated": `return it?.label(say("arg", "?"));`,
  "the receiver is evaluated once": `const find = () => say("find", it); return find()?.label(say("arg", "?"));`,
  "a property": `return it?.boss?.label();`,
  "a getter runs once": `const box = { get it() { return say("get", it); } }; return box.it?.label();`,
  "a member after it": `return [it?.label().length, it?.label().toUpperCase().length];`,
  "a call after a call": `return it?.friend().label();`,
  "three calls": `return it?.friend().friend().label("?");`,
  "a second ?.": `return it?.chief()?.label();`,
  "a ?. on a member of the result": `return [it?.tools().next?.mark.length, it?.tools().mark.length];`,
  "this in a method of the result": `return it?.tools().tag();`,
  "a member before it": `return it?.boss?.friend().boss?.label();`,
  "a plain link before it": `return it?.boss!.label();`,
  "a missing plain link throws": `return (it as User | undefined)?.boss!.name.length;`,
  "?. of the call itself": `return it?.friend().label?.();`,
  "?. of the call alone": `return it && it.label?.();`,
  "a call of a member that may be missing": `return it?.run?.(1)?.label();`,
  "a member called with this": `
    const o = { mark: "o", get(this: { mark: string }, x: string) { return user(this.mark + x); } } as
      { mark: string; get?: (x: string) => User };
    const make = () => say("make", o);
    return [o.get?.("a").label(), make().get?.(say("arg", "b")).label(), make()["get"]?.("c").label()];`,
  "a member of a chain called with this": `
    const o = it && { in: { mark: it.name, get(x: string) { return user(this.mark + x); } } as { mark: string; get?: (x: string) => User } };
    const make = () => say("make", o);
    return [o?.in.get?.("a").label(), make()?.in.get?.(say("arg", "b")).label()];`,
  "a call that could take a missing one": `return [it?.orAnyone(), it?.chief()?.orAnyone()];`,
  "an element": `const all = [it]; let i = 0; return [all[i++]?.label(), i, all[0]?.label(), all[5]?.label()];`,
  "an element after it": `return it?.label()[say("key", 0)];`,
  "in its own arguments": `return it?.label(it?.label(none?.label()));`,
  "in the arguments of another": `return none?.label(it?.friend().label());`,
  "reassigned in the arguments": `let u = it; return [u?.label((u = undefined, "?")), u];`,
  "await in the arguments": `return it?.label(await Promise.resolve(say("awaited", "?")));`,
  "await before it": `return (await Promise.resolve(it))?.label(await Promise.resolve("?"));`,
  "await of it": `return await it?.later(await 2);`,
  "yield in the arguments": `
    function* g(): Generator<string, unknown, string> { return [it?.label(yield "a"), none?.label(yield "b")]; }
    const run = g(); const seen: unknown[] = [];
    let step = run.next(); while (!step.done) { seen.push(step.value); step = run.next(step.value + "."); }
    return [seen, step.value];`,
  "nullish coalescing": `return [it?.label() ?? "none", none?.friend().label() ?? "none"];`,
  "a condition": `if (it?.isNamed("Ann")) return it.name; return it?.isNamed("Di") ? it.name : "other";`,
  negated: `return !it?.isNamed("Ann");`,
  "narrowed in the arguments": `return it?.label(it.name);`,
  "an arrow": `return [it, undefined].map((u) => u?.label());`,
  "an arrow with a call before it": `const f = (u: User | undefined) => say("f", u); return [it, undefined].map((u) => f(u)?.label(f(u)?.label()));`,
  "a default parameter": `const f = (u = it, l = say("u", u)?.label()) => l; return [f(), f(user("Ed"))];`,
  "a class field": `class K { static s = say("s", it)?.label(); l = say("k", it)?.label(); } return [K.s, new K().l];`,
  "a loop": `const seen = []; for (let u = it; u; u = say("up", u)?.chief()) seen.push(u.name); return seen;`,
  "a while condition": `let n = 0; let u = it; while (say("w", u)?.isNamed("Ann") && n++ < 2) u = u?.friend().boss; return n;`,
  "a switch": `switch (it?.label()) { case "Ann!": return 1; case undefined: return 2; default: return say("d", it)?.label(); }`,
  "a template and a spread": "return [`${it?.label()}`, ...(it?.label() ?? [])];",
  "an object": `return { a: it?.label(), [it?.label() ?? "k"]: 1 };`,
  "a statement": `it?.label(); say("s", it)?.label(); return 0;`,
  delete: `const o = { get: () => it }; return [delete it?.tools().next, delete o.get()?.tools().next];`,
  "typeof and void": `return [typeof it?.label(), void it?.label()];`,
  "optional and plain": `return [it?.label(), it && it.label()];`,
  "a cast after it": `return (it?.label() as string).length;`,
  "a ! after it": `return it?.label()!.length;`,
  "a ! after the chain": `return (it?.label())!.length;`,
  "parentheses end the chain": `return (it?.friend())?.label();`,
  "parentheses and a plain member": `return (it?.label() ?? "x").length;`,
  "a comma": `return (say("a", 1), it)?.label();`,
  "a conditional": `return (say("c", it) ? it : none)?.label();`,
  new: `class P { constructor(readonly u: User | undefined) {} } return new P(it).u?.label();`,
  this: `class Q { u = it; go() { return this.u?.label(this.u.name); } } return new Q().go();`,
  "a closure in the arguments": `const call = (f: () => string) => f(); return it?.label(call(() => it.label()));`,
  recursion: `
    const up = (u: User | undefined, n: number): string | undefined => n > 3 ? "." : say("u" + n, u)?.label(up(u?.chief(), n + 1));
    return up(it, 0);`,
  "an arrow run again in its own chain": `
    const up = (u: User | undefined): string | undefined => say("up", u)?.label(up(u?.boss)).concat(up(u?.boss) ?? "");
    return up(it);`,
  "compared with a value": `
    const seen: unknown[] = [];
    if (it?.kind() === "admin") seen.push(1, it.name);
    if ("admin" == it?.kind()) seen.push(2, it.name);
    if (it?.kind() !== "guest") seen.push(3); else seen.push(it.name);
    if (!(it?.kind() != "admin")) seen.push(4, it.name);
    return seen;`,
  "compared with a missing one": `
    const seen: unknown[] = [];
    if (it?.kind() !== undefined) seen.push(1, it.name);
    if (it?.kind() != null && it.name) seen.push(2, it.name);
    if (none?.born() === undefined) seen.push(3); else seen.push(none.name);
    if (it?.kind() === undefined) return [seen, 4];
    return [seen, it.name];`,
  "a switch on it": `
    const f = (u: User | undefined): unknown => {
      switch (u?.kind()) { case "admin": return u.name; case undefined: return [u]; case "guest": return u.name + 1; }
    };
    switch ((say("s", it)?.friend().kind())) { case "guest": return [f(it), f(user("X", user("Y")))]; }
    return f(it);`,
  "compared by typeof and instanceof": `
    const seen: unknown[] = [];
    if (typeof it?.label() === "string") seen.push(1, it.name);
    if (typeof it?.born() !== "undefined") seen.push(2, it.name);
    if (it?.born() instanceof Date) seen.push(3, it.name);
    if ("undefined" == typeof it?.kind()) seen.push(4); else seen.push(it.name);
    return seen;`,
  "compared in a longer condition": `
    if (it && it?.kind() === "admin" && it.boss?.kind() === "guest" && it.boss.name) return it.boss.label();
    return it?.kind() === "guest" || none?.kind() === "guest" ? 1 : 2;`,
  "compared with what may be missing": `
    const m = none?.label();
    return [it?.label() === m, it?.label() === none?.label(), it?.friend().kind() === it?.kind(), it?.kind() === (say("any", 1) as any)];`,
  "compared after a longer chain": `
    if (it?.friend().boss?.friend().kind() === "admin") return it.name;
    if (it?.boss?.friend().chief()?.kind() !== undefined) return it.boss.name + it.name;
    return 0;`,
  "compared, with an await in the arguments": `return it?.label(await Promise.resolve("?")) === "Ann?" ? it.name : 0;`,
  "a comparison kept in a constant": `const isAdmin = it?.kind() === "admin"; return isAdmin ? it.name : 0;`,
  "compared after a sum": `return (it?.label() + "a" === "undefineda") !== (none?.label() === "Cy!");`,
};

describe("?. before an extension call is the ?. of JavaScript", () => {
  it.each(Object.entries(CASES))("%s", async (_name, body) => {
    const ordinary = METHODS + both(body);
    const extended = EXTENSIONS + both(body);
    expect(errorsOf(programOf({ [MAIN]: ordinary }, base), MAIN)).toEqual([]);
    const expected = await outOf(ordinary);
    for (const strict of [true, false]) {
      const { code, errorsLeft, errors, strictErrors } = expand({ [MAIN]: extended }, { strict });
      expect(await outOf(code)).toEqual(expected);
      expect({ errorsLeft, errors, strictErrors }).toEqual(NO_ERRORS);
    }
  });

  it("whatever the call becomes: a member of an object, of a namespace, a typeclass's method", async () => {
    const library = `export interface User { readonly name: string }
export const log: string[] = [];
export const UserOps = { label: (self: User, mark: string) => { log.push("label"); return self.name + mark; } };
export function shout(self: string): string { return self.toUpperCase(); }
export const mark = (): string => { log.push("mark"); return "!"; };
`;
    const { code, ...left } = expand({
      [path.join(DIR, "users.ts")]: library,
      [MAIN]: `import "typesugar";
import "@typesugar/std/syntax/eq";
import type { Eq } from "@typesugar/std";
import { mark, log, type User } from "./users.js";
/** @extension */
import { UserOps } from "./users.js";
/** @extension */
import * as Users from "./users.js";
/** @derive(Eq) */
export interface P { readonly n: number }
const run = (u?: User, p?: P) => [u?.label(mark()), u?.label("?").shout(), u?.name.shout(), p?.equals({ n: Number(mark() === "!") })];
export const out = [run({ name: "ann" }, { n: 2 }), log.splice(0), run(), log.splice(0)];
`,
    });
    expect(await outOf(code, { "./users.js": library })).toEqual([
      ["ann!", "ANN?", "ANN", false],
      ["mark", "label", "label", "mark"],
      [undefined, undefined, undefined, undefined],
      [],
    ]);
    expect(left).toMatchObject(NO_ERRORS);
  });
});

// ---------------------------------------------------------------------------
// Values that are erased
// ---------------------------------------------------------------------------

/** `Maybe` as a class, an object at run time, whose values are never missing. */
const MAYBE_CLASS = `
export class Maybe<A> {
  constructor(private readonly all: readonly A[]) {}
  map<B>(f: (a: A) => B): Maybe<B> { return new Maybe(this.all.map((a) => f(a))); }
  filter(p: (a: A) => boolean): Maybe<A> { return new Maybe(this.all.filter((a) => p(a))); }
  or(other: A): A { return this.all.length > 0 ? this.all[0] : other; }
  has(p: (a: A) => boolean): boolean { return this.all.some((a) => p(a)); }
}
export const Just = <A,>(a: A): Maybe<A> => new Maybe([a]);
export const Nothing: Maybe<never> = new Maybe<never>([]);
export class Box<A> {
  constructor(readonly value: A) {}
  size(): number { return String(this.value).length; }
}
export const box = <A,>(a: A): Box<A> => new Box(a);
`;

/** The same, where `Nothing` is `null` and a box is what is in it. */
const MAYBE_ERASED = `import "typesugar";
/** @opaque A | null */
export interface Maybe<A> {
  map<B>(f: (a: A) => B): Maybe<B>;
  filter(p: (a: A) => boolean): Maybe<A>;
  or(other: A): A;
  has(p: (a: A) => boolean): boolean;
}
export function map<A, B>(m: Maybe<A>, f: (a: A) => B): Maybe<B> { const v: any = m; return (v === null ? null : f(v)) as any; }
export function filter<A>(m: Maybe<A>, p: (a: A) => boolean): Maybe<A> { const v: any = m; return (v !== null && p(v) ? v : null) as any; }
export function or<A>(m: Maybe<A>, other: A): A { const v: any = m; return v === null ? other : v; }
export function has<A>(m: Maybe<A>, p: (a: A) => boolean): boolean { const v: any = m; return v !== null && p(v); }
export const Just = <A,>(a: A): Maybe<A> => a as any;
export const Nothing: Maybe<never> = null as any;
/** @opaque A */
export interface Box<A> { readonly value: A; size(): number; }
export function size<A>(b: Box<A>): number { return String(b).length; }
export const box = <A,>(a: A): Box<A> => a as any;
`;

const MAYBE_USE = `import { type Maybe, type Box, Just, Nothing, box } from "./maybe.js";
const log: string[] = [];
const say = <T,>(what: string, value: T): T => { log.push(what); return value; };
interface P { readonly n: number; readonly in?: P; twice?(): number }
const twice = { twice(this: P) { return this.n * 2; } };
`;

const erasedBoth = (body: string): string => `
const once = async (it: Maybe<P> | undefined, b: Box<P> | undefined, c: Box<P | null> | undefined) => { ${body} };
const attempt = async (...args: Parameters<typeof once>) => {
  try { return [await once(...args), log.splice(0)]; } catch (e) { return [(e as Error).name, log.splice(0)]; }
};
export const out = (async () => [
  await attempt(Just({ n: 1, in: { n: 5 }, ...twice }), box({ n: 2, ...twice }), box<P | null>({ n: 3, in: { n: 4 } })),
  await attempt(Nothing, box({ n: 7, in: { n: 8, ...twice } }), box<P | null>(null)),
  await attempt(undefined, undefined, undefined),
])();
`;

const ERASED_CASES: Record<string, string> = {
  "a method": `return it?.or({ n: 9 }).n;`,
  "two methods": `return it?.map((p) => p.n).or(9);`,
  "three, on a value found": `return say("find", it)?.map((p) => p.n + 1).filter((n) => n > 1).or(9);`,
  "the arguments aren't evaluated": `return it?.map((p) => p.n).or(say("arg", 9));`,
  "await in the arguments": `return it?.or(await Promise.resolve({ n: 9 })).n;`,
  "a ?. in the result": `return it?.or({ n: 9 }).in?.n;`,
  "a member that is one": `
    const o = it === undefined ? undefined : { m: it, k: 1 };
    return [o?.m.map((p) => p.n).or(9), say("o", o)?.m.has((p) => p.n === 1)];`,
  "a member that may be missing": `
    const o: { m?: Maybe<P> } | undefined = b && { m: it };
    return [o?.m?.map((p) => p.n).or(9), o?.m?.has(() => true)];`,
  "a condition": `if (it?.has((p) => p.n === 1)) return it.map((p) => p.n).or(0); return it?.has(() => true);`,
  "compared with a value": `if (it?.map((p) => p.n).or(9) === 9) return it.or({ n: 3 }).n; return 0;`,
  "a ! after it": `return it?.map((p) => p.n)!.or(9);`,
  "nested in its own argument": `return it?.or(it?.or({ n: 9 })).n;`,
  "a method of a box": `return [b?.size(), say("b", b)?.size()];`,
  "a value": `return [b?.value.n, b?.value.in?.n];`,
  "a value and a method of its own": `return [b?.value.twice?.(), b?.value.in?.twice?.(), say("b", b)?.value.twice?.()];`,
  "a value that may be null": `return [c?.value?.n, c?.value === null ? 1 : 2];`,
  "a value told null": `return c?.value!.n;`,
  "an arrow run again in its own chain": `
    const f = (m: Maybe<P> | undefined): number | undefined => say("f", m)?.filter((p) => !p.in || f(Just(p.in)) === 5).or({ n: 9 }).n;
    return f(it);`,
  "a loop": `const seen = []; for (const m of [it, undefined, Nothing as Maybe<P>]) seen.push(m?.map((p) => p.n).or(9)); return seen;`,
  "a generic one": `
    const g = <M extends Maybe<P>>(m: M | undefined) => m?.map((p) => p.n).or(9);
    return g(it);`,
};

/** `body` with the class and with the erased type, both run and checked. */
async function erasedAgainstClass(body: string) {
  const use = MAYBE_USE + body;
  const ordinary = { [MAYBE]: MAYBE_CLASS, [MAIN]: use };
  const erased = { [MAYBE]: MAYBE_ERASED, [MAIN]: use };
  expect(errorsOf(programOf(ordinary, base), MAIN)).toEqual([]);
  const expected = await outOf(use, { "./maybe.js": MAYBE_CLASS });
  const { code, errorsLeft, errors, strictErrors } = expand(erased);
  const actual = await outOf(code, { "./maybe.js": MAYBE_ERASED });
  return { expected, actual, code, left: { errorsLeft, errors, strictErrors } };
}

describe("?. before a member of an @opaque type is the ?. of JavaScript", () => {
  it.each(Object.entries(ERASED_CASES))("%s", async (_name, body) => {
    const { expected, actual, left } = await erasedAgainstClass(erasedBoth(body));
    expect(actual).toEqual(expected);
    expect(left).toEqual(NO_ERRORS);
  });
});

describe("a ?. that can't be kept is an error", () => {
  const MISSING = "both when the value is missing and for a value it has";
  it.each([
    [
      "a null that is Nothing too",
      `export const f = (m: Maybe<P> | null) => m?.or({ n: 1 });`,
      MISSING,
    ],
    [
      "in a member, where undefined is another",
      `export const f = (o?: { m: Maybe<P> | null }) => o?.m?.or({ n: 1 });`,
      MISSING,
    ],
    [
      "an undefined that is a value too",
      `export const f = (m?: Maybe<number | undefined>) => m?.or(1);`,
      MISSING,
    ],
    [
      "a value that can be null",
      `export const f = (b: Box<P | null> | null) => b?.value;`,
      MISSING,
    ],
    [
      "a function in parentheses, called with its this",
      `export const f = (m?: Maybe<P>) => (m?.or({ n: 1 }).twice)!();`,
      "no 'this' of its own",
    ],
    [
      "a tag in parentheses",
      `export const f = (m?: Maybe<{ tag(s: TemplateStringsArray): 1 }>, o?: never) => (m?.or(o!).tag)!\`x\`;`,
      "no 'this' of its own",
    ],
  ])("%s", (_name, body, why) => {
    const { errors } = expand({ [MAYBE]: MAYBE_ERASED, [MAIN]: MAYBE_USE + body });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("[TS9233]");
    expect(errors[0]).toContain(why);
  });

  it("but not where null and undefined are taken as the same", () => {
    const { errors } = expand({
      [MAYBE]: MAYBE_ERASED,
      [MAIN]: `${MAYBE_USE}export const f = (b: Box<P | null> | null) => [b?.value?.n, b?.value ?? 1];`,
    });
    expect(errors).toEqual([]);
  });
});

describe("the code for a ?.", () => {
  const codeOf = (body: string): string => {
    const { code, errors, strictErrors } = expand({ [MAIN]: EXTENSIONS + body });
    expect([errors, strictErrors]).toEqual([[], []]);
    return code.slice(code.indexOf("async function later")).replace(/\s+/g, " ");
  };

  it("reads a name again, and keeps any other value in a variable", () => {
    const code = codeOf(`export const f = (u: User | undefined, us: User[]) => {
  "use strict";
  return [u?.label(), us[0]?.label()];
};`);
    expect(code).toContain(`{ "use strict"; var _it; return [`);
    expect(code).toContain("(u == null ? undefined : label(u))");
    expect(code).toContain("((_it = us[0]) == null ? undefined : label(_it))");
  });

  it("takes a name that the file doesn't have", () => {
    const code = codeOf(`export const f = (_it: User[]) => _it[0]?.label();`);
    expect(code).toContain("var _it2; return ((_it2 = _it[0]) == null");
  });

  it("puts the variable after the imports, and leaves comments where they are", () => {
    const { code, checked } = expand({
      [MAIN]: `// The header.
import * as path from "./users.js";

/** What f is. */
export const f = /* a */ path.find("x")?.label(/* b */ "!"); // c
/** @extension */
function label(self: { n: string }, mark: string): string { return self.n + mark; }
`,
      [path.join(DIR, "users.ts")]:
        `export declare function find(n: string): { n: string } | undefined;`,
    });
    expect(code).toMatch(
      /^\/\/ The header\.\nimport .*\n(\n)?var _it;\n(\n)?\/\*\* What f is\. \*\/\nexport const f = \/\* a \*\//
    );
    expect(code.match(/\/\* b \*\//g)).toHaveLength(1);
    expect(code).toContain("// c");
    expect(checked).not.toContain("_it");
  });

  it("is the same when the program is transformed again, and TypeScript can still check it", () => {
    const text = `${EXTENSIONS}export const f = (u: User | undefined, us: User[]) =>
  u?.label() === us[0]?.friend().label() ? u.name : delete us[1]?.tools().next;`;
    const program = programOf({ [MAIN]: text }, base);
    const results = [1, 2].map(() => transformCode(text, { program, fileName: MAIN }));
    expect(results[1].code).toBe(results[0].code);
    expect(results[1].checked?.code).toBe(results[0].checked?.code);
    expect(results[0].code).toContain("_it");
    expect(errorsOf(program, MAIN)).toEqual(errorsOf(programOf({ [MAIN]: text }, base), MAIN));
  });

  it("has a variable for each time that a macro writes the chain", async () => {
    globalRegistry.register(
      defineExpressionMacro({
        name: "__testTwice",
        module: "test-macros",
        description: "[x, x]",
        expand: (ctx, _call, [x]) => ctx.factory.createArrayLiteralExpression([x, x]),
      })
    );
    const { code, errors } = expand({
      [MAIN]: `import { __testTwice } from "test-macros";
${EXTENSIONS}const users = [user("Ann"), undefined];
export const out = [0, 1].map((i) => __testTwice(users[i]?.label(__testTwice(users[0]?.kind()).join())));`,
    });
    expect(errors).toEqual([]);
    expect(new Set(code.match(/_it\d* = users\[/g)).size).toBe(6);
    const label = "Annguest,guest";
    expect(await outOf(code)).toEqual([
      [label, label],
      [undefined, undefined],
    ]);
  });

  it("leaves a chain without a rewritten call as it is", () => {
    expect(codeOf(`export const f = (u?: User) => u?.boss?.name.length;`)).toContain(
      "u?.boss?.name.length"
    );
  });

  it("has the result's undefined in its type", () => {
    const { strictErrors } = expand({
      [MAIN]: `${EXTENSIONS}export const f = (u?: User): string => u?.label();
export const g = (u: User): string => u?.label();`,
    });
    expect(strictErrors).toEqual([
      "TS2322 Type 'string | undefined' is not assignable to type 'string'.   Type 'undefined' is not assignable to type 'string'.",
    ]);
  });
});
