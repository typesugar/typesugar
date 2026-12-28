/**
 * fp's instances are what their annotations say: a function that is generic in
 * the type constructor takes them. The programs are checked with plain
 * TypeScript, against the built package, as a project's own `tsc` does.
 */
import { describe, expect, it } from "vitest";
import * as path from "path";
import * as ts from "typescript";

const FILE = path.resolve(__dirname, "../../../__fp_instances_types_input.ts");

const PROGRAM = `
import { Some, optionFunctor, optionMonad, arrayMonad, promiseMonad, ioMonad, sequenceArray, stateMonad } from "@typesugar/fp";
import { eitherMonadError, optionTraverse } from "@typesugar/fp/instances";
import type { Either, IO, Kind, Option, OptionF, State } from "@typesugar/fp";
import type { Applicative, Functor, Monad, MonadError } from "@typesugar/fp/typeclasses";

function double<F>(F: Functor<F>, fa: Kind<F, number>): Kind<F, number> { return F.map(fa, (x) => x * 2); }
function one<F>(F: Applicative<F>): Kind<F, number> { return F.pure(1); }
function half<F>(n: number, ME: MonadError<F, string>): Kind<F, number> { return n % 2 ? ME.raiseError("odd") : ME.pure(n / 2); }

export const option: Option<number> = double(optionFunctor, Some(21));
export const ofMonad: Option<number> = double(optionMonad, Some(21));
export const list: number[] = double(arrayMonad, [1]);
export const either: Either<string, number> = half(4, eitherMonadError<string>());
export const io: IO<number> = one(ioMonad);
export const state: State<string, number> = one(stateMonad<string>());
export const traversed: Promise<Option<string>> = optionTraverse.traverse(promiseMonad)(Some(1), async (n) => n.toFixed());
export const sequenced: Option<number[]> = sequenceArray(optionMonad)([Some(1)]);
export const chained = optionMonad.flatMap(Some(1), (n) => Some(n.toFixed())).map((s) => s.length);

export const wrongElement: Option<string> = double(optionFunctor, Some(21)); // error: TS2322
export const wrongConstructor: Option<number> = one(promiseMonad); // error: TS2740
export const wrongInstance: Monad<OptionF> = arrayMonad; // error: TS2322
export const wrongError: Either<number, number> = half(4, eitherMonadError<string>()); // error: TS2322
export const wrongMember = optionMonad.map(Some(1), (n) => n.nope); // error: TS2339
`;

/** `line: code` of each error that TypeScript has. */
function errorsOf(source: string): string[] {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (f) => path.resolve(f) === FILE || fileExists(f);
  host.getSourceFile = (f, ...rest) =>
    path.resolve(f) === FILE
      ? ts.createSourceFile(f, source, ts.ScriptTarget.ES2022, true)
      : getSourceFile(f, ...rest);
  const program = ts.createProgram([FILE], options, host);
  return ts.getPreEmitDiagnostics(program).map(({ file, start, code }) => {
    const { line } = file!.getLineAndCharacterOfPosition(start!);
    return `${line + 1}: TS${code}`;
  });
}

describe("fp's instances, for plain TypeScript", () => {
  it("are taken by a function that is generic in the type constructor, and mistakes are errors", () => {
    const wanted = PROGRAM.split("\n").flatMap((line, i) => {
      const code = /\/\/ error: (TS\d+)/.exec(line)?.[1];
      return code ? [`${i + 1}: ${code}`] : [];
    });
    expect(errorsOf(PROGRAM)).toEqual(wanted);
  });
});
