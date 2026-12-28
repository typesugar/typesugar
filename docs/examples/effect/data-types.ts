//! Effect's Data Types
//! + < and === on BigDecimal and Duration, seq: over Option and STM, and union on HashSet

import "typesugar/required";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";
import "@typesugar/std/syntax/numeric/ops";
import "@typesugar/std/syntax/semigroup/ops";
import "@typesugar/effect/syntax/do";
import "@typesugar/effect";
import { filterEntries, union } from "@typesugar/collections";
import { BigDecimal, Duration, Effect, HashMap, HashSet, Option, STM, TRef } from "effect";

// ============================================================================
// Operators: each one calls Effect's own function
// ============================================================================

const price = BigDecimal.unsafeFromString("19.90");
const quantity = BigDecimal.unsafeFromString("3");
const shipping = BigDecimal.unsafeFromString("5.05");

const total = price * quantity + shipping;
// 👀 BigDecimal.sum(BigDecimal.multiply(price, quantity), shipping), through the Numeric instance

console.log("total:", BigDecimal.format(total));
console.log("under 100:", total < BigDecimal.fromBigInt(100n));

const timeout = Duration.seconds(2) + Duration.millis(500);
console.log("timeout:", Duration.format(timeout));

// Compared by length, not by how Effect stores it
console.log("same length:", Duration.millis(1) === Duration.nanos(1000000n));

// ============================================================================
// seq: over Option stops at the first None
// ============================================================================

const half = (n: number) => (n % 2 === 0 ? Option.some(n / 2) : Option.none());

const quarter =
seq: {
  a << half(12);
  b << half(a);
}
yield: { b }

console.log("quarter of 12:", Option.getOrElse(quarter, () => "none"));

// ============================================================================
// seq: over STM is one transaction
// ============================================================================

const moveAll = (from: TRef.TRef<number>, to: TRef.TRef<number>): STM.STM<number> =>
seq: {
  amount << TRef.get(from);
  _      << TRef.set(from, 0);
  _      << TRef.update(to, (n) => n + amount);
}
yield: { amount }

const program = Effect.gen(function* () {
  const from = yield* TRef.make(5);
  const to = yield* TRef.make(1);
  const moved = yield* STM.commit(moveAll(from, to));
  return { moved, to: yield* TRef.get(to) };
});

console.log("moved:", Effect.runSync(program));

// ============================================================================
// The functions of @typesugar/collections, on Effect's collections
// ============================================================================

const tags = union(HashSet.make("effect", "types"), HashSet.make("types", "macros"));
// 👀 the SetLike instance for HashSet is filled in: union(…, …, effectSetLike())

console.log("tags:", [...tags].sort());

const scores = HashMap.make(["ann", 3], ["bob", 5]);

console.log("above 4:", [...filterEntries(scores, (name, score) => score > 4)]);
