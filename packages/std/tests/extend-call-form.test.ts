/**
 * `extend(value).method(args)` through the REAL pipeline, executed (round-2
 * docs findings):
 *
 * - When no typeclass instance and no registered standalone extension
 *   matched, extend() emitted `value.method(args)` as a SYNTHETIC node, which
 *   the visitor never rewrites: `extend(150).clamp(0, 100)` with std's
 *   import-scoped `clamp` became `150..clamp(0, 100)` and threw "is not a
 *   function" at run time, with no diagnostic.
 * - On a type parameter (`function f<T>(x: T) { extend(x).show() }`) it also
 *   emitted a bare `x.show()` silently.
 *
 * And what follows the method: `extend(p).next().text()` became `text(p)`,
 * without the call of `next`, as `extend` took the whole chain.
 */
import { describe, it, expect } from "vitest";
import { transformAndRun } from "./match-exec-helpers.js";

describe("extend(value).method() falls back to the method-call rewrite", () => {
  it("extend(150).clamp(0, 100) uses std's import-scoped clamp and runs", () => {
    const r = transformAndRun(`import { extend } from "typesugar";
import { clamp, capitalize } from "@typesugar/std";
export const a = extend(150).clamp(0, 100);
const n: number = -5;
export const b = extend(n).clamp(0, 100);
export const c = extend("hello").capitalize();`);
    if (r.runError) throw new Error(`${String(r.runError)}\n--- emitted ---\n${r.code}`);
    expect(r.errors).toEqual([]);
    expect(r.code).not.toMatch(/\.clamp\(|\.capitalize\(/);
    expect(r.exports).toMatchObject({ a: 100, b: 0, c: "Hello" });
  });

  it("what follows the method is called on, or read from, what the method returns", () => {
    const r = transformAndRun(`import { extend } from "typesugar";
import { clamp, capitalize } from "@typesugar/std";
/** @typeclass */
interface Label<A> { label(a: A): string }
/** @impl Label<number> */
const labelNumber: Label<number> = { label: (n) => "n" + n };
export const a = extend(150).clamp(0, 100).toFixed(1);
export const b = extend(7).label().toUpperCase().length;
export const c = extend("hello").capitalize().length;
export const d = extend("hello").capitalize().split("l").map((s: string) => s.length);`);
    if (r.runError) throw new Error(`${String(r.runError)}\n--- emitted ---\n${r.code}`);
    expect(r.errors).toEqual([]);
    expect(r.exports).toMatchObject({ a: "100.0", b: 2, c: 5, d: [2, 0, 1] });
  });

  describe("an extension after it is taken as after `value.method()`", () => {
    const run = (last: string) =>
      transformAndRun(`import { extend } from "typesugar";
import { clamp, capitalize } from "@typesugar/std";
/** @typeclass */
interface Label<A> { label(a: A): string; next(a: A): A }
/** @impl Label<number> */
const labelNumber: Label<number> = { label: (n) => "n" + n, next: (n) => n + 1 };
/** @extension */
function text(self: number): string { return "x" + self; }
/** @extension */
function shout(self: string): string { return self + "!"; }
const n: number = 1;
export const result = ${last};`);
    const both = (last: string) =>
      ["n", "extend(n)"].map((value) => run(last.replace("$", value)).exports?.result);

    it.each<[string, unknown]>([
      ["$.text().shout()", "x1!"],
      ["$.next().label()", "n2"],
      ["$.next().text().shout().length", 3],
      ["$.text().capitalize()", "X1"],
      ["$.text().length.clamp(0, 1)", 1],
      ["shout($.label())", "n1!"],
    ])("%s", (last, result) => expect(both(last)).toEqual([result, result]));

    it.each([
      // Only typesugar knows what a typeclass's method returns.
      ["$.label().shout()", "so it left '.shout()' as it is instead of calling"],
      ["$.label().trim().capitalize()", "so it left '.capitalize()' as it is instead of calling"],
    ])("%s is an error", (last, message) => {
      for (const value of ["n", "extend(n)"]) {
        expect(run(last.replace("$", value)).errors.join()).toContain(message);
      }
    });

    it("a method that nothing has is an error", () => {
      expect(run("extend(n).text().nosuch()").errors.join()).toContain("'nosuch' is not a method");
    });
  });

  it("extend(x).show() on a type parameter is an error that says to take the instance as a parameter", () => {
    const r = transformAndRun(`import { extend } from "typesugar";
/** @typeclass */
interface Show<A> { show(a: A): string }
export function f<T>(x: T): string { return extend(x).show(); }`);
    const msg = r.errors.join("\n");
    expect(msg).toContain("extend(x).show()");
    expect(msg).toContain("type parameter");
    expect(msg).toContain("implicit()");
  });

  describe("where there is nothing to call", () => {
    const run = (call: string) =>
      transformAndRun(`import { extend } from "typesugar";
import { clamp } from "@typesugar/std";
/** @typeclass */
interface Label<A> { label(a: A): string }
/** @impl */
const labelNumber: Label<number> = { label: (n) => "n" + n };
/** @extension */
function shout(self: string): string { return self + "!"; }
interface Note { text: string; own(): string; maybe?: () => string }
const note: Note = { text: "note", own: () => "own" };
const untyped: any = "untyped";
const missing = undefined as string | undefined;
const named = undefined as { name: string } | undefined;
const noNumber = undefined as number | undefined;
const byName: Record<string, () => string> = { first: () => "first" };
const noNames = undefined as Record<string, () => string> | undefined;
const counts: Record<string, number> = { first: 1 };
const dashed: { [key: \`data-\${string}\`]: any } = {};
const nothing = undefined as Record<string, any> | undefined;
declare global { interface Date { stub(): string } }
const part: string | number = Math.random() > 2 ? "part" : 1;
export const call = () => ${call};`);

    it.each([
      ["extend(note).label()", "'Note' has no method 'label', and there is no Label instance"],
      ["extend([note]).label()", "'Note[]' has no method 'label'"],
      ["extend(note).nosuch()", "there is no extension 'nosuch' in scope that takes it"],
      ["extend(note).shout()", "there is no extension 'shout' in scope that takes it"],
      ["extend(counts).first()", "'Record<string, number>' has no method 'first'"],
      ["extend(dashed).first()", "has no method 'first'"],
      ["extend(part).toUpperCase()", "'string | number' has no method 'toUpperCase'"],
      ["extend(noNumber).label()", "check the value first"],
      ["extend(missing).trim()", "write `missing?.trim()` for the value's own"],
      ["extend(noNames).first()", "write `noNames?.first()` for the value's own"],
      ['extend(missing ?? undefined).padStart(3, " ")', "`(missing ?? undefined)?.padStart(…)`"],
      ["extend(missing as string | null).trim()", "`(missing as string | null)?.trim()`"],
      // A property that can't be called is no method.
      ["extend(named).name()", "has no method 'name'"],
      ['extend(missing).padStart(3, " ")', "or `padStart(missing, …)` for a function"],
      // An entry of the type may be a method, and `undefined` has none.
      ["extend(nothing).first()", "or `first(nothing)` for a function 'first'"],
      [
        "extend(new Date()).stub()",
        "'stub' is declared only in a `declare global`. If it exists when the program runs, " +
          "write new Date().stub().",
      ],
      [
        "extend(note ? new Date() : new Date(0)).stub()",
        "write (note ? new Date() : new Date(0)).stub().",
      ],
      ["extend(new Date() as Date | null).stub()", "write (new Date() as Date | null)?.stub()."],
      ["extend(untyped).label()", "typesugar can't tell the type of the value"],
      ["extend(untyped).shout()", "typesugar can't tell the type of the value"],
      ["extend(note as any).nosuch()", "typesugar can't tell the type of the value"],
      [
        "(<T extends { own(): string }>(value: T) => extend(value).label())(note)",
        "'T' has no method 'label'",
      ],
    ])("%s is one error", (call, message) => {
      const { errors, warnings, exports } = run(call);
      expect(errors).toEqual([expect.stringContaining(message)]);
      expect(warnings).toEqual([]);
      // What the error is for.
      expect(() => (exports as { call(): unknown }).call()).toThrow();
    });
  });

  it("a method of the value's own is called", () => {
    const { errors, exports } = transformAndRun(`import { extend } from "typesugar";
/** @typeclass */
interface Label<A> { label(a: A): string }
const byName: Record<string, () => string> = { first: () => "first" };
const row: Record<string, any> = { first: () => "any" };
const tagged = Object.assign(() => 1, { tag: () => "tag" });
const half: string | number = Math.random() > 2 ? "part" : 0.5;
const maybe = undefined as number | undefined;
const generic = <T extends { own(): string }>(value: T) => extend(value).own();
class Note { own() { return "own"; } label() { return extend(this).own(); } }
export const all = [
  extend(new Note()).own(), extend(new Note()).label(), extend(byName).first(), extend(row).first(),
  extend(tagged).tag(),
  extend(half).toString(), extend(maybe ?? 2).toFixed(1), extend("a" as string).toUpperCase(),
  extend([1, 2]).map((n: number) => n + 1), generic(new Note()),
];`);
    expect(errors).toEqual([]);
    expect(exports?.all).toEqual([
      "own",
      "own",
      "first",
      "any",
      "tag",
      "0.5",
      "2.0",
      "A",
      [2, 3],
      "own",
    ]);
  });
});
