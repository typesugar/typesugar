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
import * as ts from "typescript";
import { describe, it, expect } from "vitest";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { transformShared } from "./shared-pipeline.js";

const RESULT = `
import "@typesugar/std/syntax/do";
import type { FlatMap } from "@typesugar/std";

declare class Ok<T, E> {
  constructor(value: unknown);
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
      Object.entries(files).map(([name, text]) => [
        path.resolve(path.extname(name) ? name : `${name}.ts`),
        text,
      ])
    ),
  });
  const messages = (severity: string) =>
    result.diagnostics.filter((d) => d.severity === severity).map((d) => d.message);
  return {
    errors: messages("error"),
    warnings: messages("warning"),
    help: result.diagnostics.flatMap((d) => d.data?.help ?? []),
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

  it("comes before an imported one for a type function with another name", () => {
    const { errors, code } = expandWith(
      {
        __task: `export class Task<A> { constructor(readonly a: A) {} }
export interface LookupF { readonly __kind__: unknown; readonly _: Task<this["__kind__"]> }
${instance("lookup", "LookupF")}`,
      },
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

describe("two copies of one type", () => {
  /** `lib` as installed in `folder`. */
  const copy = (folder: string) => ({
    [`${folder}/node_modules/lib/package.json`]: `{ "name": "lib", "version": "1.0.0" }`,
    [`${folder}/node_modules/lib/index.d.ts`]: `
export interface Task<A> { readonly run: A }
export declare function task<A>(a: A): Task<A>;`,
  });
  const files = {
    ...copy("__app"),
    ...copy("__dep"),
    "__dep/instances.ts": `
import type { Task } from "./node_modules/lib/index";
/**
 * @impl import("@typesugar/std").FlatMap<Task>
 * @do-methods bind=flatMap map=map style=static receiver=flatMapTask
 */
export const flatMapTask = {
  flatMap: <A, B>(fa: Task<A>, f: (a: A) => Task<B>): Task<B> => f(fa.run),
  map: <A, B>(fa: Task<A>, f: (a: A) => B): Task<B> => ({ run: f(fa.run) }),
};`,
  };

  it("have one instance, when they are two installed versions of a package", () => {
    const { errors, code } = expandWith(
      files,
      `import { task } from "./__app/node_modules/lib/index";
import "./__dep/instances";
const a = seq: { x << task(1); y << task(x); } yield: x + y;
const b = par: { x << task(1); y << task(2); } yield: x + y;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("flatMapTask.flatMap(task(1)");
    expect(code).not.toContain(".ap(");
  });
});

describe("an instance for a union of types without parameters", () => {
  it("serves each of them", () => {
    const { errors, code } = expandWith(
      {
        __res: `
export interface OkRes { readonly v: number }
export interface ErrRes { readonly err: string }
export type Res = OkRes | ErrRes;
export declare function ok(v: number): OkRes;
/**
 * @impl import("@typesugar/std").FlatMap<Res>
 * @do-methods bind=flatMap map=map style=static receiver=flatMapRes
 */
export declare const flatMapRes: { flatMap: Function; map: Function };`,
      },
      `import { ok } from "./__res";
const a = seq: { x << ok(1); y << ok(2); } yield: x;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("flatMapRes.flatMap(ok(1)");
  });
});

describe("a bind that nothing in scope can combine", () => {
  it("is an error in par:, when its type has no map method", () => {
    const { errors, code } = expandWith(
      {},
      `class Box<A> { constructor(readonly v: A) {} }
const a = par: { x << new Box(1); y << new Box(2); } yield: x + y;`
    );
    expect(errors.join("\n")).toContain("No ParCombine instance for 'Box'");
    expect(code).not.toContain(".ap(");
  });

  it("isn't an error when what map returns has the ap method", () => {
    const { errors, code } = expandWith(
      {},
      `class Applied<A> {
  constructor(readonly v: A) {}
  ap(x: Field<any>): Applied<any> { return new Applied((this.v as any)(x.v)); }
}
class Field<A> {
  constructor(readonly v: A) {}
  map<B>(f: (a: A) => B): Applied<B> { return new Applied(f(this.v)); }
}
const a = par: { x << new Field(1); y << new Field(2); } yield: x + y;`
    );
    expect(errors).toEqual([]);
    expect(code).toContain(".ap(new Field(2))");
  });

  it("is told of a module only when that has an instance for its type", () => {
    const provider = `
export interface Task<A> { readonly run: A }
export declare function task<A>(a: A): Task<A>;
export interface Done<A> { readonly done: A }
export interface Later<A> { readonly later: () => A }
export type Job<A> = Done<A> | Later<A>;
export declare function done<A>(a: A): Done<A>;`;
    const instances = `
import type { Job, Task } from "./__task";
/**
 * @impl import("@typesugar/std").FlatMap<Task>
 * @do-instance-module @my/lib
 */
export declare const flatMapTask: { flatMap: Function; map: Function };
/**
 * @impl import("@typesugar/std").FlatMap<Job>
 * @do-instance-module @my/lib/jobs
 */
export declare const flatMapJob: { flatMap: Function; map: Function };`;
    const errorFor = (body: string) =>
      expandWith(
        { __task: provider, __instances: instances, __other: `import "./__instances";` },
        `import { done, task } from "./__task";
import "./__other";
${body}`
      ).errors.join("\n");
    expect(errorFor(`const a = seq: { x << task(1); } yield: x;`)).toContain(`import "@my/lib";`);
    expect(errorFor(`const a = seq: { x << done(1); } yield: x;`)).toContain(
      `import "@my/lib/jobs";`
    );
    expect(
      errorFor(`namespace own { export class Task<A> { constructor(readonly own: A) {} } }
const a = seq: { x << new own.Task(1); } yield: x;`)
    ).not.toContain("@my/lib");
  });
});

// Neither can be compared with the type of a bind, and the namespace says that it is another `Array`.
it.each([
  ["an object type", "type Array<A> = { run(): A }", "M.Array"],
  ["a tag", `interface ArrayF { readonly _tag: "Array" }`, "M.ArrayF"],
  [
    "a tag in a namespace",
    "namespace Array { interface F { readonly type: unknown } }",
    "M.Array.F",
  ],
])("%s in a namespace isn't for the built-in Array", (_, declared, type) => {
  const { errors, code } = expandWith(
    {},
    `declare namespace M { ${declared} }${staticInstance(`FlatMap<${type}>`, "own")}
const s = seq: { a << [1]; b << [2]; } yield: { a + b };`
  );
  expect(errors).toEqual([]);
  expect(code).toContain("[1].flatMap(");
});

describe("an instance for the bind's own type, whatever its tag calls that", () => {
  const LIB = { lib: `export declare class Task<A> { a: A }` };
  const IMPORTS = `import * as N from "./lib.js";\nimport { Task as T } from "./lib.js";\n`;
  const BLOCK = `
declare const t: T<number>;
const s = seq: { a << t; b << t; } yield: { a + b };`;

  it.each(["N.Task", "T"])("the nearest one is used: FlatMap<%s>", (type) => {
    const { errors, code } = expandWith(
      {
        ...LIB,
        far: `import { Task } from "./lib.js";${staticInstance("FlatMap<Task>", "far").replace("declare", "export declare")}`,
      },
      `${IMPORTS}import "./far.js";${staticInstance(`FlatMap<${type}>`, "near")}${BLOCK}`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("near.flatMap(t");
  });

  it.each(["N.Task", "T"])("two as near are ambiguous: FlatMap<%s>", (type) => {
    const { errors } = expandWith(
      LIB,
      `${IMPORTS}import { Task } from "./lib.js";${staticInstance("FlatMap<Task>", "one")}${staticInstance(`FlatMap<${type}>`, "two")}${BLOCK}`
    );
    expect(errors).toEqual([
      expect.stringContaining("Ambiguous FlatMap instance for 'Task': one, two"),
    ]);
  });

  // `Loading` is one `Task`, so its instance isn't as good for the others.
  it.each([
    ["Task<string>", "all.flatMap(t"],
    ["Loading", "loading.flatMap(t"],
  ])("an alias's own instance is for that alias: %s", (type, expected) => {
    const { errors, code } = expandWith(
      LIB,
      `import { Task } from "./lib.js";
type Loading = Task<number>;${staticInstance("FlatMap<Loading>", "loading")}${staticInstance("FlatMap<Task>", "all")}
declare const t: ${type};
const s = seq: { a << t; b << t; } yield: { a };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain(expected);
  });

  it.each(["N.Task", "T"])("it comes before a tag of its name: FlatMap<%s>", (type) => {
    const { errors, code } = expandWith(
      LIB,
      `${IMPORTS}interface TaskF { readonly _tag: "Task" }${staticInstance("FlatMap<TaskF>", "byTag")}${staticInstance(`FlatMap<${type}>`, "exact")}${BLOCK}`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("exact.flatMap(t");
  });
});

describe("an instance for a tag in the namespace of its type", () => {
  it("is taken before a tag that is named after it", () => {
    const { errors, code } = expandWith(
      {},
      `interface Task<A> { run(): A }
declare namespace Task { namespace Internal { interface F { readonly type: unknown } } }
interface TaskF { readonly _tag: "Task" }
declare const t: Task<number>;${staticInstance("FlatMap<Task.Internal.F>", "one")}${staticInstance("FlatMap<TaskF>", "two")}
const s = seq: { a << t; b << t; } yield: { a + b };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("one.flatMap(t");
  });

  it.each(["TypeLambda", "F", "Tag"])("Task.%s", (tag) => {
    const { errors, code } = expandWith(
      {},
      `interface Task<A> { run(): A }
declare namespace Task {
  interface ${tag} { readonly type: unknown }
  function of<A>(a: A): Task<A>;
}${staticInstance(`FlatMap<Task.${tag}>`, "one")}${staticInstance(`ParCombine<Task.${tag}>`, "every")}
const s = seq: { a << Task.of(1); b << Task.of(2); } yield: { a + b };
const p = par: { a << Task.of(1); b << Task.of(2); } yield: { a + b };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("one.flatMap(Task.of(1)");
    expect(code).toContain("every.all([");
  });
});

// `a` has no type yet, so the checker guesses which overload it is, and the instance is found by that.
it("a nested first bind that calls an overload with a bound name still finds its instance", () => {
  const { errors, code } = expandWith(
    {},
    `declare class None { n: 1 }
declare class Some<A> { a: A }
type Option<A> = None | Some<A>;
declare const v: Option<number>;
declare function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B>;
declare function map<A, B>(f: (a: A) => B, o: Option<A>): None;${staticInstance("FlatMap<Option>", "option")}
const s = seq: { a << v; b << (seq: { c << map(a, (x) => x); d << v; } yield: { [c, d] }); } yield: { b };`
  );
  expect(errors).toEqual([]);
  expect(code).toContain("option.flatMap(map(a,");
});

describe("what TS9225 calls a type", () => {
  it.each([
    ["Task<number>", "'Task'", "FlatMap<Task>"],
    ["Loaded", "'Loaded'", "FlatMap<Loaded>"],
    ["Ok<number> | Err<string>", "'Ok<number> | Err<string>'", "Give the type a name"],
    ["{ a: number }", "'{ a: number; }'", "Give the type a name"],
    ["__Job<number>", "'__Job'", "FlatMap<__Job>"],
    ["number", "'number'", "`name = value`"],
    ["() => number", "'() => number'", "Give the type a name"],
  ])("%s", (type, name, advice) => {
    const { errors, help } = expandWith(
      {},
      `declare class Task<A> { a: A }
declare class __Job<A> { a: A }
declare class Ok<A> { a: A }
declare class Err<E> { e: E }
type Loaded = Ok<number> | Err<string>;
declare const api: { load(): ${type} };
const s = seq: { a << api.load(); b << api.load(); } yield: { [a, b] };`
    );
    expect(errors).toEqual([expect.stringContaining(`No FlatMap instance for ${name}`)]);
    expect(help).toEqual([expect.stringContaining(advice)]);
  });
});

describe("a file's own class that is called Promise", () => {
  const PROMISE = `declare class Promise<A> { a: A }
declare const v: Promise<number> | Promise<string>;
`;
  it.each([
    ["class", PROMISE],
    // It has every member of the built-in one, and is another type.
    [
      "interface that extends the built-in one",
      PROMISE.replace(
        "declare class Promise<A>",
        "interface Promise<A> extends globalThis.Promise<A>"
      ),
    ],
  ])("isn't served by std's instance, in a union either: a %s", (_, promise) => {
    const { errors } = expandWith(
      {},
      `${promise}const s = seq: { a << v; b << v; } yield: { [a, b] };`
    );
    expect(errors).toEqual([expect.stringContaining("No FlatMap instance for 'Promise'")]);
  });

  it("is served by an instance of its own", () => {
    const { errors, code } = expandWith(
      {},
      `${PROMISE}${staticInstance("FlatMap<Promise>", "own")}
const s = seq: { a << v; b << v; } yield: { [a, b] };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("own.flatMap(v");
  });
});

describe("an instance that is called by name, exported under another name", () => {
  const INSTANCE = `/**
 * @impl import("@typesugar/std").FlatMap<Box>
 * @do-methods style=static receiver=box
 */`;
  const BOX = `export class Box<A> { constructor(readonly value: A) {} }`;
  const USE = `const r = seq: { a << new Box(1); } yield: a + 1;`;

  it.each([
    [
      "renamed",
      `${BOX}\n${INSTANCE}\nconst box: any = {};\nexport { box as boxFlatMap };`,
      /import \{ boxFlatMap \} from "\.\/box"/,
      "boxFlatMap.map(",
    ],
    [
      "the default export",
      `${BOX}\n${INSTANCE}\nconst box: any = {};\nexport default box;`,
      /import \{ default as (\w+) \} from "\.\/box"/,
      "$1.map(",
    ],
    [
      "in a namespace",
      `${BOX}\nexport namespace Boxes {\n${INSTANCE}\nexport const box: any = {};\n}`,
      /import \{ Boxes \} from "\.\/box"/,
      "Boxes.box.map(",
    ],
  ])("%s", (_, module, imports, call) => {
    const { errors, code } = expandWith(
      { "./box": module },
      `import { Box } from "./box";\n${USE}`
    );
    expect(errors).toEqual([]);
    const [, name = ""] = code.match(imports) ?? [];
    expect(code).toMatch(imports);
    expect(code).toContain(call.replace("$1", name));
  });
});

describe("a bind that reads a name of an enclosing block", () => {
  // Which of its two binds gave `box` its value isn't known before it runs.
  const nested = (bind: string) => `import "@typesugar/std/syntax/do";
declare const some: (number[] | Promise<number>)[] | undefined;
declare const box: number[];
declare function same<A>(a: A): A;
const r = seq: { box << some ?? [[1]]; b << (seq: { c << ${bind}; } yield: c); } yield: b;`;

  it.each([
    ["a.ts", "<< (<SomeType>box)"],
    ["a.tsx", "<< ((box as SomeType))"],
  ])("%s: the error for the name alone suggests a form that parses", (file, form) => {
    const { diagnostics } = transformShared(nested("box"), { fileName: file });
    const [suggested] =
      diagnostics
        .map((d) => d.message)
        .join()
        .match(/(?<=`)<< .+(?=`)/) ?? [];
    expect(suggested).toBe(form);
    const block = `seq: { c ${suggested!.replace("SomeType", "Array<number>")}; }`;
    const { parseDiagnostics } = ts.createSourceFile(file, block, ts.ScriptTarget.Latest) as any;
    expect(parseDiagnostics).toEqual([]);
  });

  it("a warning says when its type is still that of the outer variable", () => {
    const { diagnostics, code } = transformShared(nested("same(box)"), { fileName: "a.ts" });
    expect(diagnostics.map((d) => [d.severity, d.message])).toEqual([
      ["warning", expect.stringContaining("with the outer 'box'")],
    ]);
    expect(code).toContain("same(box).map(");
  });

  it("the error for a type without an instance names the type of the bound value", () => {
    const { diagnostics } = transformShared(
      `import "@typesugar/std/syntax/do";
declare class Req<A> extends Promise<A> { cancel(): void }
declare const t: { go: Promise<number> }, xs: { go: Req<number> }[];
const r = seq: { t << xs; u << (seq: { v << t.go; } yield: v); } yield: u;`,
      { fileName: "a.ts" }
    );
    expect(diagnostics[0].message).toContain("No FlatMap instance for 'Req' is in scope");
  });

  it.each([
    ["for ReadonlyArray", "", "ReadonlyArray"],
    ["for an alias of it", "export type Rows<T> = readonly T[];", "Rows"],
    [
      "for a type function",
      'export interface RowsF { readonly __kind__: unknown; readonly _: ReadonlyArray<this["__kind__"]> }',
      "RowsF",
    ],
  ])("an instance %s is used instead of std's for arrays", (_, type, name) => {
    const { errors, code } = expandWith(
      {
        own: `import type { FlatMap } from "@typesugar/std";
${type}
/**
 * @impl FlatMap<${name}>
 * @do-methods style=static receiver=own
 */
export declare const own: any;`,
      },
      `import { own } from "./own.js";
declare const xs: readonly number[], ys: number[];
const r = seq: { a << xs; } yield: { a }, s = seq: { a << ys; } yield: { a };
const p = par: { a << xs; b << xs; } yield: { a + b };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("own.map(xs");
    expect(code).toContain("ys.map(");
    expect(code).toContain("own.flatMap(xs");
  });

  it("an instance of the file's own for Array serves readonly arrays too", () => {
    const { errors, code } = expandWith(
      {},
      `/**
 * @impl import("@typesugar/std").FlatMap<Array>
 * @do-methods style=static receiver=own
 */
declare const own: any;
declare const xs: readonly number[], ys: number[];
const r = seq: { a << xs; } yield: { a }, s = seq: { a << ys; } yield: { a };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("own.map(xs");
    expect(code).toContain("own.map(ys");
  });

  it("an instance for a class that is called Array doesn't serve readonly arrays", () => {
    const { errors, code } = expandWith(
      {
        own: `export declare class Array<T> { readonly value: T }
/**
 * @impl import("@typesugar/std").FlatMap<Array>
 * @do-methods style=static receiver=own
 */
export declare const own: any;
/**
 * @impl import("@typesugar/std").ParCombine<Array>
 * @do-methods all=all map=map style=static receiver=ownPar
 */
export declare const ownPar: any;`,
      },
      `import { own, ownPar } from "./own.js";
declare const xs: readonly number[];
const r = seq: { a << xs; } yield: { a }, s = par: { a << xs; } yield: { a };`
    );
    expect(errors).toEqual([]);
    expect(code.match(/= xs\.map\(/g)).toHaveLength(2);
  });

  // A class that is only called like a built-in type gets nothing that std has for that type.
  describe.each(["Array", "Promise", "Iterable", "AsyncIterable"])("a class called %s", (name) => {
    const CLASS = `declare class ${name}<T> {
  map<B>(f: (a: T) => B): ${name}<B>;
  flatMap<B>(f: (a: T) => ${name}<B>): ${name}<B>;
  ap<A, B>(this: ${name}<(a: A) => B>, value: ${name}<A>): ${name}<B>;
  then<B>(f: (a: T) => B): string;
}
declare const xs: ${name}<number>;
`;
    const instance = (typeclass: string) =>
      `/** @impl import("@typesugar/std").${typeclass}<${name}> */
declare const own${typeclass}: any;
`;

    it("isn't served by std's FlatMap", () => {
      const { errors } = expandWith({}, `${CLASS}const r = seq: { a << xs; } yield: { a };`);
      expect(errors).toEqual([
        expect.stringMatching(
          `No FlatMap instance for '${name}'[^]*This '${name}' isn't the built-in type`
        ),
      ]);
    });

    it("isn't served by the table for an import that can't be resolved either", () => {
      const bind = `const r = seq: { a << xs; } yield: { a };`;
      const errorsOf = (source: string) =>
        transformShared(`import "@typesugar/std/syntax/do";\n${source}`, {
          fileName: "/nowhere/case.ts",
        }).diagnostics.flatMap((d) => (d.severity === "error" ? [d.message] : []));
      expect(errorsOf(CLASS + bind)).toEqual([
        expect.stringContaining(`No FlatMap instance for '${name}'`),
      ]);
      expect(errorsOf(`declare const xs: ${name}<number>;\n${bind}`)).toEqual([]);
    });

    it("has its own methods in par:", () => {
      const block = "const r = par: { a << xs; b << xs; } yield: { a + b };";
      for (const own of ["", instance("ParCombine")]) {
        const { errors, code } = expandWith({}, CLASS + own + block);
        expect(errors).toEqual([]);
        expect(code).toContain("xs.map(a => (b: number) => a + b).ap(xs)");
      }
    });

    it("has its own methods in seq:, and no guards, with an instance", () => {
      const { errors, code } = expandWith(
        {},
        `${CLASS}${instance("FlatMap")}const r = seq: { z << xs; par: { a << xs; b << xs; } } yield: { z + a };`
      );
      expect(errors).toEqual([]);
      expect(code).toContain(".ap(xs).map(");
      const guarded = `const r = seq: { a << xs; if (a > 1) {} } yield: { a };`;
      expect(expandWith({}, CLASS + instance("FlatMap") + guarded).errors).toEqual([
        expect.stringContaining("need a type with an empty value"),
      ]);
    });
  });

  it.each([
    ["Promise<number> | Promise<string>", "value.then("],
    ["Promise<number> & { cancel(): void }", "value.then("],
    ["Loaded<number>", "value.then("],
    ["Failed", "value.then("],
    ["Iterable<number> | Iterable<string>", "flatMapIterable.map(value"],
  ])("std's instance serves a bind of type %s", (type, expected) => {
    const { errors, code } = expandWith(
      {},
      `type Loaded<A> = Promise<A> | Promise<string>;
type Failed = Promise<number> | Promise<string>;
declare const value: ${type};
const r = seq: { a << value; } yield: { a };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain(expected);
  });

  // One member that is the built-in type is enough, for what std has besides the instances too.
  it("a union of arrays has guards, and par:'s output for arrays", () => {
    const { errors, code } = expandWith(
      {},
      `type Nums = number[] | string[];
type Of<A> = A[] | string[];
declare const xs: Nums, ys: Of<number>;
const r = seq: { a << xs; if (a) {} } yield: { a };
const s = par: { a << xs; b << ys; } yield: { [a, b] };
const t = par: { a << ys; b << xs; } yield: { [a, b] };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("a ? [a] : []");
    expect(code.match(/\.flatMap\(\(?a/g)).toHaveLength(3);
    expect(code).not.toContain(".ap(");
  });

  // `Task.load()` says `Task`, which has an instance; the alias's name says nothing.
  it("an alias without type parameters leaves the name to what the bind calls", () => {
    const { errors, code } = expandWith(
      {},
      `declare class Retried<A> { run(): A }
declare class Task<A> { run(): A; static load(): Loading }
type Loading = Task<number> | Retried<number>;
/**
 * @impl import("@typesugar/std").FlatMap<Task>
 * @do-methods style=static receiver=own
 */
declare const own: any;
const r = seq: { a << Task.load(); } yield: { a };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("own.map(Task.load()");
  });

  // Std's `ParCombine` for `Promise` would combine with `Promise.all` what the instance may stop.
  it.each([
    ["Loaded", "FlatMap<Loaded>"],
    ["a type function", "FlatMap<RemoteF>"],
    ["a tag, by the alias's name", "FlatMap<LoadedF>"],
  ])("par: chains through an alias's own FlatMap, for %s", (_, typeclass) => {
    const { errors, code } = expandWith(
      {},
      `type Loaded<A> = Promise<A> | Promise<string>;
interface RemoteF { readonly __kind__: unknown; readonly _: Loaded<this["__kind__"]> }
interface LoadedF { readonly _tag: "Loaded" }
/**
 * @impl import("@typesugar/std").${typeclass}
 * @do-methods style=static receiver=own
 */
declare const own: any;
declare const value: Loaded<number>;
const r = par: { a << value; b << value; } yield: { a + b };
const s = seq: { par: { a << value; b << value; } } yield: { a + b };`
    );
    expect(errors).toEqual([]);
    expect(code.match(/own\.flatMap\(value/g)).toHaveLength(2);
    expect(code).not.toContain("Promise.all(");
  });

  it("an alias's own instance serves it however the bind is written", () => {
    const instance = (type: string, name: string) => `
/**
 * @impl import("@typesugar/std").FlatMap<${type}>
 * @do-methods style=static receiver=${name}
 */
declare const ${name}: any;`;
    const { errors, code } = expandWith(
      {},
      `declare class Task<A> { run(): A; static load(): Loading }
type Loading = Task<number> | Task<string>;${instance("Task", "task")}${instance("Loading", "loading")}
declare const value: Loading;
const r = seq: { a << value; } yield: { a };
const s = seq: { a << Task.load(); } yield: { a };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("loading.map(value");
    expect(code).toContain("loading.map(Task.load()");
  });

  it("an alias's own tag serves a call that returns it", () => {
    const { errors, code } = expandWith(
      {},
      `type Loaded = Promise<number> | Promise<string>;
interface LoadedF { readonly _tag: "Loaded" }
/**
 * @impl import("@typesugar/std").FlatMap<LoadedF>
 * @do-methods style=static receiver=own
 */
declare const own: any;
declare const api: { load(): Loaded };
const r = seq: { a << api.load(); } yield: { a };
const p = par: { a << api.load(); b << api.load(); } yield: { [a, b] };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("own.map(api.load()");
    expect(code).toContain("own.flatMap(api.load()");
    expect(code).not.toContain("Promise.all(");
  });

  // One stops at the first error and the other keeps them all: the usual pair for a validation.
  it.each([
    ["Checked", "Result"],
    ["Result", "Checked"],
  ])("FlatMap<%s> and ParCombine<%s> each serve their block", (chained, combined) => {
    const { errors, code } = expandWith(
      {},
      `declare class Ok<A> { a: A }
declare class Err<E> { e: E }
type Result<A, E> = Ok<A> | Err<E>;
type Checked = Ok<number> | Err<string[]>;
declare const Result: { parse(): Checked };
/**
 * @impl import("@typesugar/std").FlatMap<${chained}>
 * @do-methods style=static receiver=first
 */
declare const first: any;
/**
 * @impl import("@typesugar/std").ParCombine<${combined}>
 * @do-methods all=all style=static receiver=every
 */
declare const every: any;
const s = seq: { a << Result.parse(); } yield: { a };
const p = par: { a << Result.parse(); b << Result.parse(); } yield: { a + b };
const g = seq: { par: { a << Result.parse(); b << Result.parse(); } } yield: { a + b };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("first.map(Result.parse()");
    expect(code.match(/every\.all\(/g)).toHaveLength(2);
  });

  // Nothing says that it takes the members one by one.
  it("a ParCombine for a tag combines, also beside an alias's own FlatMap", () => {
    const { errors, code } = expandWith(
      {},
      `type Loaded = Promise<number> | Promise<string>;
interface ApiF { readonly _tag: "Api" }
/**
 * @impl import("@typesugar/std").FlatMap<Loaded>
 * @do-methods style=static receiver=first
 */
declare const first: any;
/**
 * @impl import("@typesugar/std").ParCombine<ApiF>
 * @do-methods all=all style=static receiver=every
 */
declare const every: any;
declare const Api: { load(): Loaded };
const p = par: { a << Api.load(); b << Api.load(); } yield: { [a, b] };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("every.all(");
  });

  // Its methods are the members' own, and there is nothing to chain through.
  it("a method-style FlatMap for an alias leaves par: to a ParCombine for its members", () => {
    const { errors, code } = expandWith(
      {},
      `type Loaded<A> = Promise<A> | Promise<string>;
/**
 * @impl import("@typesugar/std").FlatMap<Loaded>
 * @do-methods bind=then map=then
 */
declare const own: any;
declare const value: Loaded<number>;
const p = par: { a << value; b << value; } yield: { [a, b] };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("Promise.all([value, value])");
  });

  it("std's FlatMap serves an alias that has only a ParCombine of its own", () => {
    const { errors, code } = expandWith(
      {},
      `type Loaded<A> = Promise<A> | Promise<string>;
/** @impl import("@typesugar/std").ParCombine<Loaded> */
declare const own: any;
declare const value: Loaded<number>;
const r = seq: { a << value; } yield: { a };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("value.then(");
  });

  it("an instance for an alias comes before one for its members, also a nearer one", () => {
    const { errors, code } = expandWith(
      {
        own: `export type Loaded<A> = Promise<A> | Promise<string>;
interface RemoteF { readonly __kind__: unknown; readonly _: Loaded<this["__kind__"]> }
/**
 * @impl import("@typesugar/std").FlatMap<RemoteF>
 * @do-methods style=static receiver=own
 */
export declare const own: any;`,
      },
      `import { own, type Loaded } from "./own.js";
/** @impl import("@typesugar/std").FlatMap<Promise> */
declare const members: any;
declare const value: Loaded<number>;
const r = seq: { a << value; } yield: { a };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("own.map(value");
  });

  // Nothing compares the tag with an object type: they go by the alias's name.
  it.each(["Task", "Effect", "Promise"])("a tag serves an object type called %s", (name) => {
    const { errors, code } = expandWith(
      {},
      `type ${name}<A> = { run(): A };
interface ${name}F { readonly _tag: "${name}" }
/**
 * @impl import("@typesugar/std").FlatMap<${name}F>
 * @do-methods style=static receiver=own
 */
declare const own: any;
declare const value: ${name}<number>;
const r = seq: { a << value; } yield: { a };
export {};`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("own.map(value");
  });

  it("an array that holds it isn't taken for one of the outer variable", () => {
    const { diagnostics, code } = transformShared(
      `import "@typesugar/std/syntax/do";
declare const t: Promise<number>, s: number[][], xs: number[][];
const r = seq: { t << xs; s = [t]; u << (seq: { v << s.pop()!; } yield: v); } yield: u;`,
      { fileName: "a.ts" }
    );
    expect(diagnostics.map((d) => d.severity)).toEqual(["warning"]);
    expect(code).toContain("s.pop()!.map(");
  });

  // `ok(t)` is an `Ok`, whatever `t` is. What `pick` gives could be made of `t`.
  it.each([
    ["ok(t)", []],
    ["new Ok<number, never>(t)", []],
    ["pick(t, ok(1))", ["warning"]],
    ["tagged(t, r)", ["warning"]],
  ])("%s: the instance is still found by the type", (bind, severities) => {
    const { diagnostics, code } = transformShared(
      `${RESULT}declare const t: string;
declare function pick<A>(a: unknown, b: A): A;
declare function tagged<A>(a: unknown, b: A): A & { tag?: 1 };
declare const r: Result<number, string>;
const a = seq: { t << r; u << (seq: { v << ${bind}; } yield: v); } yield: u;`,
      { fileName: "a.ts" }
    );
    expect(diagnostics.map((d) => d.severity)).toEqual(severities);
    expect(code).toContain(`${bind}.map(`);
  });
});

/** An instance with static functions, called `name`: `all` too, for a `ParCombine`. */
const staticInstance = (typeclass: string, name: string) => `
/**
 * @impl import("@typesugar/std").${typeclass}
 * @do-methods ${typeclass.startsWith("ParCombine") ? "all=all " : ""}style=static receiver=${name}
 */
declare const ${name}: any;`;

describe("a ParCombine in scope that par: doesn't use (TS9234)", () => {
  const CHECKED = `declare class Ok<A> { a: A }
declare class Err<E> { e: E }
type Result<A, E> = Ok<A> | Err<E>;
type Checked = Ok<number> | Err<string[]>;
interface ResultF { readonly _tag: "Result" }
interface _ResultTag { readonly _tag: "Result" }
interface OtherF { readonly _tag: "Other" }
declare const Result: { parse(): Checked };
declare const api: { parse(): Checked };${staticInstance("FlatMap<Checked>", "first")}`;
  const unused = [expect.stringContaining("doesn't use the ParCombine instance 'every'")];

  // A tag is connected with a type by its name alone, and these binds go by the name `Checked`.
  it.each(["ResultF", "_ResultTag"])("%s: a tag for a type that covers the binds'", (tag) => {
    const { errors, warnings, code } = expandWith(
      {},
      `${CHECKED}${staticInstance(`ParCombine<${tag}>`, "every")}
const p = par: { a << api.parse(); b << api.parse(); } yield: { a + b };
const g = seq: { par: { a << Result.parse(); b << Result.parse(); } } yield: { a + b };`
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([...unused, ...unused]);
    expect(code.match(/first\.flatMap\(/g)).toHaveLength(2);
  });

  // `ParCombine<Ok>` would be for one member only.
  it("advises the type that the tag is named after, also when only the instance's file has it", () => {
    const { help } = expandWith(
      {
        tag: `export interface ResultF { readonly _tag: "Result" }`,
        types: `export declare class Ok<A> { a: A }
export declare class Err<E> { e: E }
export type Result<A, E> = Ok<A> | Err<E>;`,
        every: `import type { ResultF as Tag } from "./tag.js";
import type { Result } from "./types.js";
export type Used = Result<1, 2>;${staticInstance("ParCombine<Tag>", "every").replace("declare", "export declare")}`,
      },
      `import type { Ok, Err, Result } from "./types.js";
import { every } from "./every.js";
declare const api: { parse(): Ok<number> | Err<string[]> };${staticInstance("FlatMap<Result>", "first")}
const p = par: { a << api.parse(); b << api.parse(); } yield: { a + b };`
    );
    expect(help).toEqual([expect.stringContaining("`@impl ParCombine<Result>`")]);
  });

  it("a tag that is named through a namespace import", () => {
    const { warnings } = expandWith(
      {
        tag: `export interface ResultF { readonly _tag: "Result" }`,
        barrel: `export * from "./tag.js";`,
      },
      `import type * as Tags from "./barrel.js";
${CHECKED}${staticInstance("ParCombine<Tags.ResultF>", "every")}
const p = par: { a << api.parse(); b << api.parse(); } yield: { a + b };`
    );
    expect(warnings).toEqual(unused);
  });

  // The binds have an alias's type, which can't be compared with the instance's. `M.Validation`
  // would be known as another type, but with type arguments it isn't resolved.
  it.each(["Validation", "Validation<any>", "ValidationF", "M.ValidationF", "M.Validation<any>"])(
    "one that goes by the name that the binds call: ParCombine<%s>",
    (type) => {
      const { errors, warnings, code } = expandWith(
        {},
        `type Validation<A> = { readonly value?: A; readonly errors: readonly string[] };
declare namespace M {
  type Validation<A> = { readonly value?: A; readonly errors: readonly string[] };
  interface ValidationF { readonly _tag: "Validation" }
}
interface ValidationF { readonly _tag: "Validation" }
type Checked = Validation<number> & { readonly checked?: true };
declare const Validation: { parse(): Checked };${staticInstance("FlatMap<Checked>", "first")}${staticInstance(`ParCombine<${type}>`, "every")}
const g = seq: { par: { a << Validation.parse(); b << Validation.parse(); } } yield: { a + b };`
      );
      expect(errors).toEqual([]);
      expect(warnings).toEqual(unused);
      expect(code).not.toContain("every.all(");
    }
  );

  it("not for std's own that another module exports", () => {
    const { errors, warnings } = expandSource(
      `import "./barrel.js";
import "@typesugar/std/syntax/do";
const p = par: { a << [1]; b << [2]; } yield: { a + b };`,
      { barrel: `export { parCombineArray } from "@typesugar/std";` }
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it.each([
    ["Array<number>", "Array", "flatMap"],
    ["Promise<number>", "Promise", "Promise.all("],
  ])("one for a built-in type without all=: %s", (type, name, output) => {
    const own = (tag: string) => `/**
 * @impl import("@typesugar/std").ParCombine<${name}>${tag}
 */
declare const mine: any;
declare const x: ${type};
const p = par: { a << x; b << x; } yield: { a + b };
const g = seq: { par: { a << x; b << x; } } yield: { a + b };`;
    const { errors, warnings, help, code } = expandWith({}, own(""));
    expect(errors).toEqual([]);
    const mine = expect.stringContaining("doesn't use the ParCombine instance 'mine'");
    expect(warnings).toEqual([mine, mine]);
    expect(help[0]).toContain("`all=` and `receiver=`");
    expect(code).toContain(output);

    const used = expandWith({}, own("\n * @do-methods all=all map=map style=static receiver=mine"));
    expect(used.warnings).toEqual([]);
    expect(used.code.match(/mine\.all\(/g)).toHaveLength(2);

    const one = expandWith({}, own("").replaceAll(" b << x;", ""));
    expect(one.warnings).toEqual([]);
  });

  it("not for one bind, which has nothing to combine", () => {
    const { warnings, code } = expandWith(
      {},
      `${CHECKED}${staticInstance("ParCombine<ResultF>", "every")}
const p = par: { a << api.parse(); } yield: { a };`
    );
    expect(warnings).toEqual([]);
    expect(code).toContain("first.map(api.parse()");
  });

  // `Box` is no type, and the DOM's `Request` isn't meant, so the tag goes with what the bind calls.
  // There is no `FlatMap` to chain through.
  it.each(["Box", "Request"])(
    "a tag of the bind's name, beside the values' own methods: %s",
    (name) => {
      const { errors, warnings, code } = expandWith(
        {},
        `declare class Item<A> { map: any; ap: any; a: A }
type Loaded = Item<number> | Item<string>;
interface ${name}F { readonly _tag: "${name}" }
declare const ${name}: { load(): Loaded };${staticInstance("FlatMap<Loaded>", "first").replace("style=static receiver=first", "map=map")}${staticInstance(`ParCombine<${name}F>`, "every")}
const g = seq: { par: { a << ${name}.load(); b << ${name}.load(); } } yield: { a };`
      );
      expect(errors).toEqual([]);
      expect(warnings).toEqual(unused);
      expect(code).toContain(`.ap(${name}.load())`);
    }
  );

  it.each(["OtherF", "Checked", "Result"])("not for ParCombine<%s>", (type) => {
    const { errors, warnings, code } = expandWith(
      {},
      `${CHECKED}${staticInstance(`ParCombine<${type}>`, "every")}
const g = seq: { par: { a << Result.parse(); b << Result.parse(); } } yield: { a + b };`
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(code.includes("every.all(")).toBe(type !== "OtherF");
  });

  it("not for an object type in a namespace, which is another type of that name", () => {
    const { errors, warnings, code } = expandWith(
      {},
      `declare namespace M { type Array<A> = { run(): A } }${staticInstance("ParCombine<M.Array>", "every")}
interface Array2<A> { map: any; ap: any; a: A }
type Two = Array2<number> | Array2<string>;
declare const Array: { of(): Two };
const g = par: { a << Array.of(); b << Array.of(); } yield: { a };`
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(code).not.toContain("every.all(");
  });

  // Std's for `Promise` is passed over in the same way, but it keeps no more than the chain does.
  it.each([
    ["Valid", unused],
    ["Promise", []],
  ])("the class of every member of an alias with its own FlatMap: %s", (type, expected) => {
    const { errors, warnings, code } = expandWith(
      {},
      `declare class Valid<A> { value: A; errors: string[] }
type Loaded = ${type}<number> | ${type}<string>;
declare const value: Loaded;${staticInstance("FlatMap<Loaded>", "first")}${staticInstance("ParCombine<Valid>", "every")}
const p = par: { a << value; b << value; } yield: { [a, b] };`
    );
    expect(errors).toEqual([]);
    expect(warnings).toEqual(expected);
    expect(code).toContain("first.flatMap(value");
  });
});

describe("a bind with values that the instance isn't for (TS9235)", () => {
  const TASK = `declare class Task<A> { run(): A; label?: string; static load(): Loading }
declare class Failed { why: string }
declare class Retried<A> { run(): A; again: number }
declare const flag: Task<number> | boolean;
declare const failed: Failed, either: Task<number> | string;`;
  const ONE = staticInstance("FlatMap<Task>", "one");
  const notTaken = (types: string) => expect.stringContaining(`it doesn't take ${types}`);

  it.each([
    ["Task<number> | Failed", "Task.load()", ["'Failed'", "'Failed'"]],
    ["Task<number>", "failed", ["'Failed'"]],
    ["Task<number>", "either", ["'string'"]],
    ["Task<number>", "flag", ["'boolean'"]],
    // It has what a `Task` must have.
    ["Task<number> | Retried<number>", "Task.load()", []],
  ])("a bind typed %s, and %s", (loading, second, types) => {
    const binds = `par: { a << Task.load(); b << ${second}; }`;
    const { errors, code } = expandWith(
      {},
      `${TASK}${ONE}${staticInstance("ParCombine<Task>", "tasks")}
type Loading = ${loading};
const p = ${binds} yield: { [a, b] };
const g = seq: { ${binds} } yield: { [a, b] };`
    );
    expect(errors).toEqual([...types, ...types].map(notTaken));
    expect(code.match(/tasks\.all\(/g)).toHaveLength(2);
  });

  // `par:` without a `ParCombine` chains through the `FlatMap`, too.
  it.each([
    `seq: { a << Task.load(); b << either; }`,
    `par: { a << Task.load(); b << either; }`,
    `seq: { par: { a << Task.load(); b << either; } }`,
    // The function that gives the last one passes it on to the instance.
    `seq: { a << Task.load(); b << either; };`,
  ])("a FlatMap whose functions get the values: %s", (binds) => {
    const { errors, code } = expandWith(
      {},
      `${TASK}${ONE}
type Loading = Task<number> | Failed;
const p = ${binds}${binds.endsWith(";") ? "" : " yield: { [a, b] };"}`
    );
    expect(errors).toEqual([notTaken("'Failed'"), notTaken("'string'")]);
    expect(errors[0]).toContain("The FlatMap instance 'one' isn't for every value of this bind");
    expect(code).toContain("one.flatMap(");
  });

  // To the checker `a` has no type yet, so it takes the first overload.
  it.each([
    ["Failed", "Task<number>", "b << load(a)"],
    ["Failed", "Task<number>", "x = load(a); b << x"],
    ["Failed | Late", "Task<number> | Retried<number>", "b << load(a)"],
  ])("not for an overload that a bound name decides, %s or %s: %s", (first, second, bind) => {
    const { errors } = expandWith(
      {},
      `${TASK}${ONE}
type Loading = Task<number>;
declare class Late { at: string }
declare function load(x: string): ${first};
declare function load(x: number): ${second};
const p = seq: { a << Task.load(); ${bind}; } yield: { [a, b] };`
    );
    expect(errors).toEqual([]);
  });

  it("not for the only bind without a yield:, which is the result as it is", () => {
    const { errors } = expandWith(
      {},
      `${TASK}${ONE}
type Loading = Task<number> | Failed;
const p = seq: { n = 6; b << Task.load(); };`
    );
    expect(errors).toEqual([]);
  });

  // A method is called on the value: TypeScript reports it on the output.
  it("not for a FlatMap whose methods are the values' own", () => {
    const { errors, code } = expandWith(
      {},
      `${TASK}${ONE.replace("style=static receiver=one", "bind=chain")}
type Loading = Task<number> | Failed;
const p = seq: { a << Task.load(); b << Task.load(); } yield: { [a, b] };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("Task.load().chain(");
  });

  it.each([
    ["the union", "Loading"],
    ["a tag, which doesn't say its type", "TaskF"],
  ])("not for an instance for %s", (_, type) => {
    const { errors, code } = expandWith(
      {},
      `${TASK}${staticInstance(`FlatMap<${type}>`, "one")}${staticInstance(`ParCombine<${type}>`, "tasks")}
type Loading = Task<number> | Failed;
interface TaskF { readonly _tag: "Task" }
const p = par: { a << Task.load(); b << Task.load(); } yield: { [a, b] };
const s = seq: { a << Task.load(); b << Task.load(); } yield: { [a, b] };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("tasks.all(");
    expect(code).toContain("one.flatMap(");
  });

  it("a function type takes only what can be called", () => {
    const { errors } = expandWith(
      {},
      `interface Thunk<A> { (): A }
declare const thunk: Thunk<number>, plain: () => string, either: Thunk<number> | { why: string };${staticInstance("ParCombine<Thunk>", "thunks")}
const p = par: { a << thunk; b << plain; c << either; } yield: { [a, b, c] };`
    );
    expect(errors).toEqual([notTaken("'{ why: string; }'")]);
  });

  it("not for std's Promise, whose all takes any value", () => {
    const { errors, code } = expandWith(
      {},
      `const p = par: { a << Promise.resolve(1); b << 5; } yield: { a + b };`
    );
    expect(errors).toEqual([]);
    expect(code).toContain("Promise.all([Promise.resolve(1), 5])");
  });
});
