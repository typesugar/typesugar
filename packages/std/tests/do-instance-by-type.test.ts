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

/** Expand `source` beside `files`, by the path they are imported from. */
function expandSource(source: string, files: Record<string, string> = {}) {
  const result = transformShared(source, {
    files: Object.fromEntries(
      Object.entries(files).map(([name, text]) => [path.resolve(`${name}.ts`), text])
    ),
  });
  return {
    errors: result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
    code: result.code,
  };
}

const expandWith = (files: Record<string, string>, body: string) =>
  expandSource(`import "@typesugar/std/syntax/do";\n${body}`, files);

const expand = (body: string) => expandSource(RESULT + body);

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

const expandWithLibraries = (body: string) =>
  expandWith({ __lib_a: library("A"), __lib_b: library("B") }, body);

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

describe("an instance of the brand's name", () => {
  const instance = (name: string, forType: string, tc = "FlatMap") => `
/**
 * @impl import("@typesugar/std").${tc}<${forType}>
 * @do-methods ${tc === "FlatMap" ? "bind=flatMap map=map" : "all=all map=map"} style=static receiver=${name}
 */
export const ${name}: any = {};
`;
  /** A library with a class `Task`, or another name, and its instances for a type function. */
  const lib = (type: string, own: string) => `
export class ${type}<A> { constructor(readonly ${own}: A) {} }
export interface ${type}F { readonly __kind__: unknown; readonly _: ${type}<this["__kind__"]> }
${instance(`flatMap${own}`, `${type}F`)}
${instance(`par${own}`, `${type}F`, "ParCombine")}`;

  it("for a tag of any spelling is chosen by the name, before an imported instance", () => {
    const { errors, code } = expandWith(
      { __task: lib("Task", "libTask") },
      `import { Task } from "./__task";
interface TaskF { readonly _tag: "Task" }
${instance("traced", "TaskF")}
const a = seq: { x << new Task(1); } yield: x;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("traced.map(new Task(1)");
  });

  it("goes before one for a wider union", () => {
    const { errors, code } = expandWith(
      {
        __result: `
export interface Ok<A> { readonly ok: A }
export interface Err<A> { readonly err: string; readonly of?: A }
export type Result<A> = Ok<A> | Err<A>;
${instance("flatMapResult", "Result")}`,
      },
      `import type { Ok, Err, Result } from "./__result";
interface Pending<A> { readonly pending: true; readonly of?: A }
type Remote<A> = Ok<A> | Err<A> | Pending<A>;
${instance("flatMapRemote", "Remote")}
declare const r: Result<number>;
declare const p: Remote<number>;
const a = seq: { x << r; } yield: x;
const b = seq: { x << p; } yield: x;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("flatMapResult.map(r");
    expect(code).toContain("flatMapRemote.map(p");
  });

  it("isn't used for this file's own type of that name", () => {
    const { errors } = expandWith(
      { __stream: lib("Stream", "libStream") },
      `import "./__stream";
class Stream<A> { constructor(readonly mine: A) {} }
const a = seq: { x << new Stream(1); } yield: x;`
    );
    expect(errors.join("\n")).toContain("No FlatMap instance for 'Stream'");
  });

  it("tells a type made of object types from another library's", () => {
    const { errors, code } = expandWith(
      {
        __stream: lib("Stream", "libStream"),
        __list: `
export type Stream<A> = { tag: "cons"; head: A } | { tag: "nil" };
export declare function one<A>(a: A): Stream<A>;
export interface StreamF { readonly __kind__: unknown; readonly _: Stream<this["__kind__"]> }
${instance("flatMapList", "StreamF")}`,
      },
      `import { Stream as Other } from "./__stream";
import { one } from "./__list";
const a = seq: { x << one(1); } yield: x;
const b = seq: { x << new Other(1); } yield: x;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("flatMapList.map(one(1)");
    expect(code).toContain("flatMaplibStream.map(new Other(1)");
  });

  it("serves a union that is printed with the brand first, and has a member it isn't for", () => {
    const { errors, code } = expandWith(
      { __task: lib("Task", "libTask") },
      `import { Task } from "./__task";
class Retried<A> extends Task<A> { readonly times = 1; }
declare const t: Task<number> | Retried<number>;
const a = seq: { x << t; } yield: x;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("flatMaplibTask.map(t");
  });

  it("is chosen by the type in a parallel group of seq: too", () => {
    const { errors, code } = expandWith(
      { __task_a: lib("Task", "A"), __task_b: lib("Task", "B") },
      `import * as a from "./__task_a";
import * as b from "./__task_b";
const r = seq: { x << new a.Task(1); all: { y << new a.Task(2); z << new a.Task(3); } } yield: x;
const s = seq: { x << new b.Task(1); all: { y << new b.Task(2); z << new b.Task(3); } } yield: x;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("parA.all(");
    expect(code).toContain("parB.all(");
  });
});
