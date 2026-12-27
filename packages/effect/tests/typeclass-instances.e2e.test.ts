/**
 * std's and fp's typeclasses over Effect's own types, through the real
 * transformer: each case is a program that uses an operator, `summon` or
 * `seq:`, and its output runs against the installed `effect`.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import { createRequire } from "module";
import { spawnSync } from "child_process";
import { pathToFileURL } from "url";
import {
  BigDecimal,
  Chunk,
  DateTime,
  Duration,
  Effect,
  Either,
  Option,
  STM,
  Stream,
  TRef,
} from "effect";
import "../src/macros.js";
import { numericEffectBigDecimal } from "../src/index.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { TransformationPipeline } from "../../transformer/dist/pipeline.js";

const FILE = path.resolve(__dirname, "../__effect_instances_input.ts");
const req = createRequire(import.meta.url);

let source = "";
/** One pipeline for the file: each case gets a new Program that reuses the parsed declarations. */
const pipeline = new TransformationPipeline(
  {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
  },
  [FILE],
  {
    readFile: (f: string) => (f === FILE ? source : ts.sys.readFile(f)),
    fileExists: (f: string) => f === FILE || ts.sys.fileExists(f),
  }
);

function expand(src: string): { code: string; problems: string[] } {
  source = src;
  pipeline.invalidate(FILE);
  const r = pipeline.transform(FILE);
  const problems = (r.diagnostics ?? [])
    .filter((d: any) => d.severity === "error" || d.severity === "warning")
    .map((d: any) => String(d.message ?? d.messageText));
  return { code: r.code, problems };
}

/** Run the program, which must expand without an error or a warning, and return its exports. */
function run(src: string): Record<string, any> {
  const { code, problems } = expand(src);
  expect(problems).toEqual([]);
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", js)(req, mod, mod.exports);
  return mod.exports;
}

const operators = `
import type { Eq, Ord, Numeric, Fractional, Semigroup, Hash } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";
import "@typesugar/std/syntax/numeric/ops";
import "@typesugar/std/syntax/fractional/ops";
import "@typesugar/std/syntax/semigroup/ops";
import "@typesugar/effect";
import { summon } from "@typesugar/typeclass";
import { BigDecimal, DateTime, Duration } from "effect";
`;

describe("BigDecimal", () => {
  it("has + - * / and the comparisons", () => {
    const m = run(`${operators}
const price = BigDecimal.unsafeFromString("19.90");
const qty = BigDecimal.unsafeFromString("3");
const ship = BigDecimal.unsafeFromString("5.05");
export const total = price * qty + ship;
export const less = total - ship;
export const each = less / qty;
export const same = each === price;
export const other = each !== ship;
export const order = [ship < price, ship >= price];
`);
    expect(BigDecimal.format(m.total)).toBe("64.75");
    expect(BigDecimal.format(m.less)).toBe("59.7");
    expect(BigDecimal.format(m.each)).toBe("19.9");
    expect([m.same, m.other, m.order]).toEqual([true, true, [true, false]]);
  });

  it("pow takes whole exponents, and refuses one that only rounds to a whole number", () => {
    const pow = (base: string, exponent: string) =>
      BigDecimal.format(
        numericEffectBigDecimal.pow(
          BigDecimal.unsafeFromString(base),
          BigDecimal.unsafeFromString(exponent)
        )
      );
    expect([pow("1.5", "3"), pow("2", "-2"), pow("7", "0"), pow("2", "3.00")]).toEqual([
      "3.375",
      "0.25",
      "1",
      "8",
    ]);
    expect(() => pow("2", "0.5")).toThrow(RangeError);
    expect(() => pow("2", "2.00000000000000000001")).toThrow(RangeError);
  });
});

describe("Duration", () => {
  it("adds and compares lengths, however they are stored", () => {
    const m = run(`${operators}
const a = Duration.millis(1);
const b = Duration.nanos(1000000n);
export const sum = a + Duration.seconds(2);
export const answers = [a === b, a !== b, a < Duration.seconds(1), Duration.infinity > a];
const H = summon<Hash<Duration.Duration>>();
export const hashes = [H.hash(a), H.hash(b), H.hash(Duration.infinity)];
`);
    expect(Duration.toMillis(m.sum)).toBe(2001);
    expect(m.answers).toEqual([true, false, true, true]);
    expect(m.hashes[0]).toBe(m.hashes[1]);
    expect(m.hashes[2]).not.toBe(m.hashes[0]);
  });
});

describe("DateTime", () => {
  it("compares instants: as DateTime, and as what unsafeMake and unsafeMakeZoned return", () => {
    const m = run(`${operators}
const u = DateTime.unsafeMake(0);
const z = DateTime.unsafeMakeZoned(0, { timeZone: "Australia/Brisbane" });
const later = DateTime.unsafeMake(1);
const zLater = DateTime.unsafeMakeZoned(1, { timeZone: "Australia/Brisbane" });
const any1: DateTime.DateTime = u as DateTime.DateTime;
const any2: DateTime.DateTime = z as DateTime.DateTime;
export const answers = [
  u === DateTime.unsafeMake(0), u < later, z === zLater, z < zLater, any1 === any2, any1 < any2,
];
const H = summon<Hash<DateTime.DateTime>>();
export const hashes = [H.hash(any1), H.hash(any2)];
`);
    expect(m.answers).toEqual([true, true, false, true, true, false]);
    expect(m.hashes[0]).toBe(m.hashes[1]);
  });
});

describe("a derive for a type with Effect's types as fields", () => {
  it("compares each field with its instance", () => {
    const m = run(`${operators}
/** @derive(Eq) */
export interface Invoice { amount: BigDecimal.BigDecimal; due: DateTime.Utc; grace: Duration.Duration }
const at = (amount: string): Invoice => ({
  amount: BigDecimal.unsafeFromString(amount), due: DateTime.unsafeMake(0), grace: Duration.days(1),
});
const E = summon<Eq<Invoice>>();
export const answers = [E.equals(at("1.0"), at("1")), E.equals(at("1"), at("2"))];
`);
    expect(m.answers).toEqual([true, false]);
  });
});

const doSyntax = `import "@typesugar/effect/syntax/do";\n`;

describe("seq:", () => {
  it("stops at a None", () => {
    const m = run(`${doSyntax}
import { Option } from "effect";
const half = (n: number) => (n % 2 === 0 ? Option.some(n / 2) : Option.none());
export const ok = seq: { a << half(12); b << half(a); } yield: { [a, b] }
export const no = seq: { a << half(6); b << half(a); } yield: { [a, b] }
`);
    expect(m.ok).toEqual(Option.some([6, 3]));
    expect(m.no).toEqual(Option.none());
  });

  it("stops at the first Left", () => {
    const m = run(`${doSyntax}
import { Either } from "effect";
const parse = (s: string): Either.Either<number, string> =>
  s === "" ? Either.left("empty") : Either.right(Number(s));
export const ok = seq: { a << parse("1"); b << parse("2"); } yield: { a + b }
export const no = seq: { a << parse(""); b << parse("2"); } yield: { a + b }
`);
    expect(m.ok).toEqual(Either.right(3));
    expect(m.no).toEqual(Either.left("empty"));
  });

  it("runs the rest for each element of a Stream", async () => {
    const m = run(`${doSyntax}
import { Stream } from "effect";
export const pairs = seq: { a << Stream.make(1, 2); b << Stream.make("x", "y"); } yield: { a + b }
`);
    const all = await Effect.runPromise(Stream.runCollect(m.pairs as Stream.Stream<string>));
    expect(Chunk.toReadonlyArray(all)).toEqual(["1x", "1y", "2x", "2y"]);
  });

  it("makes one transaction of STM steps", () => {
    const m = run(`${doSyntax}
import { STM, TRef } from "effect";
export const move = (from: TRef.TRef<number>, to: TRef.TRef<number>) => seq: {
  n << TRef.get(from);
  _ << TRef.set(from, 0);
  _ << TRef.update(to, (m) => m + n);
} yield: { n }
`);
    const program = Effect.gen(function* () {
      const from = yield* TRef.make(5);
      const to = yield* TRef.make(1);
      const n = yield* STM.commit(m.move(from, to) as STM.STM<number>);
      return [n, yield* TRef.get(from), yield* TRef.get(to)];
    });
    expect(Effect.runSync(program)).toEqual([5, 0, 6]);
  });

  it("works when Option is imported under another name", () => {
    const m = run(`${doSyntax}
import { Option as Maybe } from "effect";
export const ok = seq: { a << Maybe.some(1); b << Maybe.some(a + 1); } yield: { a + b }
`);
    expect(m.ok).toEqual(Option.some(3));
  });

  it("names the import that is missing, not the one for fp's Option", () => {
    const { problems } = expand(`import "@typesugar/std/syntax/do";
import { Option } from "effect";
export const a = seq: { x << Option.some(1); } yield: x;
`);
    expect(problems.join("\n")).toContain('import "@typesugar/effect/syntax/do";');
  });
});

describe("fp's typeclasses", () => {
  it("summon finds Effect's Option and Chunk", () => {
    const m = run(`
import { summon } from "@typesugar/typeclass";
import type { Foldable, Functor, Monad } from "@typesugar/fp";
import { type ChunkF, type EffectOptionF, effectOptionMonad } from "@typesugar/effect";
export const monad = summon<Monad<EffectOptionF>>();
export const functor = summon<Functor<ChunkF>>();
export const foldable = summon<Foldable<ChunkF>>();
export const same = effectOptionMonad;
`);
    expect(m.monad).toBe(m.same);
    expect(m.monad.flatMap(Option.some(1), (n: number) => Option.some(n + 1))).toEqual(
      Option.some(2)
    );
    expect(m.functor.map(Chunk.make(1, 2), (n: number) => n * 2)).toEqual(Chunk.make(2, 4));
    expect(m.foldable.foldRight(Chunk.make("a", "b"), "", (a: string, b: string) => b + a)).toBe(
      "ba"
    );
  });
});

describe("effect 3.11, the oldest supported", () => {
  it("loads both entries, and has every function the instances of data types call", () => {
    const packageRoot = path.resolve(__dirname, "..");
    // The built package, with its own `effect` resolved to the old one.
    const hook = `export const resolve = (specifier, context, next) =>
  specifier === "effect" && context.parentURL?.includes("/packages/")
    ? next("effect-3.11", { ...context, parentURL: ${JSON.stringify(pathToFileURL(path.join(packageRoot, "package.json")).href)} })
    : next(specifier, context);`;
    const entry = (file: string) =>
      JSON.stringify(pathToFileURL(path.join(packageRoot, "dist", file)).href);
    const program = `
import { register } from "node:module";
register("data:text/javascript," + encodeURIComponent(${JSON.stringify(hook)}));
const fx = await import(${entry("index.js")});
await import(${entry("syntax/do.js")});
const { BigDecimal, DateTime, Duration } = await import(${JSON.stringify(
      pathToFileURL(createRequire(path.join(packageRoot, "package.json")).resolve("effect-3.11"))
        .href
    )});
const num = fx.numericEffectBigDecimal;
const [two, half] = [num.fromNumber(2), num.fromNumber(0.5)];
const show = BigDecimal.format;
const at = DateTime.unsafeMake(0);
console.log(JSON.stringify([
  [num.add, num.sub, num.mul, num.div].map((op) => show(op(two, half))),
  [num.negate, num.abs, num.signum].map((op) => show(op(half))),
  show(num.pow(two, num.fromNumber(-2))),
  num.toNumber(half),
  show(fx.fractionalEffectBigDecimal.recip(two)),
  show(fx.fractionalEffectBigDecimal.fromRational(1, 2)),
  Duration.toMillis(fx.monoidEffectDuration.combine(Duration.millis(1), Duration.zero)),
  [
    [fx.eqEffectBigDecimal, fx.ordEffectBigDecimal, fx.hashEffectBigDecimal, half],
    [fx.eqEffectDuration, fx.ordEffectDuration, fx.hashEffectDuration, Duration.millis(1)],
    [fx.eqEffectDateTime, fx.ordEffectDateTime, fx.hashEffectDateTime, at],
  ].map(([eq, ord, hash, a]) => [eq.equals(a, a), ord.compare(a, a), typeof hash.hash(a)]),
]));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
      cwd: packageRoot,
      encoding: "utf8",
    });
    expect(r.stderr).not.toMatch(/Error/);
    const same = [true, 0, "number"];
    expect(JSON.parse(r.stdout)).toEqual([
      ["2.5", "1.5", "1", "4"],
      ["-0.5", "0.5", "1"],
      "0.25",
      0.5,
      "0.5",
      "0.5",
      1,
      [same, same, same],
    ]);
  });
});
