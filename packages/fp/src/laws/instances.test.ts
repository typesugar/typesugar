/**
 * Every instance the package ships, checked against the package's own laws over
 * all combinations of a few inputs each.
 */
import { describe, it, expect } from "vitest";
import { isDeepStrictEqual } from "node:util";
import {
  type LawSet,
  eqLaws,
  ordLaws,
  monoidLaws,
  applicativeLaws,
  monadLaws,
  monadStackSafetyLaws,
  traverseLaws,
  sequenceLaws,
  foldableLaws,
  alternativeLaws,
} from "./index.js";
import * as I from "../instances.js";
import * as EQ from "../typeclasses/eq.js";
import { monoidArray, monoidString, semigroupSum } from "../typeclasses/semigroup.js";
import { getOrd as validatedOrd } from "../data/validated.js";
import * as fp from "../index.js";

const { Left, Right, Valid, Invalid, List, NEL, Option, Either, RemoteData } = fp;

/** Values for a law's parameters, by name. `f`/`g` are `A -> F<A>` when a law needs that. */
type Inputs = Record<string, readonly unknown[]>;

const product = (lists: (readonly unknown[])[]) =>
  lists.reduce<unknown[][]>((acc, list) => acc.flatMap((a) => list.map((x) => [...a, x])), [[]]);

const parameters = (check: (...args: never[]) => boolean) =>
  /^\(?([^)=]*)\)?\s*=>/
    .exec(check.toString())![1]
    .split(",")
    .map((name) => name.trim());

/** `law (inputs)` for every combination that breaks a law. */
function broken(laws: LawSet, inputs: Inputs): string[] {
  const failures: string[] = [];
  let checks = 0;
  for (const law of laws) {
    const lists = parameters(law.check).map((name) => {
      const list = (monadic.has(law.name) && inputs[`${name}M`]) || inputs[name];
      if (!list) throw new Error(`no inputs for parameter ${name} of ${law.name}`);
      return list;
    });
    for (const args of product(lists)) {
      checks++;
      if (!(law.check as (...a: unknown[]) => boolean)(...args)) {
        failures.push(
          `${law.name} (${args.map((a) => JSON.stringify(a) ?? String(a)).join(", ")})`
        );
      }
    }
  }
  expect(checks).toBeGreaterThan(laws.length);
  return failures;
}
/** The laws whose `f` and `g` return a program. */
const monadic = new Set(["left identity", "associativity"]);

const structural = { equals: (x: unknown, y: unknown) => isDeepStrictEqual(x, y) };
/** Programs are equal when they give the same results. */
const sameRuns = (run: (program: never) => unknown) => ({
  equals: (x: unknown, y: unknown) => isDeepStrictEqual(run(x as never), run(y as never)),
});

const numbers = [0, 1, -2];
const functions = [(n: number) => n + 1, (n: number) => n * 2];

type AnyInstance = { pure: (a: unknown) => unknown };
interface Case {
  instance: AnyInstance;
  values: readonly unknown[];
  arrows?: readonly ((n: number) => unknown)[];
  eq?: { equals: (x: unknown, y: unknown) => boolean };
}
const inputsFor = ({ instance, values, arrows }: Case): Inputs => {
  const lifted = functions.map(instance.pure);
  return { fa: values, a: numbers, f: functions, g: functions, ff: lifted, fab: lifted, fbc: lifted, ...(arrows && { fM: arrows, gM: arrows }) }; // prettier-ignore
};

describe("Monad laws", () => {
  const { State, Reader, Writer, IO } = fp;
  const cases: Record<string, Case> = {
    Option: {
      instance: I.optionMonad,
      values: [null, 0, 1],
      arrows: [(n) => (n > 0 ? n : null), (n) => n * 3],
    },
    Array: {
      instance: I.arrayMonad,
      values: [[], [1], [1, 2, 3]],
      arrows: [(n) => [n, n + 1], () => []],
    },
    Either: {
      instance: I.eitherMonad<string>(),
      values: [Left("e"), Right(0), Right(1)],
      arrows: [(n) => (n > 0 ? Right(n) : Left("not positive")), (n) => Right(n * 3)],
    },
    List: {
      instance: I.listMonad,
      values: [List.of(), List.of(1), List.of(1, 2, 3)],
      arrows: [(n) => List.of(n, n + 1), () => List.of()],
    },
    NonEmptyList: {
      instance: I.nonEmptyListMonad,
      values: [NEL.of(1), NEL.of(1, 2)],
      arrows: [(n) => NEL.of(n, n + 1), (n) => NEL.of(n)],
    },
    IO: {
      instance: I.ioMonad,
      values: [IO.pure(1), IO.raiseError(new Error("e"))],
      arrows: [(n) => IO.pure(n * 3), () => IO.raiseError(new Error("arrow"))],
      eq: sameRuns((io) => fp.runIOSync(IO.attempt(io))),
    },
    State: {
      instance: I.stateMonad<number>(),
      values: [State.pure(1), new State((s: number) => [s, s + 1])],
      arrows: [(n) => new State((s: number) => [n + s, s * 2]), (n) => State.pure(n)],
      eq: sameRuns((s: fp.State<number, unknown>) => [s.run(0), s.run(5)]),
    },
    Reader: {
      instance: I.readerMonad<number>(),
      values: [Reader.pure(1), new Reader((r: number) => r)],
      arrows: [(n) => new Reader((r: number) => n + r), (n) => Reader.pure(n)],
      eq: sameRuns((r: fp.Reader<number, unknown>) => [r.run(0), r.run(5)]),
    },
    Writer: {
      instance: I.writerMonad(monoidArray<string>()),
      values: [new Writer(1, []), new Writer(2, ["two"])],
      arrows: [(n) => new Writer(n + 1, [`saw ${n}`]), (n) => new Writer(n, [])],
    },
  };
  for (const [name, c] of Object.entries(cases)) {
    it(name, () => {
      const laws = monadLaws(c.instance as never, (c.eq ?? structural) as never);
      expect(broken(laws, inputsFor(c))).toEqual([]);
    });
  }

  it("Promise", async () => {
    const { map, flatMap, pure, ap } = I.promiseMonad;
    const f = (n: number) => pure(n + 1);
    expect(await flatMap(pure(1), f)).toBe(await f(1));
    expect(await flatMap(pure(1), pure)).toBe(1);
    expect(
      await ap(
        pure((n: number) => n * 2),
        pure(4)
      )
    ).toBe(await map(pure(4), (n) => n * 2));
  });
});

describe("Applicative", () => {
  const errors = I.validatedApplicative(monoidArray<string>());

  it("Validated satisfies the laws", () => {
    const c: Case = { instance: errors, values: [Valid(1), Invalid(["a"]), Invalid(["b", "c"])] };
    const failing = [Invalid(["f"]), Valid((n: number) => n + 1)];
    const inputs = { ...inputsFor(c), ff: failing, fab: failing, fbc: failing };
    expect(broken(applicativeLaws(errors as never, structural as never), inputs)).toEqual([]);
  });

  it("Validated reports the errors of both sides", () => {
    expect(errors.ap(Invalid(["f"]), Invalid(["a"]))).toEqual({ error: ["f", "a"] });
  });
});

describe("traverseArray and sequenceArray take the package's own instances", () => {
  it("and give the concrete type back", async () => {
    const halves = fp.traverseArray(fp.optionMonad)([2, 4], (n) =>
      n % 2 ? fp.None : fp.Some(n / 2)
    );
    const option: fp.Option<number[]> = halves;
    expect(option).toEqual([1, 2]);

    const io: fp.IO<string[]> = fp.traverseArray(fp.ioMonad)([1, 2], (n) => fp.IO.pure(`#${n}`));
    expect(await fp.runIO(io)).toEqual(["#1", "#2"]);

    const checked: fp.Validated<string[], number[]> = fp.sequenceArray(
      fp.validatedApplicative(monoidArray<string>())
    )([
      Invalid<string[], number>(["a"]),
      Valid<string[], number>(1),
      Invalid<string[], number>(["b"]),
    ]);
    expect(checked).toEqual({ error: ["a", "b"] });

    const counted: fp.State<number, number[]> = fp.traverseArray(fp.stateMonad<number>())(
      [10, 20],
      (n) => new fp.State((s: number): [number, number] => [n + s, s + 1])
    );
    expect(counted.run(0)).toEqual([[10, 21], 2]);
  });
});

describe("Traverse, Foldable and Alternative laws", () => {
  const cases: Record<string, [instance: unknown, values: readonly unknown[]]> = {
    Option: [I.optionTraverse, [null, 1]],
    Array: [I.arrayTraverse, [[], [1], [1, 2, 3]]],
    Either: [I.eitherTraverse<string>(), [Left("e"), Right(1)]],
  };
  for (const [name, [instance, fa]] of Object.entries(cases)) {
    it(`Traverse and Foldable: ${name}`, () => {
      const inputs = { fa, f: functions, g: functions };
      expect(broken(traverseLaws(instance as never, structural as never), inputs)).toEqual([]);
      const folds = foldableLaws(instance as never, monoidString, structural as never, String);
      expect(broken(folds, inputs)).toEqual([]);
    });
  }

  it("sequence, into Option and IO", () => {
    const { IO } = fp;
    const options = { fga: [[], [1, 2], [1, null]], f: functions };
    const intoOption = sequenceLaws(I.arrayTraverse as never, I.optionMonad as never, structural);
    expect(broken(intoOption, options)).toEqual([]);

    const programs = { fga: [[IO.pure(1), IO.pure(2)], [IO.raiseError(new Error("e"))]], f: functions }; // prettier-ignore
    const eq = sameRuns((io) => fp.runIOSync(IO.attempt(io)));
    const intoIO = sequenceLaws(I.arrayTraverse as never, I.ioMonad as never, eq);
    expect(broken(intoIO, programs)).toEqual([]);
  });

  it("Alternative: Array", () => {
    const some = [[], [1], [2, 3]];
    const fs = [[], functions];
    const laws = alternativeLaws(I.arrayAlternative as never, structural as never);
    const inputs = inputsFor({ instance: I.arrayMonad, values: some });
    const combined = laws.filter((l) => !/absorption|distributivity/.test(l.name));
    const c = { ...inputs, x: some, y: some, z: some, fM: [(n: number) => [n, n]], gM: [() => []] };
    expect(broken(combined, c)).toEqual([]);
    const rest = laws.filter((l) => !combined.includes(l));
    expect(rest.length).toBeGreaterThan(0);
    expect(broken(rest, { a: some, f: fs, g: fs })).toEqual([]);
  });
});

describe("the laws reject", () => {
  const names = (failures: string[]) => [...new Set(failures.map((f) => f.split(" (")[0]))];

  it("a Monad whose ap runs its arguments in the other order", () => {
    const { flatMap, map } = I.arrayMonad;
    const instance = {
      ...I.arrayMonad,
      ap: <A, B>(fab: ((a: A) => B)[], fa: A[]) => flatMap(fa, (a) => map(fab, (f) => f(a))),
    };
    const inputs = { ...inputsFor({ instance, values: [[1, 2]] }), fab: [functions], fM: [(n: number) => [n]], gM: [(n: number) => [n]] }; // prettier-ignore
    const failures = broken(monadLaws(instance as never, structural as never), inputs);
    expect(names(failures)).toEqual(["ap via flatMap"]);
  });

  it("a Traverse whose map and traverse disagree", () => {
    const dropsFirst = {
      ...I.arrayTraverse,
      map: <A, B>(fa: A[], f: (a: A) => B) => fa.slice(1).map(f),
    };
    const laws = sequenceLaws(dropsFirst as never, I.optionMonad as never, structural);
    expect(broken(laws, { fga: [[1, 2]], f: functions })).not.toEqual([]);
  });

  it("a Monad that overflows the stack when a program recurses through flatMap", () => {
    const run = sameRuns((io) => fp.runIOSync(io));
    const inputs = { a: [1, 2] };
    expect(broken(monadStackSafetyLaws(I.ioMonad as never, run, 100_000), inputs)).toEqual([]);
    const option = monadStackSafetyLaws(I.optionMonad as never, structural, 100_000);
    expect(broken(option, inputs)).toHaveLength(2);
  });
});

describe("Eq and Ord laws", () => {
  const floats = [NaN, -0, 0, 1, Infinity, -Infinity];
  const { ordNumber, ordString } = EQ;
  const cases: Record<string, [ord: unknown, values: readonly unknown[]]> = {
    number: [ordNumber, floats],
    string: [ordString, ["", "a", "b"]],
    boolean: [EQ.ordBoolean, [true, false]],
    reverse: [EQ.reverse(ordNumber), floats],
    tuple: [EQ.ordTuple(ordNumber, ordString), [[1, "a"], [1, "b"], [NaN, "a"]]], // prettier-ignore
    Date: [EQ.ordDate, [new Date(0), new Date(1), new Date(NaN), new Date(NaN)]],
    array: [EQ.ordArray(ordNumber), [[], [1], [1, 2], [NaN]]],
    Option: [Option.getOrd(ordNumber), [null, ...floats]],
    Either: [Either.getOrd(ordString, ordNumber), [Left("a"), Left("b"), ...floats.map((n) => Right(n))]], // prettier-ignore
    List: [List.getOrd(ordNumber), [List.of(), List.of(1), List.of(1, 2), List.of(NaN)]],
    NonEmptyList: [NEL.getOrd(ordNumber), [NEL.of(1), NEL.of(1, 2), NEL.of(NaN)]],
    Validated: [validatedOrd(ordString, ordNumber), [Invalid("a"), Valid(1), Valid(NaN)]],
    RemoteData: [
      RemoteData.getOrd(ordString, ordNumber),
      [
        fp.RemoteNotAsked(),
        fp.RemoteLoading(),
        fp.RemoteFailure("e"),
        fp.RemoteSuccess(1),
        fp.RemoteSuccess(NaN),
      ],
    ],
  };
  for (const [name, [ord, values]] of Object.entries(cases)) {
    it(name, () => {
      const inputs = { x: values, y: values, z: values };
      expect(broken(eqLaws(ord as never), inputs)).toEqual([]);
      expect(broken(ordLaws(ord as never), inputs)).toEqual([]);
    });
  }
});

describe("Monoid laws", () => {
  const cases: Record<string, [monoid: unknown, values: readonly unknown[]]> = {
    "Option, combining values": [Option.getMonoid(semigroupSum), [null, 1, 2]],
    "Option, first": [Option.getFirstMonoid(), [null, 1, 2]],
    "Option, last": [Option.getLastMonoid(), [null, 1, 2]],
    List: [List.getMonoid(), [List.of(), List.of(1), List.of(2, 3)]],
    Array: [monoidArray(), [[], [1], [2, 3]]],
  };
  for (const [name, [monoid, values]] of Object.entries(cases)) {
    it(name, () => {
      const inputs = { x: values, y: values, z: values };
      expect(broken(monoidLaws(monoid as never, structural as never), inputs)).toEqual([]);
    });
  }
});
