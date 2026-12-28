/**
 * Docs review 2026-10 (docs-guides-c #5, #6): summon() examples from
 * docs/guides/typeclasses.md, run through the REAL transformer pipeline
 * (built dist) and executed.
 *
 * - C#6: `summon<Functor<Array>>()` resolved to the Option instance (the
 *   checker's `any` error type for a bare `Array` matched every instance), so
 *   it printed NaN with no diagnostic.
 * - C#5: `S: Show<A> = summon<Show<A>>()` gave a bare TS9001; it now says
 *   to use `= implicit()`.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-ignore -- load the transformer's built pipeline directly (as other e2e tests do)
import { transformCode } from "../../transformer/dist/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
let counter = 0;

function transformAndRun(code: string): { code: string; errors: string[]; logs: unknown[] } {
  const fileName = path.resolve(here, `__summon_docs_${counter++}.ts`);
  const r = transformCode(code, { fileName });
  const errors = (r.diagnostics ?? [])
    .filter((d: { severity?: string }) => d.severity === "error")
    .map((d: { message?: string }) => String(d.message));
  const logs: unknown[] = [];
  if (errors.length === 0) {
    const js = ts.transpileModule(r.code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const mod = { exports: {} };
    const req = (spec: string) => {
      if (spec === "typesugar") return {};
      throw new Error(`unexpected require(${spec}) in emitted code`);
    };
    new Function("require", "exports", "module", "console", js)(req, mod.exports, mod, {
      log: (v: unknown) => logs.push(v),
    });
  }
  return { code: r.code, errors, logs };
}

const HKT_PRELUDE = `import { summon } from "typesugar";
type Option<A> = A | null;
type Either<E, A> = { _tag: "Left"; error: E } | { _tag: "Right"; value: A };

/** @typeclass */
interface Functor<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}

/** @impl Functor<Option> */
const optionFunctor = {
  map: (fa, f) => (fa === null ? null : f(fa)),
};

/** @impl Functor<Either<string>> */
const eitherStringFunctor = {
  map: (fa, f) => (fa._tag === "Left" ? fa : { _tag: "Right", value: f(fa.value) }),
};
`;

describe("summon<Functor<F>>() for a bare type constructor (C#6)", () => {
  it("reports TS9001 for Functor<Array> when no Array instance exists (not the Option one)", () => {
    const r = transformAndRun(
      HKT_PRELUDE + `console.log(summon<Functor<Array>>().map([1, 2, 3], (x) => x * 2));\n`
    );
    expect(r.errors.join("\n")).toContain("TS9001");
    expect(r.errors.join("\n")).toContain("No instance found for `Functor<Array>`");
    expect(r.errors.join("\n")).toContain("Declare one: /** @impl Functor<Array> */ const functor");
    expect(r.code).not.toContain("optionFunctor.map([1, 2, 3]");
  });

  it("resolves Functor<Array> to a declared Array instance, and Option still to Option", () => {
    const r = transformAndRun(
      HKT_PRELUDE +
        `/** @impl Functor<Array> */
const arrayFunctor = { map: (fa, f) => fa.map(f) };
console.log(summon<Functor<Array>>().map([1, 2, 3], (x) => x * 2));
console.log(summon<Functor<Option>>().map(3, (x: number) => x + 1));
console.log(summon<Functor<Option>>().map(null, (x: number) => x));
`
    );
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([[2, 4, 6], 4, null]);
  });
});

describe("summon<TC<A>>() for a type parameter A (C#5)", () => {
  it("TS9001 suggests `= implicit()` for a generic instance-parameter default", () => {
    const r = transformAndRun(`import { summon } from "typesugar";
/** @typeclass */
interface Show<A> { show(a: A): string; }
function print<A>(value: A, S: Show<A> = summon<Show<A>>()): void {
  console.log(S.show(value));
}
`);
    const msg = r.errors.join("\n");
    expect(msg).toContain("TS9001");
    expect(msg).toContain("`A` can be any type here, so only the caller can have the instance");
    expect(msg).toContain("= implicit()");
  });
});

describe("extend(x) stored in a variable (round-2 docs finding)", () => {
  // extend(value).method(args) compiles to instance.method(value, args): it
  // is a call form, not a wrapper value, so `const e = extend(x)` has nothing
  // to bind. That stays an error, but it says what to write instead.
  it("says to call the method in the same expression, or use method syntax or summon", () => {
    const r = transformAndRun(`import { extend } from "typesugar";
/** @typeclass */
interface Show<A> { show(a: A): string; }
/** @impl Show<number> */
const showNumber: Show<number> = { show: (n) => "#" + n };
const x: number = 3;
const e = extend(x);
console.log(e.show());
`);
    const msg = r.errors.join("\n");
    expect(msg).toContain("extend(x).show()");
    expect(msg).toContain("x.show()");
    expect(msg).toContain("summon<Show<");
    expect(msg).not.toContain("extend(value)");
  });

  it("extend(x).show() in one expression compiles to the instance call and runs", () => {
    const r = transformAndRun(`import { extend } from "typesugar";
/** @typeclass */
interface Show<A> { show(a: A): string; }
/** @impl Show<number> */
const showNumber: Show<number> = { show: (n) => "#" + n };
const x: number = 3;
console.log(extend(x).show());
`);
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual(["#3"]);
  });
});

describe("summon with an instance for a similar type only", () => {
  const program = (memo: string) => `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
interface Note { text: string }
interface Memo { text: string; ${memo} }
/** @impl Eq<Note> */
const eqNote: Eq<Note> = {
  equals: (a, b) => a.text === b.text,
  notEquals: (a, b) => a.text !== b.text,
};
const a: Memo = { text: "a", by: "x" } as Memo, b: Memo = { text: "a", by: "y" } as Memo;
console.log(summon<Eq<Memo>>().equals(a, b));
`;

  it("derives one in place, which reads every field", () => {
    const r = transformAndRun(program("by?: string"));
    expect(r.errors).toEqual([]);
    expect(r.logs).toEqual([false]);
  });

  it("is TS9001 when it can't, and names the instance and the field", () => {
    const { errors } = transformAndRun(program("by?: string; tags?: { deep: symbol }"));
    expect(errors.join("\n")).toContain("TS9001");
    expect(errors.join("\n")).toContain(
      "`eqNote` is for Note, which has no `by`. Derive Eq for Memo, or write an instance for it."
    );
  });

  it.each([
    ["summon", "summon<Eq<Day>>();"],
    ["implicit", "const f = (d: Day, E: Eq<Day> = implicit()) => E;\nf(new Day());"],
  ])("%s names one in the typeclass's package, where it looks too", (name, use) => {
    const { errors } = transformAndRun(`import { ${name} } from "typesugar";
import type { Eq } from "typesugar";
class Day extends Date { zone?: { id: symbol } }
${use}
`);
    expect(errors.join("\n")).toContain("`eqDate` is for Date, which has no `zone`");
  });
});

describe("an instance whose @impl tag names its type through a namespace", () => {
  const SHOW = `import { summon } from "typesugar";
/** @typeclass */
interface Show<A> { show(a: A): string }
namespace Shapes { export class Point { constructor(readonly x: number) {} } }
class Point { constructor(readonly y: number) {} }
/** @impl Show<Shapes.Point> */
const shown = { show: (p) => "at " + p.x };
`;

  it("is found for that type", () => {
    const { errors, logs } = transformAndRun(
      `${SHOW}console.log(summon<Show<Shapes.Point>>().show(new Shapes.Point(1)));`
    );
    expect(errors).toEqual([]);
    expect(logs).toEqual(["at 1"]);
  });

  it("isn't for another type of the same name", () => {
    const { errors } = transformAndRun(`${SHOW}summon<Show<Point>>();`);
    expect(errors.join()).toContain("TS9001");
  });

  it("isn't the instance that a companion of that name has", () => {
    const { errors, logs } = transformAndRun(`import { implicit, type Eq } from "typesugar";
/** @derive(Eq) */
class Point { constructor(readonly y: number) {} }
namespace Shapes { export class Point { constructor(readonly x: number) {} } }
/** @impl Eq<Shapes.Point> */
const anyPoint = { equals: (a: any, b: any): boolean => true, notEquals: (a: any, b: any): boolean => false };
const same = <T,>(a: T, b: T, E: Eq<T> = implicit()): boolean => E.equals(a, b);
console.log(same(new Point(1), new Point(2)));
console.log(same(new Shapes.Point(1), new Shapes.Point(2)));`);
    expect(errors).toEqual([]);
    expect(logs).toEqual([false, true]);
  });
});
