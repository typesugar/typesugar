/**
 * fp's types through the real transformer: the expanded code is run against the
 * built `@typesugar/fp`, so this needs `pnpm --filter @typesugar/fp build`.
 *
 * One program covers every case that can share a file: each `expand` starts a
 * TypeScript program. Two can't share: a file with an expected error, and one
 * whose point is what it doesn't import.
 */
import { describe, it, expect, beforeAll } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import { createRequire } from "module";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { transformCode } from "../../transformer/dist/pipeline.js";

const FILE = path.resolve(__dirname, "../../../__fp_e2e_input.ts");
const req = createRequire(FILE);

function expand(src: string): { code: string; errors: string[] } {
  const r = transformCode(src, { fileName: FILE });
  return {
    code: r.code,
    errors: (r.diagnostics ?? [])
      .filter((d: any) => d.severity === "error")
      .map((d: any) => String(d.message ?? d.messageText)),
  };
}

function run(code: string): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  const require = (id: string) => {
    if (id === "typesugar" || id.includes("/syntax/")) return {};
    if (id.startsWith("@typesugar/fp")) return req(id);
    throw new Error("unexpected require: " + id);
  };
  new Function("require", "module", "exports", js)(require, mod, mod.exports);
  return mod.exports;
}

// Only Either's do-notation instance is imported by hand; Option's and IO's must be auto-imported.
const SOURCE = `
import "@typesugar/std/syntax/do";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";
import { summon } from "typesugar";
import { Option, Some, None, type Either, Left, Right, IO, runIOSync, flatMapEitherInstance } from "@typesugar/fp";
import { optionFunctor, optionMonad, optionFoldable, type OptionF } from "@typesugar/fp";
import { EqOps, type Eq, type Ord, type Functor, type Monad, type Foldable } from "@typesugar/fp/typeclasses";

const none: Option<number> = None;
const boom: Either<string, number> = Left("boom");

export const letSome = seq: { x << Some(10); y << Some(x * 2); } yield: { x + y }
export const letNone = seq: { x << none; y << Some(x * 2); } yield: { x + y }
export const letRight = seq: { x << Right(10); y << Right(x * 2); } yield: { x + y }
export const letLeft = seq: { x << boom; y << Right(x * 2); } yield: { x + y }
const io = seq: { x << IO.pure(10); y << IO.pure(x * 2); } yield: { x + y }
export const letIO = runIOSync(io);

export const parRight = par: { a << Right(1); b << Right(2); } yield: a + b
export const parSome = par: { a << Some(1); b << Some(2); c = 10; } yield: a + b + c
export const parNone = par: { a << Some(1); b << none; } yield: a + b
export const parLeft = par: { a << Right(1); b << boom; } yield: a + b
export const parSingle = par: { a << Some(5); } yield: a * 2
export const nested = seq: {
  x << Some(1);
  par: { a << Some(x + 1); b << Some(x + 2); }
  y << Some(a * b);
} yield: { x + y }

const parse = (s: string): Option<number> => (isNaN(Number(s)) ? None : Some(Number(s)));
export const orNone = seq: { v << parse("x") ?? Some(0); } yield: { v }
export const orSome = seq: { w << parse("4") ?? Some(0); } yield: { w + 1 }
export const orLeft = seq: { x << boom || Right(9); } yield: { x * 2 }

interface Money { cents: number; currency: string }
/** @impl Eq<Money> */
const eqMoney: Eq<Money> = EqOps.makeEq((a, b) => a.cents === b.cents && a.currency === b.currency);
const m1: Money = { cents: 100, currency: "AUD" };
const m2: Money = { cents: 100, currency: "AUD" };
export const same = m1 === m2;
export const differ = m1 !== m2;

interface Version { major: number }
/** @impl Ord<Version> */
const ordVersion: Ord<Version> = EqOps.ordBy((v: Version) => v.major, EqOps.ordNumber);
const v1: Version = { major: 1 };
const v2: Version = { major: 2 };
export const lt = v1 < v2;
export const gte = v1 >= v2;

export const viaNamespace = Option.map(Some(10), (n) => n + 1);

const five = Some(5);
const twice: Option<(n: number) => number> = Some((n: number) => n * 2);
const mixed: Option<string | number> = Some("ab");
export const methods = [
  five.toEither(() => "none"),
  none.toEither(() => "none"),
  five.zipWith(Some(2), (a, b) => a * b),
  Some(five).flatten(),
  twice.ap(five),
  mixed.filter((x) => typeof x === "string").map((x) => x.length),
];

export const summoned = [summon<Functor<OptionF>>(), summon<Monad<OptionF>>(), summon<Foldable<OptionF>>()];
export const instances = [optionFunctor, optionMonad, optionFoldable];
`;

describe("fp through the real transformer", () => {
  let code: string;
  let out: Record<string, any>;
  beforeAll(() => {
    const r = expand(SOURCE);
    expect(r.errors).toEqual([]);
    code = r.code;
    out = run(code);
  });

  it("let: runs over Option, Either and IO", () => {
    expect([out.letSome, out.letNone, out.letIO]).toEqual([30, null, 30]);
    expect([out.letRight, out.letLeft]).toEqual([{ right: 30 }, { left: "boom" }]);
    expect(code).toContain("flatMapOption.flatMap(");
    expect(code).toContain("flatMapEitherInstance.flatMap(");
  });
  it("par: runs over Option and Either, alone and nested in let:", () => {
    expect([out.parSome, out.parNone, out.parSingle, out.nested]).toEqual([13, null, 10, 7]);
    expect([out.parRight, out.parLeft]).toEqual([{ right: 3 }, { left: "boom" }]);
  });
  it("|| and ?? recover through the instance's orElse", () => {
    expect([out.orNone, out.orSome, out.orLeft]).toEqual([0, 5, { right: 18 }]);
  });
  it("=== and < call fp's Eq and Ord instances", () => {
    expect(code).toContain("eqMoney.equals(m1, m2)");
    expect(code).toContain("eqMoney.notEquals(m1, m2)");
    expect(code).toContain("ordVersion.lessThan(v1, v2)");
    expect(code).toContain("ordVersion.greaterThanOrEqual(v1, v2)");
    expect([out.same, out.differ, out.lt, out.gte]).toEqual([true, false, true, false]);
  });
  it("Option's functions come from the package root, as methods too", () => {
    expect(out.viaNamespace).toBe(11);
    expect(out.methods).toEqual([{ right: 5 }, { left: "none" }, 10, 5, 10, 2]);
  });
  it("summon finds the instances from the declarations' @impl tags", () => {
    expect(out.summoned).toHaveLength(3);
    out.summoned.forEach((s: unknown, i: number) => expect(s).toBe(out.instances[i]));
  });
  it("the syntax/show import alone activates .show()", () => {
    // No other fp import: they would load Show's declaration, which this one must do itself.
    const { code, errors } = expand(`
import { derive, Show } from "typesugar";
import "@typesugar/fp/syntax/show";
/** @derive(Show) */
interface Point { x: number; y: number }
const p: Point = { x: 1, y: 2 };
export const shown = p.show();
`);
    expect(errors).toEqual([]);
    expect(code).toContain("Point.Show.show(p)");
    expect(run(code).shown).toBe("Point(x = 1, y = 2)");
  });
  it("a fallback on an instance with no orElse is a compile error", () => {
    const { errors } = expand(`
import "@typesugar/std/syntax/do";
import { IO } from "@typesugar/fp";
export const r = seq: { x << IO.pure(1) || IO.pure(2); } yield: { x }
`);
    expect(errors.join("\n")).toMatch(/declares no orElse=/);
  });
});
