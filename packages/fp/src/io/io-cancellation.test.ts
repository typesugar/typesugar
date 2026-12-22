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

describe("cancelling a bracket", () => {
  const noting = (log: string[], what: string) => IO.delay(() => void log.push(what));

  /** acquire and release each wait on their own gate, so either can be cancelled part-way. */
  const slowBracket = (
    log: string[],
    opening: IO<void>,
    closing: IO<void>,
    use: () => IO<unknown>
  ) =>
    IO.bracket(
      IO.flatMap(noting(log, "opening"), () => IO.tap(opening, () => noting(log, "opened"))),
      () => IO.flatMap(noting(log, "use"), use),
      () =>
        IO.flatMap(noting(log, "closing"), () => IO.flatMap(closing, () => noting(log, "closed")))
    );

  it("during acquire: the acquire finishes, use is skipped, release runs", async () => {
    const log: string[] = [];
    const opening = gate();
    const fiber = start(slowBracket(log, opening.step, IO.sleep(1), () => IO.unit));
    fiber.cancel();
    await wait(5);
    expect(log).toEqual(["opening"]);
    opening.open();
    const result = await fiber.done;
    expect(log).toEqual(["opening", "opened", "closing", "closed"]);
    expect(isLeft(result) && result.left.name).toBe("IOCancelledError");
  });

  it("during use: use stops and release runs to the end", async () => {
    const log: string[] = [];
    const fiber = start(
      slowBracket(log, IO.unit, IO.sleep(1), () =>
        IO.flatMap(IO.sleep(60_000), () => noting(log, "use finished"))
      )
    );
    await wait(1);
    fiber.cancel();
    expect(isLeft(await fiber.done)).toBe(true);
    expect(log).toEqual(["opening", "opened", "use", "closing", "closed"]);
  });

  it("during release: the release finishes, then the program stops", async () => {
    const log: string[] = [];
    const closing = gate();
    const fiber = start(
      IO.flatMap(
        slowBracket(log, IO.unit, closing.step, () => IO.unit),
        () => noting(log, "after")
      )
    );
    await wait(1);
    expect(log.at(-1)).toBe("closing");
    fiber.cancel();
    closing.open();
    expect(isLeft(await fiber.done)).toBe(true);
    expect(log).toEqual(["opening", "opened", "use", "closing", "closed"]);
  });

  it("a second cancel does not interrupt the release the first one started", async () => {
    const log: string[] = [];
    const closing = gate();
    const fiber = start(slowBracket(log, IO.unit, closing.step, () => IO.sleep(60_000)));
    await wait(1);
    fiber.cancel();
    await wait(1);
    fiber.cancel();
    closing.open();
    await fiber.done;
    expect(log).toEqual(["opening", "opened", "use", "closing", "closed"]);
  });

  it("nested, during the inner acquire: both release, inner first", async () => {
    const log: string[] = [];
    const opening = gate();
    const inner = IO.bracket(
      IO.tap(opening.step, () => noting(log, "inner opened")),
      () => noting(log, "inner use"),
      () => IO.flatMap(IO.sleep(1), () => noting(log, "inner closed"))
    );
    const fiber = start(
      IO.bracket(
        noting(log, "outer opened"),
        () => inner,
        () => noting(log, "outer closed")
      )
    );
    fiber.cancel();
    opening.open();
    await fiber.done;
    expect(log).toEqual(["outer opened", "inner opened", "inner closed", "outer closed"]);
  });

  it("nested, a bracket inside an acquire is not interrupted by its own use", async () => {
    const log: string[] = [];
    const step = gate();
    const acquire = IO.bracket(
      noting(log, "lock"),
      () => IO.tap(step.step, () => noting(log, "read")),
      () => noting(log, "unlock")
    );
    const fiber = start(
      IO.bracket(
        acquire,
        () => noting(log, "use"),
        () => noting(log, "release")
      )
    );
    fiber.cancel();
    step.open();
    await fiber.done;
    expect(log).toEqual(["lock", "read", "unlock", "release"]);
  });

  it("guarantee and onError finalizers also run to the end", async () => {
    const log: string[] = [];
    const slow = (what: string) => IO.flatMap(IO.sleep(2), () => noting(log, what));
    const fiber = start(
      IO.guarantee(
        IO.onError(IO.sleep(60_000), () => slow("onError")),
        slow("guarantee")
      )
    );
    fiber.cancel();
    await wait(1);
    fiber.cancel();
    await fiber.done;
    expect(log).toEqual(["onError", "guarantee"]);
  });

  it("a Resource cancelled while the second of two is opening releases both", async () => {
    const log: string[] = [];
    const opening = gate();
    const resource = (name: string, acquire: IO<unknown>) =>
      Resource.make(
        IO.tap(acquire, () => noting(log, `${name} opened`)),
        () => noting(log, `${name} closed`)
      );
    const fiber = start(
      resource("a", IO.unit)
        .product(resource("b", opening.step))
        .use(() => noting(log, "use"))
    );
    fiber.cancel();
    opening.open();
    await fiber.done;
    expect(log).toEqual(["a opened", "b opened", "b closed", "a closed"]);
  });

  it("IO.timeout around a slow open returns on time and still closes it", async () => {
    const log: string[] = [];
    const opening = gate();
    const program = slowBracket(log, opening.step, IO.unit, () => IO.pure(1));
    expect(await runIO(IO.timeout(program, 5))).toBe(null);
    expect(log).toEqual(["opening"]);
    opening.open();
    await wait(5);
    expect(log).toEqual(["opening", "opened", "closing", "closed"]);
  });

  it("Semaphore.withPermit can still be cancelled while it waits for a permit", async () => {
    const sem = await runIO(Semaphore.make(1));
    await runIO(sem.acquire());
    const waiting = start(sem.withPermit(IO.unit));
    await wait(1);
    waiting.cancel();
    const result = await Promise.race([waiting.done, wait(1000).then(() => "still waiting")]);
    expect(result).not.toBe("still waiting");
    await runIO(sem.release());
    await wait(30);
    expect(await runIO(sem.available())).toBe(1);
  });
});
