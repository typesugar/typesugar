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

describe("= implicit() in a let: block", () => {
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
  return let: { b << xs; } yield: { ${call} }
}
`);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(JSON.stringify(diagnostics)).not.toContain("without knowing");
    expect(code).toContain(expected);
  });

  const outerOf = (xs: string, call: string) => `
function outer<A>(xs: ${xs}, a: A, other: any, S: Show<A> = implicit()) {
  return let: { b << xs; } yield: { ${call} }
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
  return let: { b << xs; v = b.json(); } yield: { one(v) }
}
`;
    expect(errorsOf(code)).toEqual([expect.stringContaining("No instance found for `Show<any>`")]);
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
  return let: { b << xs; } yield: { item({ v: b }) }
}
`;
    expect(transformShared(HEAD + outer).code).not.toContain("item({ v: b }, S)");
    expect(errorsOf(NO_ANY + outer)).toHaveLength(1);
  });

  it("bindings of two type parameters each get their own instance", () => {
    const { code, diagnostics } = transformShared(`${HEAD}
function outer<A, B>(xs: A[], ys: B[], S: Show<A> = implicit(), T: Show<B> = implicit()) {
  return let: { a << xs; b << ys; } yield: { one(a) + item({ v: b }) }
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
  return let: { row << xs; b << row; c = b; } yield: { one(c) }
}
`);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(JSON.stringify(diagnostics)).not.toContain("without knowing");
    expect(code).toContain("one(c, S)");
  });
});
