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
    ["a callback's parameter", "A[][]", "Show<A>", "b.map((x) => one(x))", "one(x, S)"],
  ])("%s", (_what, xs, show, call, expected) => {
    const { code, diagnostics } = transformShared(`${HEAD}
function outer<A>(xs: ${xs}, S: ${show} = implicit()) {
  return let: { b << xs; } yield: { ${call} }
}
`);
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(JSON.stringify(diagnostics)).not.toContain("without knowing");
    expect(code).toContain(expected);
  });
});
