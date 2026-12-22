/**
 * Resource safety of `bracket`/`guarantee`/`Resource` under failure and
 * cancellation, and how the parallel combinators treat both.
 */
import { describe, it, expect } from "vitest";
import { IO, runIO, runIOCancelable, runIOSync } from "./io.js";
import { Resource } from "./resource.js";
import { Semaphore } from "./ref.js";
import { isLeft, isRight, type Either } from "../data/either.js";

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A step that finishes only when told to, so a test controls when it is cancelled. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, step: IO.fromPromise(() => opened) };
}

/** Start `io`; `cancel()` cancels it, `done` resolves with its outcome. */
function start<A>(io: IO<A>) {
  let cancel!: () => void;
  const done = new Promise<Either<Error, A>>((resolve) => {
    cancel = runIOCancelable(io, resolve);
  });
  return { cancel, done };
}

describe("IO.bracket releases when use fails", () => {
  const program = (log: string[]) =>
    IO.bracket(
      IO.delay(() => log.push("acquire")),
      (): IO<never> => {
        throw new Error("use threw");
      },
      () => IO.delay(() => void log.push("release"))
    );

  it("a synchronous throw in use still releases (runIOSync)", () => {
    const log: string[] = [];
    expect(() => runIOSync(program(log))).toThrow("use threw");
    expect(log).toEqual(["acquire", "release"]);
  });

  it("a synchronous throw in use still releases (runIO)", async () => {
    const log: string[] = [];
    await expect(runIO(program(log))).rejects.toThrow("use threw");
    expect(log).toEqual(["acquire", "release"]);
  });
});
