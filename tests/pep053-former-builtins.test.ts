/**
 * PEP-053 Wave 2 — former-builtin instances are extractable from their REAL
 * sources.
 *
 * The ~30 static `registerInstanceMethods` builtins (deleted in Wave 4) exist
 * because source extraction couldn't reach cross-package instances. This
 * matrix proves the Wave 2 capability against the actual declarations in
 * packages/fp and packages/std.
 *
 * Every import is RENAMED. When this matrix was written (Wave 2) the static
 * builtin table still existed under the original names and the registry
 * fallback would have masked an extraction failure; renaming bypassed it.
 * Wave 4 deleted the table, so the whole file now runs registry-free by
 * construction — the renaming is kept as belt-and-braces (a future registry
 * write under an original name can never silently vacate this matrix), and a
 * dedicated case below pins that ORIGINAL-name imports specialize too.
 *
 * Expected outcomes, for a call in the package that declares the instance:
 * - self-contained method bodies (array/option/promise instances, the
 *   Array/Promise FlatMaps and their std aliases) → copied
 * - bodies referencing module-local helpers or the instance module's imports
 *   (Either factories via isRight/Right/Left, Iterable FlatMaps via
 *   iterableMap et al.) → fall back to dictionary passing
 * A call in any other package passes the instance: a package's code stays in
 * the package (PEP-074).
 *
 * Effect-package instances follow the same namespace-import pattern as the
 * fallback group and are covered by shape in the pipeline tests (pulling the
 * `effect` library into a test program is not worth the weight here).
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import { transformCode } from "@typesugar/transformer/pipeline";

type Where = "packages/fp" | "packages/std" | "another package";

/** The matrix below as a file of `where`. */
const consumer = (where: Where, text: (from: (file: string) => string) => string) => {
  const dir = where === "another package" ? "." : where;
  const from = (file: string) => {
    const to = path.posix.relative(dir, file);
    return to.startsWith(".") ? to : `./${to}`;
  };
  return transformCode(text(from).trim(), {
    fileName: `${dir}/consumer.ts`,
    readFile: (f: string) => ts.sys.readFile(f),
    fileExists: (f: string) => ts.sys.fileExists(f),
  });
};

const FP = "packages/fp/src/instances";
const STD_FLATMAP = "packages/std/src/typeclasses/flatmap";
const STD_SPEC = "packages/std/src/specialize/index";

const CONSUMER = (from: (file: string) => string) => `
import {
  optionFunctor as srcOptionFunctor,
  optionMonad as srcOptionMonad,
  optionFoldable as srcOptionFoldable,
  optionSemigroupK as srcOptionSemigroupK,
  arrayFunctor as srcArrayFunctor,
  arrayMonad as srcArrayMonad,
  arrayFoldable as srcArrayFoldable,
  promiseFunctor as srcPromiseFunctor,
  promiseMonad as srcPromiseMonad,
  eitherFunctor as srcEitherFunctor,
  eitherMonad as srcEitherMonad,
  eitherFoldable as srcEitherFoldable,
} from "${from(FP)}";
import {
  flatMapArray as srcFlatMapArray,
  flatMapPromise as srcFlatMapPromise,
  flatMapIterable as srcFlatMapIterable,
  flatMapAsyncIterable as srcFlatMapAsyncIterable,
} from "${from(STD_FLATMAP)}";
import {
  stdFlatMapArray as srcStdFlatMapArray,
  stdFlatMapPromise as srcStdFlatMapPromise,
  stdFlatMapIterable as srcStdFlatMapIterable,
} from "${from(STD_SPEC)}";

function mapOptionF(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function mapOptionM(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function foldOption(F: any, fa: any) { return F.foldLeft(fa, 0, (b: number, a: number) => b + a); }
function combineOption(F: any, fa: any, fb: any) { return F.combineK(fa, fb); }
function mapArrayF(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function mapArrayM(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function foldArray(F: any, fa: any) { return F.foldLeft(fa, 0, (b: number, a: number) => b + a); }
function mapPromiseF(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function mapPromiseM(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function mapEitherF(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function mapEitherM(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function foldEither(F: any, fa: any) { return F.foldLeft(fa, 0, (b: number, a: number) => b + a); }
function fmArray(F: any, fa: any) { return F.flatMap(fa, (x: number) => [x, x]); }
function fmPromise(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function fmIterable(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function fmAsyncIterable(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function fmStdArray(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function fmStdPromise(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
function fmStdIterable(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }

export const r1 = mapOptionF(srcOptionFunctor, 1 as any);
export const r2 = mapOptionM(srcOptionMonad, 1 as any);
export const r3 = foldOption(srcOptionFoldable, 1 as any);
export const r4 = combineOption(srcOptionSemigroupK, 1 as any, 2 as any);
export const r5 = mapArrayF(srcArrayFunctor, [1]);
export const r6 = mapArrayM(srcArrayMonad, [1]);
export const r7 = foldArray(srcArrayFoldable, [1]);
export const r8 = mapPromiseF(srcPromiseFunctor, Promise.resolve(1));
export const r9 = mapPromiseM(srcPromiseMonad, Promise.resolve(1));
export const r10 = mapEitherF(srcEitherFunctor<string>(), { _tag: "Right", right: 1 } as any);
export const r11 = mapEitherM(srcEitherMonad<string>(), { _tag: "Right", right: 1 } as any);
export const r12 = foldEither(srcEitherFoldable<string>(), { _tag: "Right", right: 1 } as any);
export const r13 = fmArray(srcFlatMapArray, [1]);
export const r14 = fmPromise(srcFlatMapPromise, Promise.resolve(1));
export const r15 = fmIterable(srcFlatMapIterable, [1]);
export const r16 = fmAsyncIterable(srcFlatMapAsyncIterable, [1] as any);
export const r17 = fmStdArray(srcStdFlatMapArray, [1]);
export const r18 = fmStdPromise(srcStdFlatMapPromise, Promise.resolve(1));
export const r19 = fmStdIterable(srcStdFlatMapIterable, [1]);
`;

describe("PEP-053 Wave 2: former builtins extract from their real sources", () => {
  // One program for each place — building one pulls in the real fp/std
  // sources, which is expensive.
  const results = {
    "packages/fp": consumer("packages/fp", CONSUMER),
    "packages/std": consumer("packages/std", CONSUMER),
    "another package": consumer("another package", CONSUMER),
  };

  const INLINED: Array<[Where, string, string]> = [
    ["packages/fp", "optionFunctor", "mapOptionF"],
    ["packages/fp", "optionMonad (map via property-access member)", "mapOptionM"],
    ["packages/fp", "optionFoldable", "foldOption"],
    ["packages/fp", "optionSemigroupK", "combineOption"],
    ["packages/fp", "arrayFunctor", "mapArrayF"],
    ["packages/fp", "arrayMonad (map via property-access member)", "mapArrayM"],
    ["packages/fp", "arrayFoldable", "foldArray"],
    ["packages/fp", "promiseFunctor", "mapPromiseF"],
    ["packages/fp", "promiseMonad (map via property-access member)", "mapPromiseM"],
    ["packages/std", "flatMapArray", "fmArray"],
    ["packages/std", "flatMapPromise", "fmPromise"],
    ["packages/std", "stdFlatMapArray (identifier alias)", "fmStdArray"],
    ["packages/std", "stdFlatMapPromise (identifier alias)", "fmStdPromise"],
  ];

  const FALLBACK: Array<[Where, string, string, string]> = [
    // [package, builtin, fn, reason]
    ["packages/fp", "eitherFunctor", "mapEitherF", "factory body references isRight/Right/Left"],
    [
      "packages/fp",
      "eitherMonad",
      "mapEitherM",
      "factory body references module-local factory + isRight/Left",
    ],
    ["packages/fp", "eitherFoldable", "foldEither", "factory body references isRight"],
    [
      "packages/std",
      "flatMapIterable",
      "fmIterable",
      "methods call module-local iterableMap/iterableFlatMap",
    ],
    [
      "packages/std",
      "flatMapAsyncIterable",
      "fmAsyncIterable",
      "methods call module-local async helpers",
    ],
    [
      "packages/std",
      "stdFlatMapIterable",
      "fmStdIterable",
      "alias of flatMapIterable (module-local helpers)",
    ],
  ];

  it.each(Object.entries(results))("transforms the matrix in %s without errors", (_, result) => {
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  for (const [where, builtin, fn] of INLINED) {
    it(`copies for ${builtin} from source in ${where}, and nowhere else`, () => {
      for (const [place, { code }] of Object.entries(results)) {
        if (place === where) expect(code).toMatch(new RegExp(`__\\w*${fn}\\w*`));
        else expect(code).toContain(`${fn}(src`);
      }
    });
  }

  it("copies for an ORIGINAL-name import registry-free (post-Wave-4 pin)", () => {
    const original = consumer(
      "packages/fp",
      (from) => `
import { arrayFunctor } from "${from(FP)}";
function mapOrig(F: any, fa: any) { return F.map(fa, (x: number) => x + 1); }
export const r = mapOrig(arrayFunctor, [1]);
`
    );
    expect(original.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(original.code).toMatch(/__\w*mapOrig\w*/);
  });

  for (const [where, builtin, fn, reason] of FALLBACK) {
    it(`falls back to dictionary passing for ${builtin} (${reason})`, () => {
      const { code } = results[where as "packages/fp" | "packages/std"];
      expect(code).not.toMatch(new RegExp(`__\\w*${fn}\\w*`));
      // The original call must survive untouched.
      expect(code).toContain(`${fn}(src`);
    });
  }
});
