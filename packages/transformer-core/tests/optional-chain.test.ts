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
import {
  HygieneContext,
  MacroContextImpl,
  defineExpressionMacro,
  filterDiagnostics,
  globalRegistry,
  globalResolutionScope,
  registerTypeRewriteProvider,
  scanImportsForScope,
} from "@typesugar/core";
import { registerAllDiagnosticSuppressionRules } from "@typesugar/macros";
import { transformCode } from "../src/transform.js";
import { MacroTransformer } from "../src/transformer.js";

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
  return [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)].map(
    (d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`
  );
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
  "a call of a member that may be missing": `return [it?.run?.(1)?.label(), it?.run?.(2)?.friend().label(), it?.friend().boss!.run?.(3)?.label()];`,
  "a member called with this": `
    const o = { mark: "o", get(this: { mark: string }, x: string) { return user(this.mark + x); } } as
      { mark: string; get?: (x: string) => User };
    const make = () => say("make", o);
    return [o.get?.("a").label(), make().get?.(say("arg", "b")).label(), make()["get"]?.("c").label()];`,
  "a member of a chain called with this": `
    const o = it && { in: { mark: it.name, get(x: string) { return user(this.mark + x); } } as { mark: string; get?: (x: string) => User } };
    const make = () => say("make", o);
    return [o?.in.get?.("a").label(), make()?.in.get?.(say("arg", "b")).label()];`,
  "a call of super": `
    class A { t = "T"; get u() { return say("get", it); } m?(x: string): User; }
    A.prototype.m = function (this: A, x: string) { return user(this.t + x); };
    class B extends A { go() { return [super.u?.label(super.u.name), super.m?.("q").label()]; } }
    return new B().go();`,
  "?. of a call that a method follows": `
    if (it) it.name.length + it.friend?.()?.label().length;
    return [it?.friend().friend?.().label(), it?.friend?.().chief?.()?.label()];`,
  "a call that could take a missing one": `return [it?.orAnyone(), it?.chief()?.orAnyone()];`,
  "an element": `const all = [it]; let i = 0; return [all[i++]?.label(), i, all[0]?.label(), all[5]?.label()];`,
  "an element with an index that changes": `
    const all = [it, undefined, user("Ed")]; const by: { [k: string]: { u?: User }[] } = { a: [{ u: it }] };
    const seen: unknown[] = [];
    for (let i = 0; i < 4; i++) seen.push(all[i]?.label());
    for (const k in by) for (let x = 0; x < 1; x++) seen.push(by[k][x].u?.label(), by[k]?.[x]?.u?.label());
    return seen;`,
  "an element that is tested": `
    const all = [it, undefined]; const k = 0; const by: Record<string, User | undefined> = { a: it };
    const seen: unknown[] = [];
    if (all[k]?.kind() === "admin") seen.push(all[k].name);
    if (by["a"]?.kind() === "admin") seen.push(by["a"].name);
    if (all[0]?.boss?.label()) seen.push(all[0].boss.name);
    return seen;`,
  "an element that an enum names": `
    enum Role { Owner = "o" }
    const by: Partial<Record<Role, User>> = { [Role.Owner]: it };
    return by[Role.Owner]?.isNamed("Ann") ? by[Role.Owner].name : 0;`,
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
  "an arrow with a comment before its body": `
    const f = (u: User | undefined) => // Its label.
      say("f", u)?.label();
    const g = (u: User | undefined) =>
      // Its label.
      u?.boss?.label();
    const h = (u: User | undefined) =>
      // With no line break after a "return".
      (say("h", u)?.label() ?? "none") + "!";
    return [f(it), f(undefined), g(it), g(undefined), h(it), h(undefined)];`,
  "an arrow with a call before it": `const f = (u: User | undefined) => say("f", u); return [it, undefined].map((u) => f(u)?.label(f(u)?.label()));`,
  "a default parameter": `const f = (u = it, l = say("u", u)?.label()) => l; return [f(), f(user("Ed"))];`,
  "a class field": `class K { static s = say("s", it)?.label(); l = say("k", it)?.label(); } return [K.s, new K().l];`,
  "a loop": `const seen = []; for (let u = it; u; u = say("up", u)?.chief()) seen.push(u.name); return seen;`,
  "an assignment that is tested": `
    const queue = [it, user("Ed"), undefined, it]; const seen: unknown[] = []; let u: User | undefined;
    while ((u = queue.shift())?.label()) seen.push(u.name);
    return seen;`,
  "an assignment that is tested further on": `
    const queue = [user("Ed", it), user("Flo")]; const seen: unknown[] = []; let u: User | undefined;
    while ((u = queue.shift())?.chief()?.label()) seen.push(u.name);
    let v: User;
    if ((v = user("Gus", it))?.boss?.chief()?.label(v.boss.name)) seen.push(v.name);
    return seen;`,
  "an assignment that changes its own argument": `
    const find = (by: { name: string }): User | undefined => say("find", it && user(by.name, it));
    let who: { name: string } | undefined = { name: "Ann" };
    return (who = find(who))?.isNamed("Ann") ? who.name : who;`,
  "an assignment to something wider": `
    const by: Record<string, unknown> = {};
    const o = { v: it, get u(): string { return "u"; }, set u(x: User | undefined) { this.v = x!; } };
    return [(o.u = it)?.label(), (by["a"] = it)?.label(), (by[say("key", "b")] = say("b", it))?.chief()?.label(), by["b"] === it];`,
  "an assignment that is made or not": `
    let u = none; let v = it;
    return [(u ??= user("Hal"))?.label(), (v &&= v.boss)?.label(), u.name, v?.name];`,
  "a value with a ! and the end of a comma": `
    const seen: unknown[] = [];
    if (it!?.kind() === "admin") seen.push(it.name);
    if ((say("a", 1), it)?.kind() === "guest") seen.push(it.name);
    if (it!.boss!?.kind() === "guest") seen.push(it!.boss!.name);
    if (it!?.friend()?.kind() === "admin") seen.push(it.name);
    return seen;`,
  "a ! that says a chain isn't cut short": `const sure: string = it?.friend()!?.label(); return sure;`,
  "a chain in parentheses": `return [(it?.friend())?.label(), (it?.chief() satisfies User | undefined)?.label()];`,
  "a condition in parentheses": `
    const a = it?.boss; const b = say("b", it); const seen: unknown[] = [];
    if ((it?.friend())?.label()) seen.push(it.name);
    if (((it?.friend())?.friend())?.label(it.name)) seen.push(it.name);
    while ((it && a)?.label(it.name)) { seen.push(it.name); break; }
    return [
      ...seen,
      (a && say("find", b))?.label(a.name),
      (say("find", b) && a && b)?.label(a.name),
      ((it && a)?.friend())?.label(it.name),
      (it?.boss ?? it?.run?.(1))?.label(it.name),
      ((it && a) || (it && b))?.label(it.name),
      ((it || it) && a)?.label(it.name),
      (say("c", a) ?? say("d", it))?.label(),
    ];`,
  "an assignment in a condition": `
    const a = it?.boss; let u: User | undefined; let v: User | undefined;
    const seen: unknown[] = [((u = it) && a)?.label(String(u?.name)), (a && (v = say("v", it)))?.label(String(v?.name))];
    seen.push((it && (v = say<User | undefined>("v", it))?.boss)?.label(String(v?.name)));
    seen.push((none ?? (v = say("v", it)))?.label(), v?.name, (say("w", 1), say("x", 2), v = a)?.label(v.name));
    if ((it && (none || (v = it)))?.label("!")) seen.push(it?.name);
    return seen;`,
  "a chain that is awaited": `return (await it?.friend())?.label(await it?.later(1));`,
  "a ! on a member before it": `
    const p: { in: { boss: User | null } } | undefined = it && { in: { boss: it } };
    const seen: unknown[] = [];
    if (p?.in.boss!.kind() === "admin") seen.push(p.in.boss.name);
    if (p?.in.boss!.friend().kind() === "admin") seen.push(p.in.boss.name);
    if (p?.in.boss!.friend().chief()?.kind() === "admin") seen.push(p.in.boss.name);
    return seen;`,
  "values before it that may be missing": `
    const s: { in?: { title: string; users?: User[] } } | undefined = it && { in: { title: "T", users: [it] } };
    return [
      s?.in?.users?.find((u) => u.name === "Ann")?.isNamed("Ann") ? s.in.users.length : 0,
      s?.in?.users?.at(0)?.label(s.in.title),
    ];`,
  "a promise as a condition": `
    const seen: unknown[] = [none?.later(1) ? "yes" : "no", (it?.later(2) && 1) || 2, !it?.friend().later(3)];
    if (it?.later(4)) seen.push(it.name);
    return seen;`,
  "a while condition": `let n = 0; let u = it; while (say("w", u)?.isNamed("Ann") && n++ < 2) u = u?.friend().boss; return n;`,
  "a switch": `switch (it?.label()) { case "Ann!": return 1; case undefined: return 2; default: return say("d", it)?.label(); }`,
  "a template and a spread": "return [`${it?.label()}`, ...(it?.label() ?? [])];",
  "an object": `return { a: it?.label(), [it?.label() ?? "k"]: 1 };`,
  "a statement": `it?.label(); say("s", it)?.label(); return 0;`,
  delete: `
    const o = { get: () => it };
    return [delete it?.friend().boss!.run, it && "run" in it, delete o.get()?.tools().next];`,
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

  /** As with ts-patch: the tree itself is emitted, and TypeScript writes `?.` for an older target. */
  it.each(
    Object.entries({
      ...CASES,
      "links with a ! further on": `return it?.friend().boss!.boss!.friend()!.label()!.length;`,
    })
  )("emitted for ES2019: %s", async (_name, body) => {
    const target = ts.ScriptTarget.ES2019;
    const options = { ...base, target, lib: ["lib.esnext.d.ts"], noEmit: false };
    const program = programOf({ [MAIN]: EXTENSIONS + both(body) }, options);
    let code = "";
    const write: ts.WriteFileCallback = (_fn, text) => (code = text);
    program.emit(program.getSourceFile(MAIN), write, undefined, false, {
      before: [
        (context) => (file) => {
          const checker = program.getTypeChecker();
          const hygiene = new HygieneContext();
          const { factory } = context;
          const ctx = new MacroContextImpl(program, checker, file, factory, context, hygiene);
          scanImportsForScope(file, globalResolutionScope, program);
          return new MacroTransformer(ctx, false).visit(file) as ts.SourceFile;
        },
      ],
    });
    expect(code).not.toContain("?.");
    expect(await outOf(code)).toEqual(await outOf(METHODS + both(body)));
  });

  /** The type guards: `check` without `--strict` doesn't narrow by an extension's, with or without a `?.`. */
  it.each(
    Object.entries({
      "a condition": `if (it?.isLed()) return it.boss.name; return none?.isLed() ? none.boss.name : 0;`,
      "compared with true": `return it?.isLed() === true ? it.boss.name : 0;`,
      "compared with false": `if (it?.isLed() !== true) return [it?.name]; return it.boss.name;`,
      "after another link": `const o = it && { in: it }; return o?.in.isLed() ? o.in.boss.name : 0;`,
      "an assertion": `it?.mustBeLed(); return it?.boss;`,
      "an assertion on a value that is there": `
        const f = (u: User) => { u?.mustBeLed(); return u.boss.name; };
        return it ? f(it) : 0;`,
      "a call that never returns": `
        const f = (u: User): string => { if (u.boss) return u.boss.name; u?.fail(); };
        return it ? f(it) : 0;`,
      // Only without `strictNullChecks`, where TypeScript narrows after the `?.` too.
      "an assertion that narrows": `it?.mustBeLed(); return it.led;`,
    })
  )("a type guard: %s", async (name, body) => {
    const led = `type Led = User & { boss: User; led?: 1 };\n`;
    const ordinary = `${METHODS.replace(
      /\n}\nconst user/,
      `
  isLed(): this is Led { return say("isLed", !!this.boss); }
  mustBeLed(): asserts this is Led { if (!this.boss) throw new RangeError(); }
  fail(): never { throw new TypeError(this.name); }
}
const user`
    )}${led}${both(body)}`;
    const extended = `${EXTENSIONS}${led}/** @extension */
function isLed(self: User): self is Led { return say("isLed", !!self.boss); }
/** @extension */
function mustBeLed(self: User): asserts self is Led { if (!self.boss) throw new RangeError(); }
/** @extension */
function fail(self: User): never { throw new TypeError(self.name); }
${both(body)}`;
    for (const strict of name === "an assertion that narrows" ? [false] : [true, false]) {
      const options = { ...base, strict };
      expect(errorsOf(programOf({ [MAIN]: ordinary }, options), MAIN)).toEqual([]);
      const { code, errors, strictErrors } = expand({ [MAIN]: extended }, { strict });
      expect(await outOf(code)).toEqual(await outOf(ordinary));
      expect([errors, strictErrors]).toEqual([[], []]);
    }
  });

  /** Extensions of types that no class can be. */
  it.each(
    Object.entries({
      "a value that may be null": {
        head: `/** @extension */ function orNobody(self: User | null): string { return say("orNobody", self ? self.name : "nobody"); }`,
        body: `const o = it && { m: none }; const sure: string = o!?.m.orNobody();
          return [o?.m.orNobody(), say("o", o)?.m.orNobody().length, sure];`,
        plain: `const o = it && { m: none }; const sure = o && orNobody(o.m);
          return [o && orNobody(o.m), say("o", o) && orNobody(o!.m).length, sure];`,
        // As for `m.orNobody()` with no `?.`.
        errorsLeft: ["TS2531 o!?.m", "TS18047 o?.m", `TS2531 say("o", o)?.m`],
      },
      "a value of any type": {
        head: `/** @extension */ function shown(self: unknown): string { return say("shown", typeof self); }`,
        body: `const x: unknown = it; const f = <T,>(t: T) => t?.shown(); return [f(it), f(0), say("x", x)?.shown(), x?.shown()];`,
        plain: `const f = <T,>(t: T) => t == null ? undefined : shown(t); return [f(it), f(0), say("x", it) && shown(it), it && shown(it)];`,
      },
      "a generic one, on its own result": {
        head: `/** @extension */ function firstOf<T>(self: readonly T[]): T | undefined { return say("first", self[0]); }`,
        body: `const us = it ? [{ in: it }] : []; return [us.firstOf()?.in.label(), us.firstOf()?.in.boss?.label()];`,
        plain: `const us = it ? [{ in: it }] : []; const a = firstOf(us), l = a && label(a.in); const b = firstOf(us)?.in.boss; return [l, b && label(b)];`,
      },
      "a member with a name that every value has": {
        head: `interface Named { readonly name: string; constructor?: undefined }
/** @extension */ function first(self: Named): string { return say("first", self.name[0]); }`,
        body: `const n: Named | undefined = it && { name: it.name, constructor: undefined }; return n?.first() === "A" ? n.name : 0;`,
        plain: `const n: Named | undefined = it && { name: it.name, constructor: undefined }; return n && first(n) === "A" ? n.name : 0;`,
      },
    })
  )("%s", async (_name, { head, body, plain, ...known }) => {
    const text = `${EXTENSIONS}${head}\n`;
    const { code, ...left } = expand({ [MAIN]: text + both(body) });
    expect(await outOf(code)).toEqual(await outOf(text + both(plain)));
    expect(left).toMatchObject({ ...NO_ERRORS, ...known });
  });

  /** Where the ordinary method's program has an error, so has this one: one, and the same. */
  it.each<[string, string, ts.CompilerOptions?]>([
    ["a missing result", `export const f = (u?: User): string => u?.label();`],
    [
      "a missing result, further back",
      `export const f = (u: User): string => u?.chief()?.label();`,
    ],
    [
      "a missing result, in parentheses",
      `export const f = (u?: User): string => (u?.friend())?.label();`,
    ],
    [
      "a missing result, in parentheses, of a value that is there",
      `export const f = (u: User): string => (u?.chief())?.label();`,
    ],
    ["a missing result, after a !", `export const f = (u?: User): string => u?.boss!.label();`],
    [
      "a missing result, awaited",
      `export const f = async (u?: User): Promise<string> => (await u?.friend())?.label();`,
    ],
    [
      "a missing result, by satisfies",
      `export const f = (u?: User): string => (u?.friend() satisfies User | undefined)?.label();`,
    ],
    [
      "a missing result, of a constant",
      `export const f = (u?: User): string => { const t = u?.friend(); return t?.label(); };`,
    ],
    [
      "a missing result, by a type parameter",
      `export const f = <U extends User | undefined>(find: () => U): string => find()?.label();`,
    ],
    ["a wrong argument", `export const f = (u?: User) => u?.friend().label(1);`],
    ["a wrong member of the result", `export const f = (u?: User) => u?.label().nope;`],
    [
      "what is in parentheses before a ?.",
      `export const f = (u?: User) => ((u?.boss)?.kind() === "admin" ? u.name : 0);`,
    ],
    [
      "what is compared after a chain in parentheses",
      `export const f = (u?: User) => ((u?.friend())?.kind() === "admin" ? u.name : 0);`,
    ],
    [
      "what is compared after a condition in parentheses",
      `export const f = (u?: User, v?: User) => ((u && v)?.kind() === "admin" ? v.name : 0);`,
    ],
    [
      "a condition of which one side says nothing",
      `export const f = (find: () => User | undefined, u?: User) => (u?.boss ?? find())?.label(u.name);`,
    ],
    [
      "a wrong assignment",
      `export const f = (u?: User) => { let w: string; return (w = u)?.label(); };`,
    ],
    [
      "a wrong assignment in a condition",
      `export const f = (u?: User, v?: User) => { let w: User; return (v || (w = u))?.label(); };`,
    ],
    [
      "a wrong assignment in a condition that narrows nothing",
      `export const f = (find: () => User | undefined, u?: User) => { let w: User; return (((w = u) && u) || find())?.label(); };`,
    ],
    [
      "what is before a ! and a ?.",
      `export const f = (u?: User) => (u!?.chief()!?.isNamed("Bo") ? u.name : 0);`,
    ],
    ["a use of what may be missing", `export const f = (u?: User) => u?.label() + u.name;`],
    [
      "a use of what is before a ?. and after a comma",
      `export const f = (u?: User) => (say("x", 1), u?.boss)?.label(u.name);`,
    ],
    [
      "a value that is never there",
      `export const f = (u: User | null) => { if (u) return 1; return u?.label(); };`,
    ],
    ["a comparison that is never true", `export const f = (u?: User) => u?.kind() === "nope";`],
    ["an unawaited promise", `export const f = (u: User) => { if (u.later(1)) return 1; };`],
    [
      "a missing object before it",
      `export const f = (m: { u?: User }[]) => m[0].u?.label();`,
      { noUncheckedIndexedAccess: true },
    ],
  ])("an error: %s", (_name, body, more) => {
    const expected = errorsOf(programOf({ [MAIN]: METHODS + body }, { ...base, ...more }), MAIN);
    expect(expected).toHaveLength(1);
    const { strictErrors } = expand({ [MAIN]: EXTENSIONS + body }, more);
    expect(strictErrors.map((e) => e.replace(/ .*/, ""))).toEqual([expected[0].replace(/ .*/, "")]);
  });

  it("an error: a member that only one side of a ??= has", () => {
    const { strictErrors } = expand({
      [MAIN]: `${EXTENSIONS}interface Admin extends User { readonly role: string }
/** @extension */
function same<U extends User>(self: U): U { return self; }
export const f = (u?: User, a?: Admin) => (u ??= a)?.same().role;`,
    });
    expect(strictErrors).toEqual(["TS2339 Property 'role' does not exist on type 'User'."]);
  });

  it("an error: a value in the chain that may be null", () => {
    const body = `export const f = (o?: { m: User | null }) => o?.m.label();`;
    const [expected] = errorsOf(programOf({ [MAIN]: METHODS + body }, base), MAIN);
    expect(expected).toBe("TS18047 'o.m' is possibly 'null'.");
    expect(expand({ [MAIN]: EXTENSIONS + body }).strictErrors).toContain(expected);
  });

  /** `self` gives back what it is called on, so the type of the result is that of the value. */
  const SELVES = (
    ["; self(id?: string): this; becomeLeaf(): asserts this is Leaf", ""] as const
  ).map(
    (self) => `import "typesugar";
interface El { readonly id: string; readonly parent?: Leaf${self} }
interface Leaf extends El { readonly next?: El }
interface Team { readonly id: string; readonly title: string; readonly next?: Admin${self} }
interface Member { readonly id: string; readonly next?: Team${self} }
interface Admin extends Member { readonly rank: number }
interface Step { readonly id: string; readonly first: number; readonly next?: Member${self} }
interface Box<A> extends Leaf { readonly of: A; readonly root: Leaf }
declare const boxOf: <A>(of: A) => Box<A> | undefined;
declare function mustBeLeaf(it: El): asserts it is Leaf;
declare function fail(): never;
declare class Lock { readonly key: string; open(): asserts this is Lock & { readonly isOpen: true } }
declare global { interface ImportMeta { user?: El } }
const say = <A,>(it: A): A => it;
const leafOf = (it?: El): Leaf | undefined => it?.parent;
const isLeaf = (it: El): it is Leaf => "next" in it;
interface A { w?: Leaf; readonly a: 1 }
interface B { w?: El; readonly b: 1 }
`
  );
  const ORDINARY = SELVES[0];
  const EXTENDED = `${SELVES[1]}/** @extension */
function self<A>(it: A, id?: string): A { return it; }
/** @extension */
function becomeLeaf(it: El): asserts it is Leaf {}
`;

  /** What is assigned is read again for the call: as the value was, and not as it is by then. */
  it("the types of values that are assigned", () => {
    const body = `export function up(e: El | undefined) { while ((e = e!.parent)?.self(e.id)) e.id; return (e = e?.parent)?.self(); }
export function wide(e: El, w: El | string | undefined) { if ((w = e.parent)?.self(w.id)) return w.id; return (w = e.parent)?.self(); }
export function untyped(e: El) { let u; u = e; const t = (u = u.parent)?.self(); let m; m = e.parent; return [t, (m = m?.parent)?.self(), m] as const; }
export const any = (w: any, e?: Leaf) => (w = e)?.self();
export const member = (o: { w?: { id: string } }, e?: Leaf) => (o.w = e)?.self(o.w.id);
export const named = (w: { id: string } | undefined, o: { w?: Leaf }) => (w = o.w)?.self(w.id);
export const and = (w: { id: string } | undefined, e?: Leaf) => (w &&= e)?.self();
export function filled(p: Team | Member | undefined, m?: Member) { if (!p) return (p ??= m)?.self(); }
export const ands = (w: { id: string } | undefined, e?: Leaf) => ((w = e) && e?.next)?.self(w?.id);
export const comma = (w: { id: string } | undefined, e?: Leaf) => (say(1), (w = e))?.self(w.id);
export function commas(e: Leaf) { let w: El; return (w = e, e.next)?.self(w.id); }
export function moved(p: Team | Member | undefined, t: Team) { p = t; return (p = p.next, p)?.self(); }
export function changed(p: Team | Member | undefined, t: Team) { p = t; return (p = p.next)?.self(); }
export function inside(o: { p?: Team | Member }, t: Team) { o.p = t; return (o.p = o!["p"].next)?.self(); }
export function twice(p: Team | Member | undefined, t: Team, q?: Admin) { p = t; return (q && (p = p.next))?.self(); }
export function either(p: Step | Member | undefined, s: Step, q?: Admin) { p = s; return (q || (p = p.next))?.self(); }
export const or = (w: { id: string } | undefined, e?: Leaf) => ((w = e) ?? e?.next)?.self();
export function whole(p: Team | Member | undefined, t: Team, q?: Admin) { p = t; return (say(p = p.next) && q)?.self(); }
export function pattern(p: Team | Member | undefined, t: Team, q?: Admin) { p = t; return (({ next: p } = p) && q)?.self(); }
export function own(this: { p?: Team | Member }, t: Team) { this.p = t; return (this.p = this.p.next)?.self(); }
export const others = (o: { w?: { id: string } }, a: { w?: Leaf }) => (o.w = a.w)?.self(o.w.id);
export const supplied = (w: El | undefined, e: Leaf, q?: Leaf) => { w = e; return (leafOf(w = w.self()) && q?.next)?.self(q?.id); };
export function keyed(r: Record<string, Team | Member | undefined>, t: Team) { const k = "a"; r.a = t; return (r[k] = r.a.next)?.self(); }
export function numbered(ps: (Team | Member | undefined)[], t: Team) { ps[0] = t; return (ps["0"] = ps[0].next)?.self(); }
export function boxed(e: El | undefined) { if (e?.parent) return (e = boxOf(e!.parent))?.self(); }
export function boxes(e: El | undefined) { if (e?.parent) return (e = boxOf((say(1), e).parent))?.self(); }
export function inner(b: Box<unknown> | undefined) { if (b?.root.next) return (b = boxOf(b.root.next))?.self(); }
export function leaf(e: Leaf | undefined) { if (e && (!e.next || isLeaf(e.next))) return (e = boxOf(e.next))?.self(); }
export function guarded(e: El | undefined) { if (e && isLeaf(e)) return (e = boxOf(e))?.self(); }
export const missing = (e: El | undefined) => (e = boxOf(e))?.self();
export const parents = (parent: El | undefined) => (parent = parent?.parent)?.self(parent.id);
export const union = (w: El | Team | undefined, o: { w?: Leaf }) => (w = o.w)?.self(w.id);
export const cached = (e: El | undefined, f?: El) => (e ??= f)?.self(e.id);
export const nested = (w: Leaf | undefined, v: El | undefined, e?: Leaf) => (w = (v = e))?.self(w.id);
export function chained(w: { id: string } | undefined, p: Team | Member | undefined, t: Team) { p = t; return (w = (p = p.next))?.self(); }
export function holder(o: A | B, a: A, b: B, e?: Leaf) { o = a; return (o.w = (o = b, e))?.self(); }
export function copied(to: (Team | Member | undefined)[], from: (Member | undefined)[]) { for (let i = 0; i < 3; i++) (to[i] = from[i])?.self().next?.title; }
export const at = (to: Record<string, Team | Member | undefined>, k: { id: string }, m?: Member) => (to[k.id] = m)?.self();
export function tested(p: Step | Member | undefined, m: Member, s?: Step) { p = m; return (p.next && (p = s))?.self(); }
export const other = (e: Leaf | undefined, es: Leaf[]) => (e = es.find((o) => o !== e))?.self(e.id);
export function after(e: { id: string } | undefined, o: { w?: Leaf }) { if (o.w?.next && "next" in o.w.next) return (e = o.w)?.next?.self(e.id); }
export const meta = import.meta.user?.self(import.meta.user.id);
export const asserted = (w: Box<unknown> | undefined, e: El) => (w = boxOf({ e, n: (mustBeLeaf(e), 1) }))?.self();
export const assertedLast = (w: Box<unknown> | undefined, e: El) => (w = boxOf([e, (void 0, mustBeLeaf(e))]))?.self();
export const assertedInAnd = (e: El, isOn?: true) => (isOn && boxOf({ e, n: (mustBeLeaf(e), 1) }))?.self();
export const assertedByMethod = (w: Box<unknown> | undefined, lock: Lock) => (w = boxOf({ lock, n: (lock.open(), 1) }))?.self();
export const assertedByExtension = (w: Box<unknown> | undefined, e: El) => (w = boxOf({ e, n: (e.becomeLeaf(), 1) }))?.self();
export const never = (w: Box<unknown> | undefined, e?: El) => (w = boxOf({ e, n: e ?? (fail(), 1) }))?.self();
export const neverInAnElse = (w: Box<unknown> | undefined, e: El) => (w = boxOf({ e, n: isLeaf(e) ? 1 : (say(1), fail()) }))?.self();
export const neverInAnd = (e?: El, isOn?: true) => (isOn && boxOf({ e, n: e ?? (fail(), 1) }))?.self();
export const inStaticBlock = (w: Box<unknown> | undefined, e: El) => (w = boxOf({ e, n: class { static { mustBeLeaf(e); } } }))?.self();
export const typeOfItself = (o: { w?: Team | Box<unknown> }) => (o.w = boxOf<typeof o.w>(undefined))?.self();
export const typeOfItselfInCast = (o: { w?: Team | Box<unknown> }) => (o.w = boxOf(1) as Box<typeof o.w> | undefined)?.self();
export const onTheSpot = (w: Box<unknown> | undefined, e?: El) => (w = boxOf({ e, n: (() => { if (!e) throw e; return 1; })() }))?.self();
export const counted = (w: Box<unknown> | undefined, i: 1 | 2 | 3) => (w = boxOf({ i, n: i++ }))?.self();
export function removed(w: Box<unknown> | undefined, o: { w?: Leaf }) { if (o.w) return (w = boxOf([o.w, delete o.w]))?.self(); }
export function grown(w: Box<unknown> | undefined) { const all = []; all.push(1); return (w = boxOf([all, all.push("a")]))?.self(); }
export function grownInParentheses(w: Box<unknown> | undefined) { const all = []; all.push(1); return (w = boxOf([all, (all).push("a")]))?.self(); }
export function grownFromNothing(w: Box<unknown> | undefined) { let all = undefined; all = []; all.push(1); return (w = boxOf([all, all.push("a")]))?.self(); }
export function filling(w: El | undefined, es: Leaf[]) { const all: El[] = []; return (w = es.at(all.push(es[0])))?.self(w.id); }
export function part(this: { w?: El; root: Leaf }) { return (this.w = this.root.next)?.self(this.w.id); }
export function queue(this: { w?: El; waiting: Leaf[] }) { return (this.w = this.waiting.shift())?.self(this.w.id); }
export const siblings = (o: { a?: El; b?: Leaf }) => (o.a = o.b)?.self(o.a.id);
export const counter = (w: El | undefined, es: Leaf[], i: number) => (w = es.at(i++))?.self(w.id);
export const sequence = (w: El | undefined, e?: Leaf) => (w = (void 0, e))?.self(w.id);
export const chain = (w: { id: string } | undefined, v: El | undefined, e?: Leaf) => (w = v = e)?.self(w.id);
export const chainOfMember = (o: { w?: El }, v: El | undefined, e?: Leaf) => (o.w = v = e)?.self(o.w.id);
export const through = (w: Box<El> | undefined, v: El | undefined, e: El) => (w = boxOf<El>(v = e))?.self(w.id);
export const inFunction = (w: El | undefined, es: Leaf[]) => (w = es.find((e) => { let id; id = e.id; return id; }))?.self(w.id);
export const memberUp = (o: { w?: El }) => (o.w = o.w!.parent)?.self(o.w.id);
export const andUp = (w: El | undefined) => (w = w && w.parent)?.self(w.id);
export const andInside = (w: El | undefined) => (w = boxOf(w && 1))?.self();
export const andLast = (w: El | undefined, e: Leaf) => (w = boxOf(e && w))?.self();
export const swapped = (w: El | undefined, v: Leaf | undefined) => (w = v = w!.parent)?.self(w.id);
`;
    expect(errorsOf(programOf({ [MAIN]: ORDINARY + body }, base), MAIN)).toEqual([]);
    const { checked, ...left } = expand({ [MAIN]: EXTENDED + body });
    expect(left).toMatchObject(NO_ERRORS);
    const typesIn = (text: string): string[] => {
      const program = programOf({ [MAIN]: text }, base);
      const checker = program.getTypeChecker();
      const module = checker.getSymbolAtLocation(program.getSourceFile(MAIN)!)!;
      return checker.getExportsOfModule(module).map((s) => {
        const type = checker.getTypeOfSymbol(s);
        const [call] = type.getCallSignatures();
        return `${s.name}: ${checker.typeToString(call ? call.getReturnType() : type)}`;
      });
    };
    expect(typesIn(checked)).toEqual(typesIn(ORDINARY + body));
  });

  it("the type that the variable gives to what is assigned", () => {
    const { strictErrors } = expand({
      [MAIN]: `${EXTENDED}type Tags = ("a" | "b")[] | undefined;
export const f = (w: string | Tags, isOn: boolean): Tags => { const tags = (w = isOn ? ["a"] : undefined)?.self(); return tags; };`,
    });
    expect(strictErrors).toEqual([]);
  });

  /** The value is written once then, and what it narrows and assigns isn't known afterwards. */
  it.each([
    [
      "assigned in a condition",
      `export const f = (w: El | undefined, e?: Leaf) => ((w = e) && e?.next)?.self(w.id);`,
      "TS18048 'w' is possibly 'undefined'.",
    ],
    [
      "assigned a part of a union that is read for it",
      `export const f = (p: Team | Member | undefined) => { while ((p = p?.next)?.self()) p.id; };`,
      "TS18048 'p' is possibly 'undefined'.",
    ],
    [
      "assigned what is found by the variable itself",
      `export const f = (w: El | undefined) => (w = leafOf(w))?.self(w.id);`,
      "TS18048 'w' is possibly 'undefined'.",
    ],
    [
      "assigned what is after a call and a comma",
      `export const f = (w: El | undefined, e?: Leaf) => (w = (say(1), e))?.self(w.id);`,
      "TS18048 'w' is possibly 'undefined'.",
    ],
    [
      "assigned inside a value that isn't narrowed",
      `export const f = (es: Map<string, El>) => { let k: string; es.get((k = "a"))?.self(); return k; };`,
      "TS2454 Variable 'k' is used before being assigned.",
    ],
    [
      "narrowed by an assertion inside such a value",
      `export const f = (e: El) => { boxOf((mustBeLeaf(e), 1))?.self(); return e.next; };`,
      "TS2339 Property 'next' does not exist on type 'El'.",
    ],
    [
      "narrowed by a call inside such a value that never returns",
      `export const f = (e?: El) => { boxOf(e ?? (fail(), 1))?.self(); return e.id; };`,
      "TS18048 'e' is possibly 'undefined'.",
    ],
  ])("a false error that is left: a use of what is %s", (_name, body, error) => {
    expect(errorsOf(programOf({ [MAIN]: ORDINARY + body }, base), MAIN)).toEqual([]);
    expect(expand({ [MAIN]: EXTENDED + body }).strictErrors).toEqual([error]);
  });

  it("an error: the empty string that a &&= can have", () => {
    const { strictErrors } = expand({
      [MAIN]: `${EXTENDED}export const f = (w?: string, n?: "a" | "b"): "a" | "b" | undefined => (w &&= n)?.self();`,
    });
    expect(strictErrors).toHaveLength(1);
    expect(strictErrors[0]).toContain(`TS2322 Type '"" | "a" | "b" | undefined' is not assignable`);
  });

  it("an error: a missing result, of a property that is optional and never undefined", () => {
    const { strictErrors } = expand(
      {
        [MAIN]: `import "typesugar";
interface User { readonly name: string; readonly boss?: User }
/** @extension */
function friend(self: User): User { return self; }
/** @extension */
function label<A>(self: A): string { return String(self); }
export const f = (u: User): number => u.friend().boss?.label().length;`,
      },
      { exactOptionalPropertyTypes: true }
    );
    expect(strictErrors).toEqual([
      "TS2322 Type 'number | undefined' is not assignable to type 'number'.   Type 'undefined' is not assignable to type 'number'.",
    ]);
  });

  it.each([
    [
      "a member that the value of an assignment doesn't have",
      `export const f = (t: Team) => { let p: Team | Member | undefined = t; return (p = p.next)?.self().title; };`,
    ],
    [
      "a member that the value of an assignment to a key doesn't have",
      `export const f = (r: Record<string, Team | Member | undefined>, t: Team) => { const k = "a"; r.a = t; return (r[k] = r.a.next)?.self().title; };`,
    ],
    [
      "a use of what is after a comma, further back in the chain",
      `export const f = (e?: El) => (say(1), e?.parent)?.self(e.id)?.self();`,
    ],
  ])("an error: %s", (_name, body) => {
    const expected = errorsOf(programOf({ [MAIN]: ORDINARY + body }, base), MAIN);
    expect(expected).toHaveLength(1);
    expect(expand({ [MAIN]: EXTENDED + body }).strictErrors).toEqual(expected);
  });

  it.each([true, false])("the declarations, with strict: %s", (strict) => {
    const body = `export const kind = (u: User | undefined) => u?.kind();
export const size = (us: User[]) => us[0]?.label().length;
export const next = (u?: User) => u?.friend().chief()?.tools().next;
export const found = (us: User[]) => us.find((u) => u.name)?.label();
export const sure = (u?: User) => u!?.friend()?.label();
export const both = (u: User) => [u?.kind(), u.boss?.isNamed("a")] as const;
export const late = async (u?: User) => await u?.later(1);
export const waited = async (u?: User) => (await u?.friend())?.label();
export const told = (u?: User) => u?.friend()!?.label();`;
    const declarations = (text: string): string => {
      const options = { ...base, strict, noEmit: false, declaration: true };
      const program = programOf({ [MAIN]: text }, options);
      let out = "";
      const write: ts.WriteFileCallback = (_fn, content) => (out = content);
      program.emit(program.getSourceFile(MAIN), write, undefined, true);
      return out.slice(out.indexOf("export declare const kind"));
    };
    const { checked } = expand({ [MAIN]: EXTENSIONS + body }, { strict });
    expect(declarations(checked)).toBe(declarations(METHODS + body));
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
/** @extension */
function same<A>(self: A, other: () => A, E: Eq<A>): boolean { return E.equals(self, other()); }
const run = (u?: User, p?: P) => [
  u?.label(mark()), u?.label("?").shout(), u?.name.shout(), p?.equals({ n: Number(mark() === "!") }), p?.same(() => ({ n: mark().length }), P.Eq),
];
export const out = [run({ name: "ann" }, { n: 2 }), log.splice(0), run(), log.splice(0)];
`,
    });
    expect(await outOf(code, { "./users.js": library })).toEqual([
      ["ann!", "ANN?", "ANN", false, false],
      ["mark", "label", "label", "mark", "mark"],
      [undefined, undefined, undefined, undefined, undefined],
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
export class Held<A> {
  constructor(private readonly it: A | null) {}
  get(other: A): A { return this.it === null ? other : this.it; }
}
export const held = <A,>(a: A | null): Held<A> => new Held(a);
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
type Nullable<A> = A | null;
/** @opaque Nullable<A> */
export interface Held<A> { get(other: A): A }
export function get<A>(h: Held<A>, other: A): A { const v: any = h; return v === null ? other : v; }
export const held = <A,>(a: A | null): Held<A> => a as any;
`;

const MAYBE_USE = `import { type Maybe, type Box, type Held, Just, Nothing, box, held } from "./maybe.js";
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
  "a value that is never missing, and can be null or undefined": `
    const m: Maybe<number | undefined> = it === undefined ? Nothing : it.map((p) => p.in?.n);
    return [m?.or(say("arg", 9)), say("m", m)?.or(8)];`,
  "a type whose tag names another": `
    const h = it === undefined ? undefined : held<number>(it.has(() => true) ? 1 : null);
    return [h?.get(say("arg", 9)), say("h", h)?.get(8)];`,
  "an arrow run again in its own chain": `
    const f = (m: Maybe<P> | undefined): number | undefined => say("f", m)?.filter((p) => !p.in || f(Just(p.in)) === 5).or({ n: 9 }).n;
    return f(it);`,
  "a function run again in its own chain": `
    const make = (n: number): Maybe<P> | undefined => it?.map(() => ({ n }));
    function f(n: number): number | undefined {
      return make(n)?.filter(() => n === 0 || f(n - 1) !== n).or({ n: 9 }).n;
    }
    return f(2);`,
  "a default run again in its own chain": `
    const make = (n: number): Maybe<P> | undefined => it?.map(() => ({ n }));
    function f(n: number, x = make(n)?.filter(() => n === 0 || f(n - 1) !== n).or({ n: 9 }).n): number | undefined { return x; }
    function g(n: number, { x = make(n)?.filter(() => n === 0 || g(n - 1) !== n).or({ n: 9 }).n } = {}): number | undefined { return x; }
    const keys: Record<number, number> = { 0: 0, 1: 1, 2: 2 };
    function h(n: number, { [make(n)?.filter(() => n === 0 || h(n - 1) !== n).or({ n: 9 }).n ?? 0]: x } = keys): number { return x; }
    return [f(2), g(2), h(2)];`,
  "a class field run again in its own chain": `
    const make = (n: number): Maybe<P> | undefined => it?.map(() => ({ n }));
    let n = 2;
    class K { x: number | undefined = make(n)?.filter(() => n-- === 0 || new K().x !== 9).or({ n: 9 }).n; }
    return new K().x;`,
  "a loop": `const seen = []; for (const m of [it, undefined, Nothing as Maybe<P>]) seen.push(m?.map((p) => p.n).or(9)); return seen;`,
  "a generic one": `
    const g = <M extends Maybe<P>>(m: M | undefined) => m?.map((p) => p.n).or(9);
    return g(it);`,
};

/** Has `Maybe`'s methods inlined until what it returns is called. */
function inlineMaybe(): () => void {
  return registerTypeRewriteProvider({
    name: "test: Maybe, inlined",
    derive: (declaration) =>
      declaration.getSourceFile().fileName === MAYBE && declaration.name.text === "Maybe"
        ? {
            typeName: "Maybe",
            underlyingTypeText: "A | null",
            sourceModule: "./maybe.js",
            declarationFile: MAYBE,
            methods: new Map(["map", "filter", "or", "has"].map((name) => [name, name])),
            methodInlines: new Map([
              ["map", { kind: "null-check-apply" }],
              ["filter", { kind: "null-check-predicate" }],
              ["or", { kind: "null-coalesce-value" }],
            ]),
            transparent: true,
          }
        : undefined,
  });
}

/** `body` with the class and with the erased type, both run and checked. */
async function erasedAgainstClass(body: string, more: ts.CompilerOptions = {}) {
  const use = MAYBE_USE + body;
  const ordinary = { [MAYBE]: MAYBE_CLASS, [MAIN]: use };
  const erased = { [MAYBE]: MAYBE_ERASED, [MAIN]: use };
  expect(errorsOf(programOf(ordinary, base), MAIN)).toEqual([]);
  const expected = await outOf(use, { "./maybe.js": MAYBE_CLASS });
  const { code, errorsLeft, errors, strictErrors } = expand(erased, more);
  const actual = await outOf(code, { "./maybe.js": MAYBE_ERASED });
  return { expected, actual, code, left: { errorsLeft, errors, strictErrors } };
}

describe("?. before a member of an @opaque type is the ?. of JavaScript", () => {
  it.each(Object.entries(ERASED_CASES))("%s", async (_name, body) => {
    const { expected, actual, left } = await erasedAgainstClass(erasedBoth(body));
    expect(actual).toEqual(expected);
    expect(left).toEqual(NO_ERRORS);
  });

  /** As the playground has them: `m != null ? f(m) : null` for `m.map(f)`. */
  it.each(Object.entries(ERASED_CASES))(
    "with methods that are inlined: %s",
    async (_name, body) => {
      const called = await erasedAgainstClass(erasedBoth(body));
      const stop = inlineMaybe();
      try {
        const { expected, actual, code, left } = await erasedAgainstClass(erasedBoth(body));
        expect(actual).toEqual(expected);
        expect(left).toEqual(NO_ERRORS);
        if (/\.(map|filter|or)\(/.test(body)) expect(code).not.toBe(called.code);
      } finally {
        stop();
      }
    }
  );

  it("without strictNullChecks, where the types don't say what is null", async () => {
    for (const name of ["two methods", "a type whose tag names another"]) {
      const body = erasedBoth(ERASED_CASES[name]);
      const { expected, actual, left } = await erasedAgainstClass(body, { strict: false });
      expect(actual).toEqual(expected);
      expect(left).toEqual(NO_ERRORS);
    }
  });

  it("and of an @adt type, where a variant is null", async () => {
    const shapes = `import "typesugar";
export interface Circle { readonly radius: number }
export interface Square { readonly side: number }
export interface Empty {}
/** @adt { Empty: null } */
export type Shape = Circle | Square | Empty;
export function area(s: Shape): number {
  return s === null ? 0 : "side" in s ? s.side ** 2 : 3 * (s as Circle).radius ** 2;
}
export function same(s: Shape): Shape { return s; }
export const empty: Shape = null as any;
`;
    const use = `import { type Shape, empty } from "./shapes.js";
/** @extension */
import { area, same } from "./shapes.js";
const areas = (s: Shape | undefined, t: Shape | string | undefined) =>
  [s?.area(), s?.same().area(), typeof t === "string" ? t : t?.area()];
export const out = [areas({ side: 2 }, { radius: 1 }), areas(empty, empty), areas(undefined, undefined)];
`;
    const { code, ...left } = expand({ [path.join(DIR, "shapes.ts")]: shapes, [MAIN]: use });
    expect(await outOf(code, { "./shapes.js": shapes })).toEqual([
      [4, 4, 3],
      [0, 0, 0],
      [undefined, undefined, undefined],
    ]);
    expect(left).toMatchObject(NO_ERRORS);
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
      "after a chain that can be cut short, for a value that is undefined",
      `/** @extension */ function firstMaybe(self: P): Maybe<number | undefined> { return Just(self.n); }
export const f = (p?: P) => p?.firstMaybe()?.or(1);`,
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

  it("whose advice is one that works", () => {
    const helpFor = (type: string): string | undefined => {
      const files = {
        [MAYBE]: MAYBE_ERASED,
        [MAIN]: `${MAYBE_USE}export const f = (m: ${type}) => m?.or(1);`,
      };
      const program = programOf(files, base);
      const { diagnostics } = transformCode(files[MAIN], { program, fileName: MAIN });
      return diagnostics.find((d) => d.message.includes("[TS9233]"))?.message;
    };
    expect(helpFor("Maybe<number> | null")).toContain("use 'undefined' for a missing one");
    expect(helpFor("Maybe<number> | undefined")).toBeUndefined();
    expect(helpFor("Maybe<number | undefined> | undefined")).toContain(
      "use the type's own empty value alone"
    );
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

  it("is one chain in the checked text, which starts with what TypeScript narrows", () => {
    const { checked } = expand({
      [MAIN]: `${EXTENSIONS}export const f = (u: User | undefined, find: () => User | undefined) => [
  u?.label(),
  u?.chief()?.label(),
  find()?.label(),
  u!.label?.(),
  (u?.friend())?.label(),
  (u && find())?.label(),
  (u?.boss ?? find())?.label(),
];`,
    });
    const first = `toString().split("").reduce(f => f, `;
    const lines = checked.slice(checked.indexOf("export const f")).split(/,?\n\s*/);
    expect(lines.slice(1, 8)).toEqual([
      `u?.constructor.${first}{ label }).label(u!)`,
      `u?.constructor.${first}[{ label }]).pop()?.label(u?.constructor.${first}{ chief }).chief(u!)!)`,
      `[{ label }].pop()?.label(find()!)`,
      `label(u!)`,
      `(u?.constructor)?.constructor.${first}[{ label }]).pop()?.label((u?.constructor.${first}{ friend }).friend(u!))!)`,
      `(u && find())?.constructor.${first}[{ label }]).pop()?.label((u && find())!)`,
      `[{ label }].pop()?.label((u?.boss ?? find())!)`,
    ]);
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

  it("puts a function around it in a class field and a default, and not in the checked text", () => {
    const { code, checked } = expand({
      [MAIN]: `${EXTENSIONS}export const f = (us: User[], l = us[0]?.label()) => l;
export class K { constructor(readonly us: User[]) {} l = this.us[0]?.label(); }`,
    });
    const isMissing = String.raw`=> \{\s+var _it\d?;\s+return \(+_it\d? = `;
    expect(code).toMatch(new RegExp(String.raw`l = \(\(\) ${isMissing}us\[0\]\)`));
    expect(code).toMatch(new RegExp(String.raw`l = \(\(\) ${isMissing}this\.us\[0\]\)`));
    expect(checked.slice(checked.indexOf("export const f"))).not.toContain("return");
  });

  it("prints a comment before a statement once", () => {
    const code = codeOf(`export const f = (u: User | undefined, us: User[]) => {
  // One.
  u?.label();
  // Two.
  us[0]?.label().trim();
  // Three.
  return u?.friend().label();
};`);
    expect(code).toContain("// One. (u == null ? undefined : label(u)); // Two. ((_it = us[0])");
    expect(code).toContain("label(_it).trim()); // Three. return (u == null ?");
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

  it("has its variable in an arrow that a macro puts around the chain", async () => {
    globalRegistry.register(
      defineExpressionMacro({
        name: "__testLater",
        module: "test-macros",
        description: "async () => x",
        expand: ({ factory: f }, _call, [x]) => {
          const isAsync = [f.createModifier(ts.SyntaxKind.AsyncKeyword)];
          return f.createArrowFunction(isAsync, undefined, [], undefined, undefined, x);
        },
      })
    );
    const { code, errors } = expand({
      [MAIN]: `import { __testLater } from "test-macros";
${EXTENSIONS}const users = [user("Ann"), undefined];
export const out = (async () => [await __testLater(users[0]?.label(await "?"))(), await __testLater(users[1]?.label(await "?"))()])();`,
    });
    expect(errors).toEqual([]);
    expect(await outOf(code)).toEqual(["Ann?", undefined]);
  });

  // The copy is made of the source, where `.second` is the declared member that isn't there.
  it("is in no copy of a generic function for an instance", async () => {
    const { code, errors, strictErrors } = expand({
      [MAIN]: `import type { Eq } from "@typesugar/std";
declare global { interface Array<T> { second(): T } }
/** @extension */
function second<T>(self: readonly T[]): T { return self[1]!; }
const eqNumber: Eq<number> = { equals: (a, b) => a === b, notEquals: (a, b) => a !== b };
const f = <A,>(x: A, xs: A[] | undefined, E: Eq<A>) => (E.equals(x, x) ? xs?.second() : x);
export const out = [f(1, [1, 2], eqNumber), f(1, undefined, eqNumber)];`,
    });
    expect([errors, strictErrors]).toEqual([[], []]);
    expect(await outOf(code)).toEqual([2, undefined]);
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
