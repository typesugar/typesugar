/**
 * Algebraic law tests for standard typeclass instances.
 *
 * PEP-039 Wave 5 — verifies that the bundled instances of Eq, Ord, Semigroup,
 * and Monoid satisfy their documented laws for primitive types.
 */

import { describe, it, expect } from "vitest";
import {
  // Eq
  eqNumber,
  eqString,
  eqUint8Array,
  eqBoolean,
  eqArray,
  eqBy,
  eqDate,
  eqStrict,
  eqSet,
  eqMap,
  eqRecord,
  // Hash
  hashArray,
  hashBy,
  hashDate,
  hashNumber,
  hashString,
  hashUint8Array,
  hashSet,
  hashMap,
  hashRecord,
  type Eq,
  type Hash,
  debugDate,
  showDate,
  integralNumber,
  ordDate,
  // Ord
  ordNumber,
  ordString,
  ordBoolean,
  ordArray,
  // Semigroup
  semigroupNumber,
  semigroupString,
  semigroupBigInt,
  semigroupArray,
  // Monoid
  monoidNumber,
  monoidString,
  monoidBigInt,
  monoidArray,
} from "../src/typeclasses/index.js";
import { ordRange } from "../src/data/range.js";
import { flatMapArray } from "../src/typeclasses/flatmap-instances.js";
import { parCombineArray, parCombineIterable } from "../src/typeclasses/par-combine-instances.js";
import { arrayMap } from "../src/specialize/index.js";

describe("Eq laws", () => {
  describe("eqNumber", () => {
    it("reflexivity: equals(x, x) === true", () => {
      for (const x of [0, 1, -1, 42, 3.14, Number.MAX_SAFE_INTEGER]) {
        expect(eqNumber.equals(x, x)).toBe(true);
      }
    });

    it("symmetry: equals(x, y) === equals(y, x)", () => {
      const pairs: [number, number][] = [
        [1, 1],
        [1, 2],
        [3.14, 2.71],
        [0, -0],
      ];
      for (const [x, y] of pairs) {
        expect(eqNumber.equals(x, y)).toBe(eqNumber.equals(y, x));
      }
    });

    it("transitivity: equals(x, y) && equals(y, z) => equals(x, z)", () => {
      const x = 42;
      const y = 42;
      const z = 42;
      expect(eqNumber.equals(x, y)).toBe(true);
      expect(eqNumber.equals(y, z)).toBe(true);
      expect(eqNumber.equals(x, z)).toBe(true);
    });

    it("notEquals is the negation of equals", () => {
      expect(eqNumber.notEquals(1, 1)).toBe(false);
      expect(eqNumber.notEquals(1, 2)).toBe(true);
    });
  });

  describe("eqString", () => {
    it("reflexivity", () => {
      for (const x of ["", "hello", "world", "a"]) {
        expect(eqString.equals(x, x)).toBe(true);
      }
    });

    it("symmetry", () => {
      const pairs: [string, string][] = [
        ["a", "a"],
        ["a", "b"],
        ["hello", "hello"],
        ["", "x"],
      ];
      for (const [x, y] of pairs) {
        expect(eqString.equals(x, y)).toBe(eqString.equals(y, x));
      }
    });

    it("transitivity", () => {
      const x = "hello";
      const y = "hello";
      const z = "hello";
      expect(eqString.equals(x, y) && eqString.equals(y, z)).toBe(true);
      expect(eqString.equals(x, z)).toBe(true);
    });
  });

  describe("eqBoolean", () => {
    it("reflexivity", () => {
      expect(eqBoolean.equals(true, true)).toBe(true);
      expect(eqBoolean.equals(false, false)).toBe(true);
    });

    it("symmetry", () => {
      expect(eqBoolean.equals(true, false)).toBe(eqBoolean.equals(false, true));
      expect(eqBoolean.equals(true, true)).toBe(eqBoolean.equals(true, true));
    });

    it("transitivity", () => {
      expect(eqBoolean.equals(true, true) && eqBoolean.equals(true, true)).toBe(true);
      expect(eqBoolean.equals(true, true)).toBe(true);
    });
  });

  describe("eqArray<number>", () => {
    const eqArrNum = eqArray(eqNumber);

    it("reflexivity", () => {
      for (const xs of [[], [1], [1, 2, 3], [-1, 0, 1]]) {
        expect(eqArrNum.equals(xs, xs)).toBe(true);
      }
    });

    it("symmetry", () => {
      const cases: [number[], number[]][] = [
        [
          [1, 2, 3],
          [1, 2, 3],
        ],
        [
          [1, 2],
          [1, 2, 3],
        ],
        [[], []],
        [[1], [2]],
      ];
      for (const [x, y] of cases) {
        expect(eqArrNum.equals(x, y)).toBe(eqArrNum.equals(y, x));
      }
    });

    it("transitivity", () => {
      const x = [1, 2, 3];
      const y = [1, 2, 3];
      const z = [1, 2, 3];
      expect(eqArrNum.equals(x, y) && eqArrNum.equals(y, z)).toBe(true);
      expect(eqArrNum.equals(x, z)).toBe(true);
    });

    it("differing length is unequal", () => {
      expect(eqArrNum.equals([1, 2], [1, 2, 3])).toBe(false);
      expect(eqArrNum.notEquals([1, 2], [1, 2, 3])).toBe(true);
    });
  });
});

describe("Ord laws", () => {
  describe("ordNumber", () => {
    it("reflexivity: compare(x, x) === 0", () => {
      for (const x of [0, 1, -1, 42, 3.14]) {
        expect(ordNumber.compare(x, x)).toBe(0);
      }
    });

    it("antisymmetry: compare(x, y) <= 0 && compare(y, x) <= 0 => equals", () => {
      const x = 5;
      const y = 5;
      expect(ordNumber.compare(x, y) <= 0).toBe(true);
      expect(ordNumber.compare(y, x) <= 0).toBe(true);
      expect(ordNumber.equals(x, y)).toBe(true);
    });

    it("transitivity: a < b && b < c => a < c", () => {
      const a = 1,
        b = 2,
        c = 3;
      expect(ordNumber.compare(a, b)).toBeLessThanOrEqual(0);
      expect(ordNumber.compare(b, c)).toBeLessThanOrEqual(0);
      expect(ordNumber.compare(a, c)).toBeLessThanOrEqual(0);
    });

    it("compatibility with Eq: compare(x, y) === 0 <=> equals(x, y)", () => {
      const pairs: [number, number][] = [
        [1, 1],
        [1, 2],
        [3.14, 3.14],
        [0, -0],
      ];
      for (const [x, y] of pairs) {
        expect(ordNumber.compare(x, y) === 0).toBe(ordNumber.equals(x, y));
      }
    });

    it("comparison operators are consistent with compare", () => {
      expect(ordNumber.lessThan(1, 2)).toBe(true);
      expect(ordNumber.lessThanOrEqual(1, 1)).toBe(true);
      expect(ordNumber.greaterThan(2, 1)).toBe(true);
      expect(ordNumber.greaterThanOrEqual(2, 2)).toBe(true);
    });
  });

  describe("ordString", () => {
    it("reflexivity", () => {
      for (const x of ["", "a", "hello"]) {
        expect(ordString.compare(x, x)).toBe(0);
      }
    });

    it("antisymmetry", () => {
      const x = "hello";
      const y = "hello";
      expect(ordString.compare(x, y) <= 0 && ordString.compare(y, x) <= 0).toBe(true);
      expect(ordString.equals(x, y)).toBe(true);
    });

    it("transitivity", () => {
      const a = "apple",
        b = "banana",
        c = "cherry";
      expect(ordString.compare(a, b)).toBeLessThan(0);
      expect(ordString.compare(b, c)).toBeLessThan(0);
      expect(ordString.compare(a, c)).toBeLessThan(0);
    });
  });

  describe("ordBoolean", () => {
    it("reflexivity", () => {
      expect(ordBoolean.compare(true, true)).toBe(0);
      expect(ordBoolean.compare(false, false)).toBe(0);
    });

    it("false < true (Haskell convention)", () => {
      expect(ordBoolean.compare(false, true)).toBeLessThan(0);
      expect(ordBoolean.compare(true, false)).toBeGreaterThan(0);
    });
  });

  describe("ordArray<number>", () => {
    const o = ordArray(ordNumber);

    it("reflexivity", () => {
      for (const xs of [[], [1], [1, 2, 3]]) {
        expect(o.compare(xs, xs)).toBe(0);
      }
    });

    it("lexicographic ordering: shorter prefix < longer", () => {
      expect(o.compare([1, 2], [1, 2, 3])).toBeLessThan(0);
      expect(o.compare([1, 2, 3], [1, 2])).toBeGreaterThan(0);
    });

    it("first differing element determines order", () => {
      expect(o.compare([1, 2, 3], [1, 3, 0])).toBeLessThan(0);
      expect(o.compare([2], [1, 9])).toBeGreaterThan(0);
    });

    it("comparison methods agree with compare, using the element Ord once per pair", () => {
      let calls = 0;
      const counting = {
        ...ordNumber,
        compare: (a: number, b: number) => (calls++, ordNumber.compare(a, b)),
      };
      const oc = ordArray(counting);
      expect(oc.lessThan([1, 2], [1, 3])).toBe(true);
      expect(oc.lessThanOrEqual([1, 3], [1, 3])).toBe(true);
      expect(oc.greaterThan([2], [1, 9])).toBe(true);
      expect(oc.greaterThanOrEqual([1], [1, 0])).toBe(false);
      // 2 + 2 + 1 + 1 element comparisons: no per-call dictionary rebuild adds any.
      expect(calls).toBe(6);
    });
  });
});

describe("Semigroup laws (associativity)", () => {
  it("semigroupNumber: (a + b) + c === a + (b + c)", () => {
    const cases: [number, number, number][] = [
      [1, 2, 3],
      [-1, 5, 10],
      [0, 0, 0],
      [100, 200, 300],
    ];
    for (const [a, b, c] of cases) {
      const left = semigroupNumber.combine(semigroupNumber.combine(a, b), c);
      const right = semigroupNumber.combine(a, semigroupNumber.combine(b, c));
      expect(left).toBe(right);
    }
  });

  it("semigroupString: concatenation is associative", () => {
    const cases: [string, string, string][] = [
      ["a", "b", "c"],
      ["hello", " ", "world"],
      ["", "x", ""],
    ];
    for (const [a, b, c] of cases) {
      const left = semigroupString.combine(semigroupString.combine(a, b), c);
      const right = semigroupString.combine(a, semigroupString.combine(b, c));
      expect(left).toBe(right);
    }
  });

  it("semigroupBigInt: addition is associative", () => {
    const cases: [bigint, bigint, bigint][] = [
      [1n, 2n, 3n],
      [-100n, 50n, 25n],
      [0n, 0n, 0n],
    ];
    for (const [a, b, c] of cases) {
      const left = semigroupBigInt.combine(semigroupBigInt.combine(a, b), c);
      const right = semigroupBigInt.combine(a, semigroupBigInt.combine(b, c));
      expect(left).toBe(right);
    }
  });

  it("semigroupArray<number>: concat is associative", () => {
    const s = semigroupArray<number>();
    const a = [1, 2];
    const b = [3];
    const c = [4, 5];
    expect(s.combine(s.combine(a, b), c)).toEqual(s.combine(a, s.combine(b, c)));
    expect(s.combine(a, b)).toEqual([1, 2, 3]);
  });
});

describe("Monoid laws", () => {
  describe("monoidNumber (additive, empty = 0)", () => {
    it("left identity: combine(empty, x) === x", () => {
      for (const x of [0, 1, -1, 42, 3.14]) {
        expect(monoidNumber.combine(monoidNumber.empty(), x)).toBe(x);
      }
    });

    it("right identity: combine(x, empty) === x", () => {
      for (const x of [0, 1, -1, 42, 3.14]) {
        expect(monoidNumber.combine(x, monoidNumber.empty())).toBe(x);
      }
    });

    it("associativity (inherited from Semigroup)", () => {
      const a = 1,
        b = 2,
        c = 3;
      expect(monoidNumber.combine(monoidNumber.combine(a, b), c)).toBe(
        monoidNumber.combine(a, monoidNumber.combine(b, c))
      );
    });
  });

  describe("monoidString (empty = '')", () => {
    it("left identity", () => {
      for (const x of ["", "hello", "world"]) {
        expect(monoidString.combine(monoidString.empty(), x)).toBe(x);
      }
    });

    it("right identity", () => {
      for (const x of ["", "hello", "world"]) {
        expect(monoidString.combine(x, monoidString.empty())).toBe(x);
      }
    });

    it("associativity", () => {
      const a = "foo",
        b = "bar",
        c = "baz";
      expect(monoidString.combine(monoidString.combine(a, b), c)).toBe(
        monoidString.combine(a, monoidString.combine(b, c))
      );
    });
  });

  describe("monoidBigInt (empty = 0n)", () => {
    it("left identity", () => {
      for (const x of [0n, 1n, -1n, 42n]) {
        expect(monoidBigInt.combine(monoidBigInt.empty(), x)).toBe(x);
      }
    });

    it("right identity", () => {
      for (const x of [0n, 1n, -1n, 42n]) {
        expect(monoidBigInt.combine(x, monoidBigInt.empty())).toBe(x);
      }
    });
  });

  describe("monoidArray<number> (empty = [])", () => {
    const m = monoidArray<number>();

    it("left identity", () => {
      for (const xs of [[], [1], [1, 2, 3]]) {
        expect(m.combine(m.empty(), xs)).toEqual(xs);
      }
    });

    it("right identity", () => {
      for (const xs of [[], [1], [1, 2, 3]]) {
        expect(m.combine(xs, m.empty())).toEqual(xs);
      }
    });

    it("associativity", () => {
      const a = [1, 2];
      const b = [3];
      const c = [4, 5];
      expect(m.combine(m.combine(a, b), c)).toEqual(m.combine(a, m.combine(b, c)));
    });

    it("empty() returns a fresh array each call", () => {
      const e1 = m.empty();
      const e2 = m.empty();
      expect(e1).not.toBe(e2);
      expect(e1).toEqual([]);
    });
  });
});

describe("Eq and Hash for collections", () => {
  /** Equal pairs hash alike both ways round; unequal ones are unequal both ways round. */
  function check<A>(E: Eq<A>, H: Hash<A>, same: [A, A][], different: [A, A][]): void {
    for (const [a, b] of same) {
      expect(E.equals(a, b)).toBe(true);
      expect(E.equals(b, a)).toBe(true);
      expect(E.notEquals(a, b)).toBe(false);
      expect(H.hash(a)).toBe(H.hash(b));
    }
    for (const [a, b] of different) {
      expect(E.equals(a, b)).toBe(false);
      expect(E.equals(b, a)).toBe(false);
      expect(E.notEquals(a, b)).toBe(true);
    }
  }
  /** Coarser than Set's own rule: "a" and "A" are two elements, and equal. */
  const lower = (s: string) => s.toLowerCase();
  const eqCaseless = eqBy(lower, eqString);
  const hashCaseless = hashBy(lower, hashString);

  it("Set: the same elements in any order", () => {
    check(
      eqSet(eqNumber),
      hashSet(hashNumber),
      [
        [new Set(), new Set()],
        [new Set([1, 2, 3]), new Set([3, 1, 2])],
        [new Set([0]), new Set([-0])],
      ],
      [
        [new Set([1, 2]), new Set([1, 2, 3])],
        [new Set([1, 2]), new Set([1, 3])],
        [new Set([NaN]), new Set([NaN])], // as eqNumber, and [NaN] under eqArray
      ]
    );
  });

  it("Set: elements are compared with the given Eq, one to one", () => {
    check(
      eqSet(eqDate),
      hashSet(hashDate),
      [[new Set([new Date(1), new Date(2)]), new Set([new Date(2), new Date(1)])]],
      [[new Set([new Date(1), new Date(1)]), new Set([new Date(1), new Date(2)])]]
    );
    check(
      eqSet(eqCaseless),
      hashSet(hashCaseless),
      [
        [new Set(["a", "A", "b"]), new Set(["B", "A", "a"])],
        [new Set(["a", "B"]), new Set(["b", "a"])],
      ],
      [
        [new Set(["a", "A", "b"]), new Set(["a", "b", "B"])],
        [new Set(["a", "A"]), new Set(["a"])],
      ]
    );
    check(
      eqSet(eqSet(eqNumber)),
      hashSet(hashSet(hashNumber)),
      [[new Set([new Set([1, 2]), new Set([3])]), new Set([new Set([3]), new Set([2, 1])])]],
      []
    );
  });

  it("Map: the same entries in any order", () => {
    check(
      eqMap(eqString, eqArray(eqNumber)),
      hashMap(hashString, hashArray(hashNumber)),
      [
        [
          new Map([
            ["a", [1]],
            ["b", [2]],
          ]),
          new Map([
            ["b", [2]],
            ["a", [1]],
          ]),
        ],
      ],
      [
        [new Map([["a", [1]]]), new Map([["a", [2]]])],
        [new Map([["a", [1]]]), new Map([["b", [1]]])],
        [new Map([["a", [1]]]), new Map()],
      ]
    );
    check(
      eqMap(eqCaseless, eqNumber),
      hashMap(hashCaseless, hashNumber),
      [
        [
          new Map([
            ["a", 1],
            ["A", 2],
          ]),
          new Map([
            ["A", 1],
            ["a", 2],
          ]),
        ],
      ],
      []
    );
  });

  it("Record: the same own keys in any order, whatever the prototype", () => {
    const bare = Object.assign(Object.create(null) as Record<string, number>, { a: 1, b: 2 });
    check(
      eqRecord(eqNumber),
      hashRecord(hashNumber),
      [
        [
          { a: 1, b: 2 },
          { b: 2, a: 1 },
        ],
        [bare, { a: 1, b: 2 }],
      ],
      [
        [{ a: 1 }, { a: 2 }],
        [{ a: 1 }, { b: 1 }],
      ]
    );
    check<Record<string, unknown>>(
      eqRecord({ equals: (a, b) => a === b, notEquals: (a, b) => a !== b }),
      hashRecord({ hash: () => 0 }),
      [],
      [
        [{ a: undefined }, { b: undefined }],
        [{ toString: Object.prototype.toString }, { a: 1 }],
      ]
    );
  });

  it("Uint8Array: the same bytes", () => {
    check(
      eqUint8Array,
      hashUint8Array,
      [
        [new Uint8Array([1, 2]), Uint8Array.of(1, 2)],
        [new Uint8Array(), new Uint8Array()],
      ],
      [
        [new Uint8Array([1, 2]), new Uint8Array([2, 1])],
        [new Uint8Array([1]), new Uint8Array([1, 0])],
      ]
    );
    expect(hashUint8Array.hash(new Uint8Array([1, 2]))).not.toBe(
      hashUint8Array.hash(new Uint8Array([2, 1]))
    );
  });

  it("hashes tell small collections apart", () => {
    const { hash } = hashSet(hashNumber);
    expect(hash(new Set([1, 4]))).not.toBe(hash(new Set([2, 3])));
    const map = hashMap(hashNumber, hashNumber);
    expect(map.hash(new Map([[1, 2]]))).not.toBe(map.hash(new Map([[2, 1]])));
  });

  it("a set of 20,000 primitives compares in linear time", () => {
    const xs = Array.from({ length: 20_000 }, (_, i) => i);
    let calls = 0;
    const counting: Eq<number> = {
      equals: (a, b) => (calls++, a === b),
      notEquals: (a, b) => a !== b,
    };
    expect(eqSet(counting).equals(new Set(xs), new Set(xs.slice().reverse()))).toBe(true);
    expect(calls).toBeLessThan(100_000);
  });
});

describe("instances at the edges of their types", () => {
  const bad = new Date(NaN);

  it("ordDate sorts an invalid date after every other", () => {
    const at = (ms: number) => new Date(ms);
    expect([ordDate.compare(at(0), bad), ordDate.compare(bad, at(0))]).toEqual([-1, 1]);
    expect([ordDate.compare(bad, new Date(NaN)), ordDate.lessThan(at(0), bad)]).toEqual([0, true]);
    const sorted = [at(3), bad, at(1), at(2)].sort(ordDate.compare).map((d) => d.getTime());
    expect(sorted).toEqual([1, 2, 3, NaN]);
  });

  it("ordRange sorts a NaN bound after every other", () => {
    const from = (start: number) => ({ start, end: 5, stride: 1, inclusive: true });
    expect(ordRange.compare(from(1), from(NaN))).toBe(-1);
    expect([from(3), from(NaN), from(1)].sort(ordRange.compare).map((r) => r.start)).toEqual([
      1,
      3,
      NaN,
    ]);
  });

  it("debugDate and showDate take an invalid date", () => {
    expect([debugDate.debug(bad), showDate.show(bad)]).toEqual([
      'Date("Invalid Date")',
      "Date(Invalid Date)",
    ]);
  });

  it("eqArray compares a hole as undefined, both ways round", () => {
    const E = eqArray(eqStrict<number | undefined>());
    const hole = [, 1] as (number | undefined)[]; // eslint-disable-line no-sparse-arrays
    expect([E.equals(hole, [0, 1]), E.equals([0, 1], hole)]).toEqual([false, false]);
    expect([E.notEquals(hole, [0, 1]), E.equals(hole, [undefined, 1])]).toEqual([true, true]);
  });

  it("integralNumber.mod is exact, has the divisor's sign and agrees with divMod", () => {
    const { mod, divMod } = integralNumber;
    expect(divMod(5, 0)).toEqual([Infinity, NaN]);
    expect(divMod(-5, 0)).toEqual([-Infinity, NaN]);
    expect([mod(-7, 3), mod(7, -3), mod(-6, 3), mod(5, Infinity)]).toEqual([2, -2, 0, 5]);
    expect(mod(2, Number.MAX_SAFE_INTEGER)).toBe(2);
    for (const a of [-7, -1, 0, 2, 9]) {
      for (const b of [-4, -1, 1, 3, Number.MAX_SAFE_INTEGER]) {
        const [d, m] = divMod(a, b);
        expect(m).toBe(mod(a, b));
        expect(d).toBe(integralNumber.div(a, b) + 0);
        expect(d * b + m).toBe(a);
      }
    }
  });

  it("flatMapArray calls back with the element alone", () => {
    expect(flatMapArray.map(["1", "2", "3"], parseInt)).toEqual([1, 2, 3]);
    expect(arrayMap(["1", "2", "3"], parseInt)).toEqual([1, 2, 3]);
    const args: unknown[][] = [];
    parCombineArray.map([[1], [2]], (...a: unknown[]) => args.push(a));
    parCombineIterable.map([[3]], (...a: unknown[]) => args.push(a));
    expect(args).toEqual([[[1]], [[2]], [[3]]]);
  });
});
