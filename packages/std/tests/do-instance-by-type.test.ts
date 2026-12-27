/**
 * Do-notation finds a FlatMap instance by the bind's TYPE, not its printed
 * name (PEP-062 "match by type, not by name"; neverthrow case study F7).
 *
 * neverthrow's `Result<T, E>` is a union of two classes, `Ok<T, E> | Err<T, E>`,
 * and `ok(1)` is typed `Ok<number, never>`, not `Result`. With the instance
 * declared `@impl FlatMap<Result>`, a first bind typed `Ok<…>`, `Err<…>` or an
 * alias of `Result` printed as `Ok`, `Err` or the alias's name, and the
 * comprehension failed with TS9225 "No FlatMap instance for 'Ok'".
 */
import * as path from "node:path";
import { describe, it, expect } from "vitest";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { transformShared } from "./shared-pipeline.js";

const RESULT = `
import "@typesugar/std/syntax/do";
import type { FlatMap } from "@typesugar/std";

declare class Ok<T, E> {
  readonly value: T;
  andThen<U, F>(f: (t: T) => Result<U, F>): Result<U, E | F>;
  map<U>(f: (t: T) => U): Result<U, E>;
}
declare class Err<T, E> {
  readonly error: E;
  andThen<U, F>(f: (t: T) => Result<U, F>): Result<U, E | F>;
  map<U>(f: (t: T) => U): Result<U, E>;
}
type Result<T, E> = Ok<T, E> | Err<T, E>;
declare function ok<T>(t: T): Ok<T, never>;
declare function err<E>(e: E): Err<never, E>;

/**
 * @impl FlatMap<Result>
 * @do-methods bind=andThen map=map
 */
declare const flatMapResult: unknown;
`;

function expand(body: string) {
  const result = transformShared(RESULT + body);
  return {
    errors: result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    code: result.code,
  };
}

describe("do-notation resolves a FlatMap instance by the bind's type", () => {
  it("a bind typed as the instance's own type (control)", () => {
    const { errors, code } = expand(
      `declare const r: Result<number, string>;
const a = seq: { x << r; } yield: x + 1;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("r.map(");
  });

  it("a bind typed as one member of the union (Ok<…>)", () => {
    const { errors, code } = expand(`const a = seq: { x << ok(1); y << ok(x + 1); } yield: x + y;`);
    expect(errors).toEqual([]);
    expect(code).toContain("ok(1).andThen(");
  });

  it("a bind typed as the other member (Err<…>)", () => {
    const { errors, code } = expand(`const b = seq: { x << err("no"); } yield: x;`);
    expect(errors).toEqual([]);
    expect(code).toContain('err("no").map(');
  });

  it("a bind typed through an alias of the instance's type", () => {
    const { errors, code } = expand(
      `type R<T> = Result<T, string>;
declare const r: R<number>;
const d = seq: { x << r; } yield: x * 2;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("r.map(");
  });

  it("a same-named type that is NOT the instance's type still has no instance", () => {
    const { errors } = expand(
      `declare class Other<T> { andThen(f: (t: T) => Other<T>): Other<T>; map<U>(f: (t: T) => U): Other<U>; }
declare const o: Other<number>;
const e = seq: { x << o; } yield: x;`
    );
    expect(errors.join("\n")).toContain("No FlatMap instance for 'Other'");
  });
});

/** A library whose `Option` is a union of two interfaces, with an instance for its type function. */
const library = (name: string): string => `
import type { FlatMap } from "@typesugar/std";
export interface Some${name}<A> { readonly value: A }
export interface None${name}<A> { readonly none: "${name}"; readonly of?: A }
export type Option<A> = Some${name}<A> | None${name}<A>;
export declare function some<A>(a: A): Option<A>;
export declare function none(): None${name}<never>;

export interface ${name}LookupF { readonly __kind__: unknown; readonly _: Option<this["__kind__"]> }
/**
 * @impl FlatMap<${name}LookupF>
 * @do-methods bind=flatMap map=map style=static receiver=flatMap${name}
 */
export declare const flatMap${name}: { flatMap: Function; map: Function };
`;

function expandWithLibraries(body: string) {
  const result = transformShared(`import "@typesugar/std/syntax/do";\n${body}`, {
    files: {
      [path.resolve("__lib_a.ts")]: library("A"),
      [path.resolve("__lib_b.ts")]: library("B"),
    },
  });
  return {
    errors: result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    code: result.code,
  };
}

describe("an instance for a type function", () => {
  it("serves the type it makes, and each member of it, whatever the function is called", () => {
    const { errors, code } = expandWithLibraries(
      `import { some, none } from "./__lib_a";
const a = seq: { x << some(1); y << some(x + 1); } yield: x + y;
const b = seq: { x << none(); } yield: x;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("flatMapA.flatMap(some(1)");
    expect(code).toContain("flatMapA.map(none()");
  });

  it("tells two libraries' types of one name apart", () => {
    const { errors, code } = expandWithLibraries(
      `import * as a from "./__lib_a";
import * as b from "./__lib_b";
const x = seq: { v << a.some(1); } yield: v;
const y = seq: { v << b.some(1); } yield: v;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("flatMapA.map(a.some(1)");
    expect(code).toContain("flatMapB.map(b.some(1)");
  });

  it("goes after this file's own instance", () => {
    const { errors, code } = expandWithLibraries(
      `import type { FlatMap } from "@typesugar/std";
import { some } from "./__lib_a";
/**
 * @impl FlatMap<Option>
 * @do-methods bind=flatMap map=map style=static receiver=mine
 */
const mine = { flatMap: (fa: any, f: any) => f(fa), map: (fa: any, f: any) => f(fa) };
const a = seq: { x << some(1); } yield: x;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("mine.map(some(1)");
  });
});
