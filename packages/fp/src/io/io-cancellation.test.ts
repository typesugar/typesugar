/**
 * Resource safety of `bracket`/`guarantee`/`Resource` under failure and
 * cancellation, and how the parallel combinators treat both.
 */
import { describe, it, expect } from "vitest";
import { IO, runIO, runIOCancelable, runIOSync } from "./io.js";
import { Resource, ResourcePool } from "./resource.js";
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

  describe("ResourcePool.borrow, while it waits for a resource", () => {
    /** A pool of one, already borrowed; `giveBack` returns the resource. */
    async function emptyPool() {
      const pool = new ResourcePool(IO.pure("db"), () => IO.unit, 1);
      const held = gate();
      const holder = start(pool.borrow().use(() => held.step));
      await wait(1);
      const giveBack = async () => {
        held.open();
        await holder.done;
      };
      return { pool, giveBack };
    }

    it("can be cancelled, and is not handed the next one", async () => {
      const { pool, giveBack } = await emptyPool();
      const log: string[] = [];
      const waiting = start(
        IO.guarantee(
          pool.borrow().use(() => noting(log, "used")),
          noting(log, "finalized")
        )
      );
      waiting.cancel();
      const result = await Promise.race([waiting.done, wait(1000).then(() => "still waiting")]);
      expect(result).not.toBe("still waiting");
      expect(log).toEqual(["finalized"]);
      await giveBack();
      expect(await runIO(pool.borrow().use((db) => IO.pure(db)))).toBe("db");
    });

    it("gives back a resource that arrived together with the cancel", async () => {
      const step = gate();
      const pool = new ResourcePool(IO.pure("db"), () => IO.unit, 1);
      let cancelWaiting!: () => void;
      const holder = start(
        IO.guarantee(
          pool.borrow().use(() => step.step),
          // Runs in the same turn as the return, before the waiting program resumes.
          IO.delay(() => cancelWaiting())
        )
      );
      await wait(1);
      const waiting = start(pool.borrow().use(() => IO.unit));
      cancelWaiting = waiting.cancel;
      step.open();
      await holder.done;
      expect(isLeft(await waiting.done)).toBe(true);
      const next = start(pool.borrow().use((db) => IO.pure(db)));
      expect(await Promise.race([next.done, wait(1000)])).toEqual({ right: "db" });
    });
  });
});

describe("a cancelled program cannot continue", () => {
  it("when a finalizer fails, handlers further out do not see the failure", async () => {
    const log: string[] = [];
    const failing = IO.guarantee(IO.sleep(60_000), IO.raiseError(new Error("close failed")));
    const program = IO.flatMap(
      IO.handleError(
        IO.flatMap(IO.attempt(failing), () => IO.delay(() => void log.push("attempt recovered"))),
        () => IO.delay(() => void log.push("handleError recovered"))
      ),
      () => IO.delay(() => void log.push("continued"))
    );
    const fiber = start(program);
    fiber.cancel();
    const result = await fiber.done;
    expect(log).toEqual([]);
    expect(isLeft(result) && result.left).toMatchObject({
      name: "IOCancelledError",
      cause: { message: "close failed" },
    });
  });

  it("the same for a failing bracket release and onError action", async () => {
    const boom = () => IO.raiseError<void>(new Error("clean-up failed"));
    for (const inner of [
      IO.bracket(IO.unit, () => IO.sleep(60_000), boom),
      IO.onError(IO.sleep(60_000), boom),
      IO.bracket(
        IO.unit,
        () => IO.sleep(60_000),
        () => {
          throw new Error("clean-up failed");
        }
      ),
    ]) {
      let recovered = false;
      const fiber = start(IO.handleError(inner, () => IO.delay(() => void (recovered = true))));
      fiber.cancel();
      expect(isLeft(await fiber.done)).toBe(true);
      expect(recovered).toBe(false);
    }
  });

  it("when the acquire fails, handlers further out do not see that either", async () => {
    let handled = false;
    const opening = gate();
    const connect = IO.flatMap(opening.step, () => IO.raiseError<void>(new Error("refused")));
    const fiber = start(
      IO.handleError(
        IO.bracket(
          connect,
          () => IO.unit,
          () => IO.unit
        ),
        () => {
          handled = true;
          return IO.unit;
        }
      )
    );
    fiber.cancel();
    opening.open();
    const result = await fiber.done;
    expect(handled).toBe(false);
    expect(isLeft(result) && result.left).toMatchObject({
      name: "IOCancelledError",
      cause: { message: "refused" },
    });
  });

  it("a race loser whose result had already arrived runs nothing more", async () => {
    const log: string[] = [];
    let finishA!: () => void;
    let finishB!: () => void;
    const a = IO.async<string>((cb) => void (finishA = () => cb({ right: "a" })));
    const b = IO.async<string>((cb) => void (finishB = () => cb({ right: "b" })));
    const racing = runIO(
      IO.race(
        a,
        IO.tap(b, () => IO.delay(() => log.push("loser ran")))
      )
    );
    // Both results arrive in the same turn, before either program resumes.
    finishA();
    finishB();
    expect(await racing).toEqual({ left: "a" });
    await wait(1);
    expect(log).toEqual([]);
  });

  it("a race loser that fails after the race is settled is ignored", async () => {
    const late = IO.flatMap(
      IO.fromPromise(() => wait(3).then(() => Promise.reject(new Error("late")))),
      () => IO.unit
    );
    expect(await runIO(IO.race(IO.sleep(1), late))).toEqual({ left: undefined });
    await wait(5); // vitest fails the run on an unhandled rejection
  });
});

describe("both, parTraverse and parSequence", () => {
  const parallel: Record<string, (io: () => IO<unknown>) => IO<unknown>> = {
    both: (io) => IO.both(io(), io()),
    parTraverse: (io) => IO.parTraverse([1, 2], io),
    parSequence: (io) => IO.parSequence([io(), io()]),
  };

  for (const [name, run] of Object.entries(parallel)) {
    it(`${name}: a timeout stops every branch and runs its finalizers`, async () => {
      const log: string[] = [];
      const branch = () =>
        IO.guarantee(
          IO.tap(IO.sleep(20), () => IO.delay(() => log.push("ran"))),
          IO.delay(() => void log.push("finalized"))
        );
      expect(await runIO(IO.timeout(run(branch), 2))).toBe(null);
      await wait(30);
      expect(log).toEqual(["finalized", "finalized"]);
    });
  }

  for (const [name, run] of Object.entries({
    ...parallel,
    race: (io: () => IO<unknown>) => IO.race(io(), io()),
  })) {
    it(`${name}: a resource the branches share is closed after their finalizers`, async () => {
      const log: string[] = [];
      const note = (what: string) => IO.delay(() => void log.push(what));
      const branch = () =>
        IO.bracket(
          IO.unit,
          () => IO.sleep(60_000),
          () => IO.flatMap(IO.sleep(2), () => note("rolled back"))
        );
      const fiber = start(
        IO.bracket(
          IO.unit,
          () => run(branch),
          () => note("connection closed")
        )
      );
      fiber.cancel();
      await fiber.done;
      expect(log).toEqual(["rolled back", "rolled back", "connection closed"]);
    });
  }

  it("fail with the first error; the other branches still finish", async () => {
    const log: string[] = [];
    const slow = IO.tap(IO.sleep(5), () => IO.delay(() => log.push("finished")));
    await expect(runIO(IO.both(IO.raiseError(new Error("first")), slow))).rejects.toThrow("first");
    await wait(15);
    expect(log).toEqual(["finished"]);
  });

  for (const [name, run] of Object.entries({
    ...parallel,
    race: (io: () => IO<unknown>) => IO.race(io(), io()),
  })) {
    it(`${name}: a cancel from a branch that is starting reaches every branch`, async () => {
      const log: string[] = [];
      let cancel = () => {};
      const branch = () =>
        IO.guarantee(
          IO.flatMap(
            IO.delay(() => cancel()),
            () => IO.tap(IO.sleep(5), () => IO.delay(() => log.push("ran on")))
          ),
          IO.delay(() => void log.push("finalized"))
        );
      const fiber = start(
        IO.guarantee(
          IO.flatMap(IO.sleep(0), () => run(branch)),
          IO.delay(() => void log.push("outer finalized"))
        )
      );
      cancel = fiber.cancel;
      await fiber.done;
      await wait(10);
      expect(log).toEqual(["finalized", "finalized", "outer finalized"]);
    });
  }

  it("the error of a branch's failed finalizer is the cancel's cause", async () => {
    const failing = IO.guarantee(IO.sleep(60_000), IO.raiseError(new Error("rollback failed")));
    const fiber = start(IO.both(IO.sleep(60_000), failing));
    fiber.cancel();
    const result = await fiber.done;
    expect(isLeft(result) && result.left).toMatchObject({ cause: { message: "rollback failed" } });
  });

  it("resume on a later turn even when every branch is synchronous", async () => {
    const log: string[] = [];
    const done = runIO(
      IO.map(IO.both(IO.unit, IO.unit), () => {
        log.push("after both");
      })
    );
    log.push("caller");
    await done;
    expect(log).toEqual(["caller", "after both"]);
  });

  it("parTraverse: a function that throws fails the whole and cancels what started", async () => {
    const log: string[] = [];
    const program = IO.parTraverse([1, 2], (n) => {
      if (n === 2) throw new Error("no program for 2");
      return IO.guarantee(
        IO.tap(IO.sleep(5), () => IO.delay(() => log.push("ran on"))),
        IO.delay(() => void log.push("finalized"))
      );
    });
    await expect(runIO(program)).rejects.toThrow("no program for 2");
    await wait(10);
    expect(log).toEqual(["finalized"]);
  });

  it("parTraverse: the function's error wins over that of a program already started", async () => {
    const log: string[] = [];
    const slowFinalizer = IO.guarantee(
      IO.never,
      IO.tap(IO.sleep(5), () => IO.delay(() => void log.push("finalized")))
    );
    const program = IO.parTraverse([1, 2, 3], (n) => {
      if (n === 3) throw new Error("no program for 3");
      return n === 1 ? IO.raiseError(new Error("branch 1")) : slowFinalizer;
    });
    await expect(runIO(program as IO<never[]>)).rejects.toThrow("no program for 3");
    await wait(10);
    expect(log).toEqual(["finalized"]);
  });

  it("parTraverse: the function's error doesn't wait for a program that can't be cancelled", async () => {
    const stuck = IO.bracket(
      IO.never,
      () => IO.unit,
      () => IO.unit
    );
    const program = IO.parTraverse([1, 2], (n) => {
      if (n === 2) throw new Error("no program for 2");
      return stuck;
    });
    await expect(runIO(program)).rejects.toThrow("no program for 2");
  });

  it("wait for a result that is a promise", async () => {
    const late = IO.delay(() => Promise.resolve(1));
    expect(await runIO(IO.both(late, IO.pure(2)))).toEqual([1, 2]);
    const failing = IO.delay(() => Promise.reject(new Error("late")));
    await expect(runIO(IO.parSequence([failing, late]))).rejects.toThrow("late");
  });

  it("parTraverse visits only the elements the array had at the start", async () => {
    const queue = [1, 2];
    const visit = (n: number) => {
      if (queue.length < 8) queue.push(n);
      return IO.pure(n);
    };
    expect(await runIO(IO.parTraverse(queue, visit))).toEqual([1, 2]);
  });

  it("parTraverse starts each program before it asks for the next", async () => {
    const cache = new Set<string>();
    const look = (key: string) =>
      cache.has(key)
        ? IO.pure("hit")
        : IO.as(
            IO.delay(() => cache.add(key)),
            "miss"
          );
    expect(await runIO(IO.parTraverse(["a", "a"], look))).toEqual(["miss", "hit"]);
  });

  it("parTraverse skips the holes of a sparse array", async () => {
    const sparse: number[] = [];
    sparse[1] = 1;
    expect(await runIO(IO.parTraverse(sparse, (n) => IO.pure(n)))).toEqual([undefined, 1]);
  });

  it("parTraverse passes only the element, keeps order, and accepts no elements", async () => {
    const delays = [6, 1, 3];
    const seen: unknown[][] = [];
    const out = await runIO(
      IO.parTraverse(delays, (...args: unknown[]) => {
        seen.push(args);
        return IO.as(IO.sleep(args[0] as number), args[0]);
      })
    );
    expect(out).toEqual(delays);
    expect(seen).toEqual([[6], [1], [3]]);
    expect(await runIO(IO.parTraverse([], () => IO.unit))).toEqual([]);
  });
});

describe("IO.timeoutTo", () => {
  const nullAfter = (ms: number) => IO.as(IO.sleep(ms), null);

  it("tells a null result from a timeout, which IO.timeout cannot", async () => {
    expect(await runIO(IO.timeout(nullAfter(0), 1000))).toBe(null);
    expect(await runIO(IO.timeout(nullAfter(1000), 1))).toBe(null);

    const late = IO.pure("timed out" as const);
    expect(await runIO(IO.timeoutTo(nullAfter(0), 1000, late))).toBe(null);
    expect(await runIO(IO.timeoutTo(nullAfter(1000), 1, late))).toBe("timed out");
  });

  it("fails when the program fails, or when the fallback does", async () => {
    const boom = (m: string) => IO.raiseError<number>(new Error(m));
    await expect(runIO(IO.timeoutTo(boom("program"), 10, IO.pure(1)))).rejects.toThrow("program");
    const slow = IO.as(IO.sleep(1000), 1);
    await expect(runIO(IO.timeoutTo(slow, 1, boom("too slow")))).rejects.toThrow("too slow");
  });
});
