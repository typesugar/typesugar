/**
 * Data-type regression tests (deep-review findings #4, #13, #22, #25).
 */
import { describe, it, expect } from "vitest";
import { List, toArray, Nil } from "./list.js";
import { NEL, type NonEmptyList } from "./nonempty-list.js";
import { Some, None, isSome, type Option } from "./option.js";
import { Left, Right, isLeft, isRight, fold as eitherFold, type Either } from "./either.js";
import { State, traverse as stateTraverse, whileM, untilM } from "./state.js";
import { Reader, traverse as readerTraverse, replicateA as readerReplicateA } from "./reader.js";
import { Writer, combineAll as writerCombineAll, traverse as writerTraverse } from "./writer.js";
import {
  Valid,
  Invalid,
  isValid,
  isInvalid,
  traverse as validatedTraverse,
  type Validated,
} from "./validated.js";
import {
  Failure,
  Success,
  isFailure,
  isSuccess,
  traverse as rdTraverse,
  type RemoteData,
} from "./remote-data.js";
import {
  combineAll,
  combineAllMonoid,
  monoidArray,
  semigroupString,
} from "../typeclasses/semigroup.js";
import type { Apply, IdF } from "../hkt.js";
import * as fp from "../index.js";

describe("List / NEL: Nil inside Option (#4)", () => {
  it("tail of a one-element list is Nil, not 'no tail'", () => {
    const t = List.tail(List.of(1));
    expect(t).toBe(Nil);
    expect(List.tail(Nil)).toBeUndefined();
  });

  it("init of a one-element list is Nil, not 'no init'", () => {
    expect(List.init(List.of(1))).toBe(Nil);
    expect(List.init(Nil)).toBeUndefined();
  });

  it("traverse of the empty list succeeds", () => {
    const r = List.traverse(Nil, (x: number) => Some(x));
    expect(r).not.toBeUndefined();
    expect(r).toBe(Nil);
  });

  it("traverse returns undefined on failure", () => {
    expect(List.traverse(List.of(1, 2), (x) => (x === 2 ? None : Some(x)))).toBeUndefined();
    expect(toArray(List.traverse(List.of(1, 2), (x) => Some(x * 10))!)).toEqual([10, 20]);
  });

  it("NEL.traverse of a singleton succeeds", () => {
    const r = NEL.traverse(NEL.of(1), (x: number) => Some(x + 1));
    expect(isSome(r)).toBe(true);
    expect(NEL.toArray(r as unknown as NonEmptyList<number>)).toEqual([2]);
  });

  it("NEL.traverse still fails when an element fails", () => {
    expect(NEL.traverse(NEL.of(1, 2), (x) => (x === 2 ? None : Some(x)))).toBe(None);
  });
});

describe("NEL with null elements (#25)", () => {
  it("last returns a null last element, not the head", () => {
    expect(NEL.last(NEL.of<number | null>(1, null))).toBeNull();
  });
});

describe("stack safety at 20k (#13)", () => {
  const xs = Array.from({ length: 20000 }, (_, i) => i);

  it("State.traverse", () => {
    const [out, s] = stateTraverse(xs, (x) => new State<number, number>((n) => [x, n + 1])).run(0);
    expect(out.length).toBe(20000);
    expect(s).toBe(20000);
  });

  it("State whileM / untilM", () => {
    const cond = new State<number, boolean>((n) => [n < 20000, n]);
    const body = new State<number, void>((n) => [undefined, n + 1]);
    expect(whileM(cond, body).runS(0)).toBe(20000);
    const done = new State<number, boolean>((n) => [n >= 20000, n]);
    expect(untilM(body, done).runS(0)).toBe(20000);
  });

  it("Reader.traverse / replicateA", () => {
    expect(readerTraverse(xs, (x) => new Reader<number, number>((r) => x + r)).run(1)[19999]).toBe(
      20000
    );
    expect(readerReplicateA(20000, new Reader<number, number>((r) => r)).run(3).length).toBe(20000);
  });

  it("NEL.reduceRight", () => {
    const nel = NEL.unsafeFromArray(xs.map(String));
    expect(NEL.reduceRight(nel, (a, b) => (a.length > b.length ? a : b))).toBe("19999");
  });

  it("NEL.reduceRight order is right-associative", () => {
    expect(NEL.reduceRight(NEL.of("a", "b", "c"), (a, b) => `(${a}${b})`)).toBe("(a(bc))");
  });
});

describe("linear traverse (#22)", () => {
  const xs = Array.from({ length: 50000 }, (_, i) => i);
  const fast = (f: () => unknown) => {
    const t = Date.now();
    f();
    expect(Date.now() - t).toBeLessThan(1500);
  };
  const sumMonoid = { empty: () => 0, combine: (a: number, b: number) => a + b };
  const strSemi = { combine: (a: string, b: string) => a + b };

  it("Writer.traverse", () =>
    fast(() => {
      const [out, log] = writerTraverse(xs, (x) => new Writer(x, 1), sumMonoid).run();
      expect(out.length).toBe(50000);
      expect(log).toBe(50000);
    }));
  it("Validated.traverse", () =>
    fast(() => {
      const r = validatedTraverse(xs, (x) => Valid(x), strSemi) as { value?: number[] };
      expect(JSON.stringify(r).length).toBeGreaterThan(0);
    }));
  it("RemoteData.traverse", () =>
    fast(() => {
      const r = rdTraverse(xs, (x) => Success(x));
      expect(JSON.stringify(r).length).toBeGreaterThan(0);
    }));
  it("NEL.init", () =>
    fast(() => {
      expect(toArray(NEL.init(NEL.unsafeFromArray(xs))).length).toBe(49999);
    }));
  it("traversing twice gives independent results", () => {
    const a = validatedTraverse([1, 2], (x) => Valid(x), strSemi);
    const b = validatedTraverse([1, 2], (x) => Valid(x), strSemi);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });
});

describe("the package root exports each data type's functions as a namespace", () => {
  it("next to the type of the same name", () => {
    const option: fp.Option<number> = fp.Option.map(fp.Some(2), (n: number) => n + 1);
    const either: fp.Either<string, number> = fp.Either.map(
      fp.Right<string, number>(2),
      (n) => n + 1
    );
    const list: fp.List<number> = fp.List.map(fp.List.of(1, 2), (n) => n + 1);
    const nel: fp.NonEmptyList<number> = fp.NEL.of(1, 2);
    const remote: fp.RemoteData<string, number> = fp.RemoteData.map(
      fp.RemoteSuccess<string, number>(2),
      (n) => n + 1
    );
    const log: fp.LogWriter<void> = fp.LogWriter.log("started");

    expect(option).toBe(3);
    expect(either).toEqual({ right: 3 });
    expect(fp.List.toArray(list)).toEqual([2, 3]);
    expect(fp.NEL.toArray(nel)).toEqual([1, 2]);
    expect(remote).toEqual({ value: 3 });
    expect(log.run()[1]).toEqual(["started"]);
  });
});

describe("List.exists", () => {
  it("finds a matching element that is null", () => {
    const list = List.of<number | null>(1, null);
    expect(List.exists(list, (a) => a === null)).toBe(true);
    expect(List.exists(list, (a) => a === 2)).toBe(false);
  });
});

describe("a variant that carries the other fields as undefined, which the types allow", () => {
  it("Either: a Left with `right: undefined` is a Left", () => {
    const e: Either<string, number> = { left: "e", right: undefined };
    expect([isLeft(e), isRight(e)]).toEqual([true, false]);
    expect(
      eitherFold(
        e,
        (l) => `left ${l}`,
        (r) => `right ${r}`
      )
    ).toBe("left e");
    const r: Either<string, number> = { right: 1, left: undefined };
    expect([isLeft(r), isRight(r)]).toEqual([false, true]);
  });

  it("Validated: an Invalid with `value: undefined` is Invalid", () => {
    const v: Validated<string, number> = { error: "e", value: undefined };
    expect([isValid(v), isInvalid(v)]).toEqual([false, true]);
  });

  it("RemoteData: the variant with a value or an error is the one", () => {
    const failure: RemoteData<string, number> = { error: "e", value: undefined };
    expect([isFailure(failure), isSuccess(failure)]).toEqual([true, false]);
    const success: RemoteData<string, number> = { value: 1, error: undefined };
    expect([isFailure(success), isSuccess(success)]).toEqual([false, true]);
    const loading: RemoteData<string, number> = {
      _tag: "Loading",
      error: undefined,
      value: undefined,
    };
    expect([isFailure(loading), isSuccess(loading)]).toEqual([false, false]);
  });

  it("a constructor called with undefined still gives its own variant", () => {
    expect([isRight(Right(undefined)), isLeft(Left(undefined))]).toEqual([true, true]);
    expect([isValid(Valid(undefined)), isInvalid(Invalid(undefined))]).toEqual([true, true]);
    expect([isSuccess(Success(undefined)), isFailure(Failure(undefined))]).toEqual([true, true]);
    expect([isSuccess(Failure(undefined)), isFailure(Success(undefined))]).toEqual([false, false]);
  });
});

// Combining one at a time copies the left operand each step: n * n / 2 elements for
// n logs of one. The test counts the elements copied instead of timing the run.
describe("accumulating n logs or errors copies each element a constant number of times", () => {
  const n = 1000;
  const items = Array.from({ length: n }, (_, i) => i);
  const logs = items.map((i) => [i]);
  const logMonoid = monoidArray<number>();

  /** How many array elements `run` iterates over, copies by spread included. */
  function elementsIterated(run: () => void): number {
    const original = Array.prototype[Symbol.iterator];
    let count = 0;
    Array.prototype[Symbol.iterator] = function <T>(this: T[]) {
      const iterator = original.call(this) as ArrayIterator<T>;
      const next = iterator.next.bind(iterator);
      iterator.next = () => (count++, next());
      return iterator;
    } as typeof original;
    try {
      run();
    } finally {
      Array.prototype[Symbol.iterator] = original;
    }
    return count;
  }

  const cases: Record<string, () => number[]> = {
    "Validated.traverse": () => {
      const r = validatedTraverse(logs, (e) => Invalid<number[], never>(e), logMonoid);
      return isInvalid(r) ? (r.error as number[]) : [];
    },
    "Writer.traverse": () => writerTraverse(logs, (e) => new Writer(0, e), logMonoid).run()[1],
    "Writer.combineAll": () =>
      writerCombineAll(
        logs.map((e) => new Writer(e, e)),
        logMonoid,
        logMonoid
      ).run()[0],
    combineAll: () => combineAll(logMonoid)(logs)!,
    combineAllMonoid: () => combineAllMonoid(logMonoid)(logs),
  };
  for (const [name, run] of Object.entries(cases)) {
    it(name, () => {
      let result: number[] = [];
      const count = elementsIterated(() => (result = run()));
      expect(result).toEqual(items);
      expect(count).toBeLessThan(20 * n);
    });
  }

  it("List and NonEmptyList logs, which share their tail", () => {
    // Plain cells can't be counted, so this is timed: about 20 ms, against over
    // ten seconds when combining from the left copies 200 million cells of each.
    const size = 20_000;
    const lists = Array.from({ length: size }, (_, i) => List.of(i));
    const nels = Array.from({ length: size }, (_, i) => NEL.of(i));
    const start = performance.now();
    const list = combineAll(List.getSemigroup<number>())(lists)!;
    const nel = combineAll(NEL.getSemigroup<number>())(nels)!;
    expect(performance.now() - start).toBeLessThan(2000);
    expect([List.length(list), NEL.length(nel)]).toEqual([size, size]);
  });

  it("combineAllMonoid skips holes, as reduce does", () => {
    const sparse: number[][] = [];
    sparse[0] = [1];
    sparse[2] = [2];
    expect(combineAllMonoid(logMonoid)(sparse)).toEqual([1, 2]);
    expect(combineAll(logMonoid)(sparse)).toEqual([1, 2]);
  });

  it("keeps the order, and any other combine function", () => {
    expect(combineAll(semigroupString)(["a", "b", "c"])).toBe("abc");
    const minus = { combine: (a: number, b: number) => a - b };
    expect(combineAll(minus)([10, 3, 2])).toBe(5);
    const deduped = {
      ...logMonoid,
      combine: (a: number[], b: number[]) => [...new Set([...a, ...b])],
    };
    expect(combineAllMonoid(deduped)([[1], [1, 2], [2]])).toEqual([1, 2]);
  });
});

it("IdF stands for the exported Id class", () => {
  const boxed: Apply<IdF, number> = new fp.Id(1);
  expect(boxed.value).toBe(1);
});

describe("Option", () => {
  it("toEither gives the package's own Either", () => {
    expect(fp.Option.toEither(Some(5), () => "none")).toEqual(Right(5));
    expect(fp.Option.toEither(None, () => "none")).toEqual(Left("none"));
  });

  it("filter narrows with a type guard", () => {
    const mixed: Option<string | number> = Some<string | number>("ab");
    const text: Option<string> = fp.Option.filter(mixed, (x) => typeof x === "string");
    expect(text).toBe("ab");
  });
});
