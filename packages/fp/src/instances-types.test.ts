/**
 * fp's instances are what their annotations say: a function that is generic in
 * the type constructor takes them. Vitest doesn't check types, so the first test
 * compiles this file with plain TypeScript.
 */
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import {
  Left,
  None,
  Right,
  Some,
  arrayMonad,
  ioMonad,
  optionFunctor,
  optionMonad,
  promiseMonad,
  runIOSync,
  sequenceArray,
  stateMonad,
} from "./index.js";
import type { Either, IO, Kind, Option, OptionF, State } from "./index.js";
import { arrayFunctor, eitherMonadError, optionTraverse } from "./instances.js";
import { composeFunctor } from "./typeclasses/functor.js";
import type { Applicative, Functor, Monad, MonadError } from "./typeclasses/index.js";

function double<F>(F: Functor<F>, fa: Kind<F, number>): Kind<F, number> {
  return F.map(fa, (x) => x * 2);
}
function one<F>(F: Applicative<F>): Kind<F, number> {
  return F.pure(1);
}
function half<F>(n: number, ME: MonadError<F, string>): Kind<F, number> {
  return n % 2 ? ME.raiseError("odd") : ME.pure(n / 2);
}

describe("fp's instances, for plain TypeScript", () => {
  it("in this file", { timeout: 60_000 }, () => {
    const file = fileURLToPath(import.meta.url);
    const program = ts.createProgram([file], {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: ["node"],
    });
    const errors = ts.getPreEmitDiagnostics(program, program.getSourceFile(file));
    expect(errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual([]);
  });

  it("are taken by a function that is generic in the type constructor", async () => {
    const option: Option<number> = double(optionFunctor, Some(21));
    const ofMonad: Option<number> = double(optionMonad, Some(21));
    const list: number[] = double(arrayMonad, [21]);
    expect([option, ofMonad, list]).toEqual([Some(42), Some(42), [42]]);

    const even: Either<string, number> = half(4, eitherMonadError<string>());
    const odd: Either<string, number> = half(3, eitherMonadError<string>());
    expect([even, odd]).toEqual([Right(2), Left("odd")]);

    const io: IO<number> = one(ioMonad);
    const state: State<string, number> = one(stateMonad<string>());
    expect([runIOSync(io), state.run("s")]).toEqual([1, [1, "s"]]);
  });

  it("keep the types of what goes through them", async () => {
    const traversed: Promise<Option<string>> = optionTraverse.traverse(promiseMonad)(
      Some(1),
      async (n) => n.toFixed()
    );
    const sequenced: Option<number[]> = sequenceArray(optionMonad)([Some(1), None]);
    const nested: Option<number>[] = composeFunctor(arrayFunctor, optionFunctor).map(
      [Some("a"), None],
      (s) => s.length
    );
    expect([await traversed, sequenced, nested]).toEqual([Some("1"), None, [Some(1), None]]);
  });

  it("are refused where they don't fit", () => {
    // @ts-expect-error: the element is a number
    const element: Option<string> = double(optionFunctor, Some(21));
    // @ts-expect-error: a promise
    const constructor: Option<number> = one(promiseMonad);
    // @ts-expect-error: the instance of another type constructor
    const instance: Monad<OptionF> = arrayMonad;
    // @ts-expect-error: the error is a string
    const error: Either<number, number> = half(4, eitherMonadError<string>());
    // @ts-expect-error: a number has no such member
    const member = optionMonad.map(Some(1), (n) => n.nope);
    void [element, constructor, instance, error, member];
  });
});
