/**
 * A call in a `let:`/`yield:` block that needs an `= implicit()` instance gets
 * the enclosing function's: until the block is expanded, the checker gives its
 * bindings the type `any`.
 */
import { describe, it, expect } from "vitest";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { transformShared } from "./shared-pipeline.js";

const HEAD = `
import "@typesugar/std/syntax/do";
import { implicit } from "typesugar";
interface Show<A> { show(a: A): string }
/** @impl Show<any> */
const showAny: Show<any> = { show: (a) => "any:" + a };
function one<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
function two<A>(a: A, b: A, S: Show<A> = implicit()): string { return S.show(a) + S.show(b); }
function log<A>(to: any, a: A, S: Show<A> = implicit()): void { to.log(S.show(a)); }
function item<A>(o: { v: A }, S: Show<A> = implicit()): string { return S.show(o.v); }
function first<A>(xs: A[], S: Show<A> = implicit()): string { return S.show(xs[0]); }
function list<A>(xs: readonly A[], S: Show<A[]> = implicit()): string { return S.show([...xs]); }
`;

describe("= implicit() in a seq: block", () => {
  it.each([
    ["a binding", "A[]", "Show<A>", "one(b)", "one(b, S)"],
    ["a binding in an object", "A[]", "Show<A>", "item({ v: b })", "item({ v: b }, S)"],
    ["a binding's property", "{ v: A }[]", "Show<A>", "one(b.v)", "one(b.v, S)"],
    ["a binding that is an object", "{ v: A }[]", "Show<A>", "item(b)", "item(b, S)"],
    ["a binding that is a list", "A[][]", "Show<A>", "first(b)", "first(b, S)"],
    ["a list of a binding", "A[]", "Show<A[]>", "list([b])", "list([b], S)"],
    ["a list, for a list", "A[][]", "Show<A[]>", "list(b)", "list(b, S)"],
    ["a binding given twice", "A[]", "Show<A>", "two(b, b)", "two(b, b, S)"],
    ["a binding beside another any", "A[]", "Show<A>", "log(other, b)", "log(other, b, S)"],
    [
      "what a binding's method returns",
      "{ get(): A }[]",
      "Show<A>",
      "one(b.get())",
      "one(b.get(), S)",
    ],
    ["a callback's parameter", "A[][]", "Show<A>", "b.map((x) => one(x))", "one(x, S)"],
  ])("%s", (_what, xs, show, call, expected) => {
    const { code, diagnostics } = transformShared(`${HEAD}
declare const other: any;
function outer<A>(xs: ${xs}, S: ${show} = implicit()) {
  return seq: { b << xs; } yield: { ${call} }
}
`);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(JSON.stringify(diagnostics)).not.toContain("without knowing");
    expect(code).toContain(expected);
  });

  const outerOf = (xs: string, call: string) => `
function outer<A>(xs: ${xs}, a: A, other: any, S: Show<A> = implicit()) {
  return seq: { b << xs; } yield: { ${call} }
}
`;
  const errorsOf = (code: string) =>
    transformShared(code)
      .diagnostics.filter((d) => d.severity === "error")
      .map((d) => d.message);
  const NO_ANY = HEAD.replace("/** @impl Show<any> */\n", "").replace(/const showAny.*\n/, "");

  it.each([
    ["a list of any", "any[]", "one(b)", "_any_0__(b)"],
    ["a property of type any", "{ v: any }[]", "one(b.v)", "_any_0__(b.v)"],
    [
      "a function that returns any",
      "{ raw: string }[]",
      "one(JSON.parse(b.raw))",
      "_any_0__(JSON.parse(b.raw))",
    ],
    ["a method that returns any", "{ json(): any }[]", "one(b.json())", "_any_0__(b.json())"],
  ])("a value from %s gets an instance for any, or none", (_what, xs, call, expected) => {
    const { code, diagnostics } = transformShared(HEAD + outerOf(xs, call));
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(code).toContain(expected);
    expect(errorsOf(NO_ANY + outerOf(xs, call))).toEqual([
      expect.stringContaining("No instance found for `Show<any>`"),
    ]);
  });

  it("a = binding of a method that returns any gets no enclosing instance", () => {
    const code = `${NO_ANY}
function outer<A>(xs: { json(): any }[], S: Show<A> = implicit()) {
  return seq: { b << xs; v = b.json(); } yield: { one(v) }
}
`;
    expect(errorsOf(code)).toEqual([expect.stringContaining("No instance found for `Show<any>`")]);
  });

  it.each([
    ["one of two type arguments", "r: Two<A, E>", "b << r"],
    ["one of two that its `map` doesn't pass", "r: Two<A, E> & Mapped<string>", "b << r"],
    ["a value with a fallback of another type", "p: Promise<A>, q: Promise<string>", "b << p || q"],
    ["an alias of a list in a promise", "p: Many<A>", "b << p"],
    [
      "a variable that is assigned again",
      "p: Promise<A>, x: any",
      "b << p",
      "let v = b; v = x;",
      "v",
    ],
  ])("a binding from %s isn't taken for A or E", (_what, params, bind, first = "", value = "b") => {
    const { code } = transformShared(`${HEAD}
import type { FlatMap } from "@typesugar/std";
type Many<A> = Promise<A[]>;
interface Mapped<A> { map<B>(f: (a: A) => B): any }
interface Two<A, E> { ok: A; error: E }
/** @impl FlatMap<Two> */
const flatMapTwo = { map: (fa: any, f: any) => fa.map(f), flatMap: (fa: any, f: any) => fa.flatMap(f) };
function outer<A, E>(${params}, S: Show<A> = implicit(), T: Show<E> = implicit()) {
  return seq: { ${bind}; } yield: { (() => { ${first} return one(${value}); })() }
}
`);
    expect(code).toContain(`_any_0__(${value})`);
  });

  it("a binding from one of two type arguments is what the value's `map` passes", () => {
    const { code } = transformShared(`${HEAD}
declare class Two<A, E> { ok: A; error: E; map<B>(f: (a: A) => B): Two<B, E> }
/** @impl import("@typesugar/std").FlatMap<Two> */
const flatMapTwo: any = {};
function outer<A, E>(r: Two<A, E>, S: Show<A> = implicit(), T: Show<E> = implicit()) {
  return seq: { b << r; } yield: { one(b) };
}
`);
    expect(code).toContain("one(b, S)");
  });

  it("a call whose type isn't known, with a binding that hides an outer variable", () => {
    const { code } = transformShared(`${NO_ANY}
declare function same<X>(x: X): X;
function outer<A, B>(a: A, b: B, SA: Show<A> = implicit(), SB: Show<B> = implicit()) {
  const t = b;
  return seq: { t << [b]; } yield: { one(same(t)) };
}
`);
    expect(code).toContain("one(same(t), SB)");
  });

  it("a binding beside a call whose type isn't known, where an outer variable says otherwise", () => {
    const { code, diagnostics } = transformShared(`${NO_ANY}
declare function same<X>(x: X): X;
function outer<A, B>(a: A, b: B, SA: Show<A> = implicit(), SB: Show<B> = implicit()) {
  const t = a;
  return seq: { q << [b]; t << [b]; } yield: { first([q, same(t)]) };
}
`);
    expect(diagnostics.map((d) => d.message)).toEqual([expect.stringContaining("without knowing")]);
    expect(code).toContain("first([q, same(t)], SB)");
  });

  it("a call whose type isn't known, beside a value whose type isn't known either", () => {
    const { code, diagnostics } = transformShared(`${NO_ANY}
declare function same<X>(x: X): X;
function outer<A, B>(a: A, b: B, SA: Show<A> = implicit(), SB: Show<B> = implicit()) {
  const t = b;
  return seq: { s << [b]; q << same([s]); t << [b]; } yield: { first([q, same(t)]) };
}
`);
    expect(diagnostics.map((d) => d.message)).toEqual([expect.stringContaining("without knowing")]);
    expect(code).toContain("first([q, same(t)], SB)");
  });

  // Both have a `name`, so TypeScript takes a `Show<Named>` for a `User`.
  const NAMED = `${NO_ANY}
declare class Named { readonly name: string; }
declare class User extends Named { readonly age: number; }
/** @impl Show<Named> */
declare const showNamed: Show<Named>;
/** @impl Show<User> */
declare const showUser: Show<User>;
/** @impl Show<Named[]> */
declare const showNames: Show<Named[]>;
declare const users: User[];
declare function same<X>(x: X): X;
`;
  const HIDDEN = expect.stringMatching(/the type here with the outer 't'/);

  it.each([
    ["the binding", "one(t)", "one(t, showUser)", []],
    ["the binding in an object", "item({ v: t })", "item({ v: t }, showUser)", []],
    ["the binding beside another value", "two(t, named)", "two(t, named, showNamed)", []],
    ["an outer variable", "one(named)", "one(named, showNamed)", []],
    ["a call whose type isn't known", "one(same(t))", "one(same(t), showNamed)", [HIDDEN]],
    ["a list, for a list", "list([t])", "list([t], showNames)", [HIDDEN]],
    ["a value given through call", "one.call(0, t)", "one.call(0, t, showUser)", []],
    [
      "a call whose type isn't known, through call",
      "one.call(0, same(t))",
      "one.call(0, same(t), showNamed)",
      [HIDDEN],
    ],
  ])("%s, where the binding hides a variable of another type", (_what, call, expected, said) => {
    const { code, diagnostics } = transformShared(`${NAMED}
declare const t: Named;
declare const named: Named;
const r = seq: { t << users; } yield: { ${call} };
`);
    expect(diagnostics.map((d) => d.message)).toEqual(said);
    expect(code).toContain(expected);
  });

  it.each([
    ["Named", "Named", "t instanceof User ? one(t) : 0", "one(t, showUser)", []],
    ["object", "Named", "t instanceof User ? one(t) : 0", "one(t, showUser)", [HIDDEN]],
    [
      "{ v: Named }",
      "{ v: Named }",
      "t.v instanceof User ? one(t.v) : 0",
      "one(t.v, showUser)",
      [HIDDEN],
    ],
  ])("a test narrows: %s hidden by %s, %s", (outer, inner, call, expected, said) => {
    const { code, diagnostics } = transformShared(`${NAMED}
declare const xs: (${inner})[];
const f = (t: ${outer}) => { return seq: { t << xs; } yield: { ${call} }; };
`);
    expect(diagnostics.map((d) => d.message)).toEqual(said);
    expect(code).toContain(expected);
  });

  it("the error for a type without an instance names the type of the bound value", () => {
    const { diagnostics } = transformShared(`${NAMED}
declare class Admin extends User { readonly level: number; }
declare const t: User;
declare const admins: Admin[];
const r = seq: { t << admins; } yield: { one(t) };
`);
    expect(diagnostics.map((d) => d.message)).toEqual([
      expect.stringContaining("No instance found for `Show<Admin>`"),
    ]);
  });

  it("only a copy that would have the hidden variable's type isn't made", () => {
    const { code } = transformShared(`${NO_ANY}
/** @impl Show<string> */
const showString: Show<string> = { show: (a) => "str:" + a };
function label(n: number, s: string, S: Show<string> = implicit()): string { return S.show(s) + n; }
declare const t: object;
declare const xs: string[];
const r = seq: { t << xs; } yield: { label(1, t) + one(t) };
`);
    expect(code).toMatch(/__typesugar___label\w*\(1, t\) \+ one\(t, showString\)/);
  });

  it("a property whose type is literals, where the binding hides a variable of another type", () => {
    const { code, diagnostics } = transformShared(`${NO_ANY}
type Role = "admin" | "guest";
/** @impl Show<Role> */
declare const showRole: Show<Role>;
/** @impl Show<string> */
declare const showString: Show<string>;
declare const t: { role: Role };
declare const xs: { role: Role; id: 1 }[];
const r = seq: { t << xs; } yield: { one(t.role) };
`);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("one(t.role, showRole)");
  });

  it("a call whose type isn't known, where the hidden variable has the binding's type", () => {
    const { code, diagnostics } = transformShared(`${NAMED}
declare const t: User;
const r = seq: { t << users; } yield: { one(same(t)) };
`);
    expect(diagnostics).toEqual([]);
    expect(code).toContain("one(same(t), showUser)");
  });

  it("a variable of type any beside a binding, inside an object", () => {
    const outer = outerOf("A[]", "item({ v: other, w: b })");
    expect(errorsOf(HEAD + outer)).toEqual([
      expect.stringContaining("'S' and 'showAny' could both be the Show"),
    ]);
    const { diagnostics } = transformShared(NO_ANY + outer);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(JSON.stringify(diagnostics)).toContain("without knowing");
  });

  it("a binding of another type isn't taken for the type parameter", () => {
    const outer = `
function outer<A extends string>(xs: string[], a: A, S: Show<A> = implicit()) {
  return seq: { b << xs; } yield: { item({ v: b }) }
}
`;
    expect(transformShared(HEAD + outer).code).not.toContain("item({ v: b }, S)");
    expect(errorsOf(NO_ANY + outer)).toHaveLength(1);
  });

  it("a binding of a type that extends another gets the instance for its own", () => {
    const { code, diagnostics } = transformShared(`${NO_ANY}
function outer<A, B extends A>(bs: B[], S: Show<A> = implicit(), T: Show<B> = implicit()) {
  return seq: { b << bs; } yield: { item({ v: b }) }
}
`);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(code).toContain("item({ v: b }, T)");
  });

  it("a copy for a call in the block has the type of the binding", () => {
    const { code, diagnostics } = transformShared(`${NO_ANY}
/** @impl Show<string> */
const showString: Show<string> = { show: (a) => "str:" + a };
function outer(xs: string[]) {
  return seq: { b << xs; } yield: { item({ v: b + "!" }) }
}
`);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(code).toMatch(/__typesugar___item\w*\(\{ v: b \+ "!" \}\)/);
    expect(code).toMatch(/function __typesugar___item\w*\(\w+: \{\s*v: string;?\s*\}/);
  });

  it.each([
    [
      "a parameter with a default",
      `function fn<A>(o: { v?: A } = {}, S: Show<A> = implicit()): string {
  return o.v === undefined ? "none" : S.show(o.v);
}`,
    ],
    [
      "a parameter typed by its variable",
      "const fn: <A>(o: { v: A }, S: Show<A>) => string = (o, S) => S.show(o.v);",
    ],
  ])("a copy for a call in the block keeps the type of %s", (_what, fn) => {
    const { code, diagnostics } = transformShared(`${NO_ANY}
/** @impl Show<string> */
const showString: Show<string> = { show: (a) => "str:" + a };
${fn}
function outer(xs: string[]) {
  return seq: { b << xs; } yield: { fn({ v: b + "!" }, showString) }
}
`);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(code).toMatch(/__typesugar___fn\w*\(\{ v: b \+ "!" \}\)/);
    expect(code).toMatch(/function __typesugar___fn\w*\(o: \{\s*v\??: string;?\s*\}/);
  });

  it("bindings of two type parameters each get their own instance", () => {
    const { code, diagnostics } = transformShared(`${HEAD}
function outer<A, B>(xs: A[], ys: B[], S: Show<A> = implicit(), T: Show<B> = implicit()) {
  return seq: { a << xs; b << ys; } yield: { one(a) + item({ v: b }) }
}
`);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(JSON.stringify(diagnostics)).not.toContain("without knowing");
    expect(code).toContain("one(a, S)");
    expect(code).toContain("item({ v: b }, T)");
  });

  it("a binding of a binding, and a = binding", () => {
    const { code, diagnostics } = transformShared(`${HEAD}
function outer<A>(xs: A[][], S: Show<A> = implicit()) {
  return seq: { row << xs; b << row; c = b; } yield: { one(c) }
}
`);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(JSON.stringify(diagnostics)).not.toContain("without knowing");
    expect(code).toContain("one(c, S)");
  });
});
