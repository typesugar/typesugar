/**
 * @typesugar/std Showcase
 *
 * Self-documenting examples of the typesugar standard library: typeclasses,
 * extension methods (with dot syntax via global augmentation), data types,
 * pattern matching, and do-notation.
 *
 * With PEP-012 Wave 8, extension methods work as dot syntax on primitives:
 *   (42).clamp(0, 100)         → clamp(42, 0, 100)
 *   "hello".capitalize()       → capitalize("hello")
 *   [1, 2, 3].head()           → head([1, 2, 3])
 *
 * Type assertions used:
 *   typeAssert<Equal<A, B>>()        - A and B are the same type
 *   typeAssert<Extends<A, B>>()      - A is assignable to B
 *   typeAssert<Not<Equal<A, B>>>()   - A and B are DIFFERENT
 *   typeAssert<Not<Extends<A, B>>>() - A is NOT assignable to B
 *
 * Run:   typesugar run examples/showcase.ts
 * Build: npx tspc && node dist/examples/showcase.js
 */

import "@typesugar/core/required";
import "@typesugar/std/syntax/do";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/monoid/ops";
import "@typesugar/std/syntax/ord/ops";
import { assert, typeAssert, type Equal, type Extends, type Not } from "@typesugar/testing";

import {
  // Typeclasses
  type Numeric,
  type Integral,
  type Floating,
  type Group,
  type Eq,
  type Ord,
  type Ordering,
  type Semigroup,
  type Monoid,
  type Show,
  type Destructure,
  LT,
  EQ_ORD,
  GT,
  boundedNumber,
  enumNumber,
  numericNumber,
  integralNumber,
  fractionalNumber,
  floatingNumber,
  cloneNumber,
  cloneDate,
  cloneArray,
  debugNumber,
  debugString,
  groupNumber,
  eqNumber,
  eqString,
  eqArray,
  eqBy,
  ordNumber,
  ordString,
  ordArray,
  ordBy,
  reverseOrd,
  semigroupString,
  semigroupNumber,
  semigroupArray,
  monoidString,
  monoidNumber,
  monoidArray,

  // Standalone extension functions
  clamp,
  lerp,
  roundTo,
  isEven,
  isOdd,
  isPrime,
  gcd,
  lcm,
  capitalize,
  camelCase,
  snakeCase,
  kebabCase,
  truncate,
  words,
  isBlank,
  head,
  tail,
  last,
  chunk,
  unique,
  zip,
  partition,
  groupBy,
  sortBy,
  intersperse,
  takeWhile,
  dropWhile,
  flatten,
  compact,
  pick,
  omit,
  deepMerge,

  // Data types
  pair,
  fst,
  snd,
  swap,
  bimap,
  triple,
  // Range extension methods (a named import enables the method syntax)
  to,
  until,
  step,
  toArray,
  contains,
  // Data type typeclass instances
  eqPair,
  ordPair,
  eqTriple,
  ordTriple,
  eqRange,
  ordRange,

  // Macros
  match,

  // FlatMap & do-notation
  type FlatMap,
} from "@typesugar/std";

// ============================================================================
// 1. NUMERIC TYPECLASSES — Bounded, Enum, Numeric, Integral, Fractional
// ============================================================================

// Bounded: types with min/max values
assert(boundedNumber.minBound() === Number.MIN_SAFE_INTEGER);
assert(boundedNumber.maxBound() === Number.MAX_SAFE_INTEGER);

// Enum: successor, predecessor, ordinal conversion
assert(enumNumber.succ(5) === 6);
assert(enumNumber.pred(5) === 4);
assert(enumNumber.toEnum(65) === 65);

// Numeric: ring arithmetic (add, sub, mul) with identity elements
assert(numericNumber.add(3, 4) === 7);
assert(numericNumber.mul(3, 4) === 12);
assert(numericNumber.negate(5) === -5);
assert(numericNumber.abs(-42) === 42);
assert(numericNumber.zero() === 0);
assert(numericNumber.one() === 1);

// Integral: integer division and modulo
assert(integralNumber.div(7, 2) === 3);
assert(integralNumber.mod(7, 2) === 1);
const [quot, rem] = integralNumber.divMod(17, 5);
assert(quot === 3);
assert(rem === 2);

// Fractional: real division
assert(fractionalNumber.div(1, 3) === 1 / 3);
assert(fractionalNumber.recip(4) === 0.25);

// Floating: transcendental functions
assert(floatingNumber.pi() === Math.PI);
assert(floatingNumber.sqrt(16) === 4);
assert(Math.abs(floatingNumber.sin(Math.PI / 2) - 1) < 1e-10);

// ============================================================================
// 2. STRUCTURAL TYPECLASSES — Clone, Debug, Group
// ============================================================================

// Clone: deep copying (primitives are trivially copied)
assert(cloneNumber.clone(42) === 42);

const now = new Date();
const copied = cloneDate.clone(now);
assert(copied.getTime() === now.getTime());
assert(!Object.is(copied, now)); // different object (reference inequality, never rewritten to Eq)

const arrCloner = cloneArray(cloneNumber);
const original = [1, 2, 3];
const cloned = arrCloner.clone(original);
assert(cloned[0] === 1 && cloned[1] === 2 && cloned[2] === 3);
assert(cloned !== original);

// Debug: developer-facing representation
assert(debugNumber.debug(42) === "42");
assert(debugString.debug("hi") === '"hi"');

// Group: monoid with inverse (Semigroup -> Monoid -> Group)
assert(groupNumber.empty() === 0);
assert(groupNumber.combine(3, 4) === 7);
assert(groupNumber.invert(5) === -5);
assert(groupNumber.combine(groupNumber.invert(5), 5) === groupNumber.empty());

// ============================================================================
// 3. EQUALITY & ORDERING — Eq, Ord with @op annotations for operator dispatch
// ============================================================================

// Eq: equality comparison (supports @op === and @op !==)
// The transformer rewrites `a === b` to `eqType.equals(a, b)` for custom types
assert(eqNumber.equals(42, 42) === true);
assert(eqNumber.notEquals(1, 2) === true);
assert(eqString.equals("hello", "hello") === true);

// Eq combinators
const eqArrayNum = eqArray(eqNumber);
assert(eqArrayNum.equals([1, 2, 3], [1, 2, 3]) === true);
assert(eqArrayNum.equals([1, 2], [1, 2, 3]) === false);

// Eq by projection
interface Point { x: number; y: number }
const eqPointByX = eqBy((p: Point) => p.x, eqNumber);
assert(eqPointByX.equals({ x: 1, y: 2 }, { x: 1, y: 99 }) === true);

// Ord: total ordering (supports @op <, <=, >, >=)
// The transformer rewrites `a < b` to `ordType.lessThan(a, b)` for custom types
assert(ordNumber.compare(1, 2) === LT);
assert(ordNumber.compare(2, 2) === EQ_ORD);
assert(ordNumber.compare(3, 2) === GT);

assert(ordNumber.lessThan(1, 2) === true);
assert(ordNumber.lessThanOrEqual(2, 2) === true);
assert(ordNumber.greaterThan(3, 2) === true);
assert(ordNumber.greaterThanOrEqual(2, 2) === true);

// Ord for strings (lexicographic)
assert(ordString.lessThan("apple", "banana") === true);

// Ord combinators
const ordArrayNum = ordArray(ordNumber);
assert(ordArrayNum.lessThan([1, 2], [1, 3]) === true);
assert(ordArrayNum.lessThan([1, 2], [1, 2, 3]) === true);

// Reverse ordering
const revOrd = reverseOrd(ordNumber);
assert(revOrd.lessThan(3, 1) === true); // 3 < 1 in reverse order

// Ord by projection
const ordPointByX = ordBy((p: Point) => p.x, ordNumber);
assert(ordPointByX.lessThan({ x: 1, y: 99 }, { x: 2, y: 0 }) === true);

// Semigroup: associative combine operation (supports @op +)
// The transformer rewrites `a + b` to `semigroupType.combine(a, b)` for custom types
assert(semigroupNumber.combine(3, 4) === 7);
assert(semigroupString.combine("hello", " world") === "hello world");

const semigroupArr = semigroupArray<number>();
const combined = semigroupArr.combine([1, 2], [3, 4]);
assert(combined.length === 4);
assert(combined[0] === 1 && combined[3] === 4);

// Monoid: Semigroup with identity element
assert(monoidNumber.empty() === 0);
assert(monoidString.empty() === "");
assert(monoidNumber.combine(monoidNumber.empty(), 42) === 42);

const monoidArr = monoidArray<number>();
assert(monoidArr.empty().length === 0);
assert(monoidArr.combine(monoidArr.empty(), [1, 2, 3]).length === 3);

// ============================================================================
// 4. NUMERIC OPERATIONS — Typeclass-based arithmetic via @op
// ============================================================================

// The Numeric typeclass supports operator dispatch via @op JSDoc tags:
// - `a + b` → `numericType.add(a, b)` via @op +
// - `a - b` → `numericType.sub(a, b)` via @op -
// - `a * b` → `numericType.mul(a, b)` via @op *
// This enables custom numeric types to work with standard operators.

// Integral typeclass for integer division:
// - `a / b` → `integralType.div(a, b)` via @op / (floor division)
// - `a % b` → `integralType.mod(a, b)` via @op %

// Fractional typeclass for real division:
// - `a / b` → `fractionalType.div(a, b)` via @op / (true division)

// Example: Using Numeric for generic arithmetic
function genericSum<A>(xs: A[], N: Numeric<A>): A {
  let acc = N.zero();
  for (const x of xs) {
    acc = N.add(acc, x); // With transformer: acc + x
  }
  return acc;
}
assert(genericSum([1, 2, 3, 4, 5], numericNumber) === 15);

// ============================================================================
// 5. NUMBER EXTENSIONS — Dot syntax via global augmentation (PEP-012 Wave 8)
// ============================================================================

// With global augmentation, Number has .clamp(), .isEven(), etc.
// The transformer rewrites (42).clamp(0, 100) → clamp(42, 0, 100)
assert((150).clamp(0, 100) === 100);
assert((-5).clamp(0, 100) === 0);
assert((0).lerp(100, 0.5) === 50);
assert((3.14159).roundTo(2) === 3.14);

assert((4).isEven() === true);
assert((7).isOdd() === true);
assert((17).isPrime() === true);
assert((15).isPrime() === false);
assert(gcd(12, 8) === 4);
assert(lcm(4, 6) === 12);

// ============================================================================
// 6. STRING EXTENSIONS — Dot syntax via global augmentation
// ============================================================================

// String has .capitalize(), .camelCase(), etc.
assert("hello".capitalize() === "Hello");
assert("hello world".camelCase() === "helloWorld");
assert("helloWorld".snakeCase() === "hello_world");
assert("HelloWorld".kebabCase() === "hello-world");
assert("a long string that should be cut".truncate(15) === "a long strin...");
assert("".isBlank() === true);
assert("  ".isBlank() === true);
assert("x".isBlank() === false);

const w = "camelCaseString".words();
assert(w.length > 0);

// ============================================================================
// 7. ARRAY EXTENSIONS — Dot syntax via global augmentation
// ============================================================================

// Array has .head(), .tail(), .chunk(), etc.
assert([1, 2, 3].head() === 1);
assert([1, 2, 3].last() === 3);

const tl = [1, 2, 3].tail();
assert(tl[0] === 2 && tl[1] === 3);

const chunks = [1, 2, 3, 4, 5].chunk(2);
assert(chunks.length === 3);
assert(chunks[0][0] === 1 && chunks[0][1] === 2);
assert(chunks[2][0] === 5);

assert([1, 2, 2, 3, 3, 3].unique()[2] === 3);
assert([1, 2, 2, 3].unique().length === 3);

const zipped = [1, 2, 3].zip(["a", "b", "c"]);
assert(zipped[0][0] === 1 && zipped[0][1] === "a");

const [evens, odds] = [1, 2, 3, 4, 5, 6].partition((n) => n % 2 === 0);
assert(evens[0] === 2);
assert(odds[0] === 1);

const grouped = ["ant", "apple", "bee", "bat"].groupBy((s) => s[0]);
assert(grouped["a"].length === 2);
assert(grouped["b"].length === 2);

const sorted = [{ n: 3 }, { n: 1 }, { n: 2 }].sortBy((x) => x.n);
assert(sorted[0].n === 1);

const inter = [1, 2, 3].intersperse(0);
assert(inter.length === 5);
assert(inter[1] === 0);

const taken = [1, 2, 3, 4, 5].takeWhile((n) => n < 4);
assert(taken.length === 3);

const dropped = [1, 2, 3, 4, 5].dropWhile((n) => n < 3);
assert(dropped[0] === 3);

assert([[1, 2], [3], [4, 5]].flatten().length === 5);
assert([1, null, 2, undefined, 3].compact().length === 3);

// ============================================================================
// 8. OBJECT EXTENSIONS — pick, omit, deep merge
// ============================================================================

const obj = { a: 1, b: 2, c: 3, d: 4 };

const picked = pick(obj, ["a", "c"]);
assert(picked.a === 1);
assert(picked.c === 3);
assert(!("b" in picked));

const omitted = omit(obj, ["a", "d"]);
assert(omitted.b === 2);
assert(!("a" in omitted));

// The sources are typed Partial<T> (shallow), so a source that adds a nested
// key the target lacks needs T spelled out.
const merged = deepMerge<Record<string, unknown>>(
  { theme: { color: "blue", size: 12 } },
  { theme: { color: "red", font: "mono" } }
);
assert((merged as any).theme.color === "red");
assert((merged as any).theme.size === 12);
assert((merged as any).theme.font === "mono");

// ============================================================================
// 9. DATA TYPES — Pair, Triple, Range
// ============================================================================

// Pair: typed 2-tuples with combinators
const p = pair(1, "hello");
assert(fst(p) === 1);
assert(snd(p) === "hello");
// pair<A, B> infers widened element types, like any generic call.
typeAssert<Equal<typeof p, readonly [number, string]>>();

const swapped = swap(p);
assert(fst(swapped) === "hello");
assert(snd(swapped) === 1);

const mapped = bimap(pair(3, "hi"), (n) => n * 2, (s) => s.toUpperCase());
assert(fst(mapped) === 6);
assert(snd(mapped) === "HI");

// Triple: typed 3-tuples
const t = triple(1, "two", true);
assert(t[0] === 1 && t[1] === "two" && t[2] === true);

// Range: Scala/Kotlin-style numeric ranges, built with .until() / .to()
const arr = (0).until(5).toArray();
assert(arr.length === 5);
assert(arr[0] === 0 && arr[4] === 4);

const inclArr = (1).to(5).toArray();
assert(inclArr.length === 5);
assert(inclArr[4] === 5);

const steppedArr = (0).until(10).step(2).toArray();
assert(steppedArr[0] === 0 && steppedArr[1] === 2 && steppedArr[2] === 4);

assert((0).until(10).contains(5) === true);
assert((0).until(10).contains(10) === false);

const doubled = (1).until(4).toArray().map((n: number) => n * 2);
assert(doubled[0] === 2 && doubled[1] === 4 && doubled[2] === 6);

// --------------------------------------------------------------------------
// 9.4 Typeclass Instances for Data Types
// --------------------------------------------------------------------------

// Pair has Eq and Ord instances that work with @op operator dispatch.
// These are generic: you provide Eq/Ord instances for the element types.

const eqPairNumStr = eqPair(eqNumber, eqString);
assert(eqPairNumStr.equals(pair(1, "a"), pair(1, "a")) === true);
assert(eqPairNumStr.equals(pair(1, "a"), pair(2, "a")) === false);
assert(eqPairNumStr.notEquals(pair(1, "a"), pair(1, "b")) === true);

const ordPairNumNum = ordPair(ordNumber, ordNumber);
assert(ordPairNumNum.lessThan(pair(1, 2), pair(1, 3)) === true); // Lexicographic: (1,2) < (1,3)
assert(ordPairNumNum.lessThan(pair(1, 2), pair(2, 1)) === true); // First element differs
assert(ordPairNumNum.compare(pair(1, 1), pair(1, 1)) === EQ_ORD);

// Triple has the same pattern
const eqTripleNum = eqTriple(eqNumber, eqNumber, eqNumber);
assert(eqTripleNum.equals(triple(1, 2, 3), triple(1, 2, 3)) === true);
assert(eqTripleNum.equals(triple(1, 2, 3), triple(1, 2, 4)) === false);

const ordTripleNum = ordTriple(ordNumber, ordNumber, ordNumber);
assert(ordTripleNum.lessThan(triple(1, 2, 3), triple(1, 2, 4)) === true);
assert(ordTripleNum.compare(triple(1, 2, 3), triple(1, 2, 3)) === EQ_ORD);

// Range has concrete Eq and Ord instances (registered for operator dispatch)
const r1 = (0).until(10);
const r2 = (0).until(10);
const r3 = (0).until(20);

assert(eqRange.equals(r1, r2) === true);
assert(eqRange.equals(r1, r3) === false);
assert(ordRange.lessThan(r1, r3) === true); // (0,10) < (0,20) by end

// With transformer active:
// - `pair1 === pair2` would use eqPair
// - `range1 < range2` would use ordRange.lessThan

// ============================================================================
// 10. PATTERN MATCHING — Fluent match() API
// ============================================================================

// Discriminated union matching with destructuring
type Shape =
  | { kind: "circle"; radius: number }
  | { kind: "square"; side: number }
  | { kind: "triangle"; base: number; height: number };

const circle: Shape = { kind: "circle", radius: 5 };
const area = match(circle)
  .case({ kind: "circle", radius }).then(Math.PI * radius ** 2)
  .case({ kind: "square", side }).then(side ** 2)
  .case({ kind: "triangle", base, height }).then(0.5 * base * height);
assert(Math.abs(area - Math.PI * 25) < 1e-10);

// Literal dispatch
const httpMsg = match(200 as 200 | 404 | 500)
  .case(200).then("OK")
  .case(404).then("Not Found")
  .case(500).then("Server Error");
assert(httpMsg === "OK");

// Guard-based matching with .if()
const category = match(25)
  .case(n).if(n < 13).then("child")
  .case(n).if(n < 18).then("teen")
  .case(n).if(n < 65).then("adult")
  .else("senior");
assert(category === "adult");

// Type-based matching with constructor patterns
const describe = match("hello" as string | number | boolean)
  .case(String(s)).then(`string(${s})`)
  .case(Number(n)).then(`number(${n})`)
  .else("other");
assert(describe === "string(hello)");

// Array pattern matching
const listResult = match([1, 2, 3] as number[])
  .case([]).then("empty")
  .case([x]).then(`single: ${x}`)
  .case([a, b, ...rest]).then(`starts with ${a}, ${b}`)
  .else("fallback");
assert(listResult === "starts with 1, 2");

// ============================================================================
// 11. DO-NOTATION — let:, par: and yield:
// ============================================================================

// `<<` takes the value out of a container, `=` names a plain value, and an
// empty `if` keeps only the values that pass it.

// Arrays: every combination that passes the guard
const triples = let: {
  a << [3, 4, 5, 6];
  b << [4, 5, 6, 7, 8];
  sum = a * a + b * b;
  c << [5, 10];
  if (sum === c * c) {}
}
yield: `${a},${b},${c}`;
assert(triples.join(" ") === "3,4,5 6,8,10");

// Promises: `let:` waits for each step, `par:` starts its steps together, and
// `||` gives a step a fallback for when it fails
const fetchUser = async (id: number) => ({ id, name: "Ada" });
const fetchPosts = async (userId: number) => [`Notes ${userId}`, "Draft"];
const fetchPlan = async (_userId: number): Promise<string> => {
  throw new Error("503");
};

const profile = let: {
  user << fetchUser(7);
  par: {
    posts << fetchPosts(user.id);
    likes << Promise.resolve(3);
  }
  plan << fetchPlan(user.id) || Promise.resolve("free");
}
yield: `${user.name} (${plan}): ${posts.length} posts, ${likes} likes`;
assert((await profile) === "Ada (free): 2 posts, 3 likes");

// Your own type: put a FlatMap instance in scope
class Task<T> {
  constructor(public readonly run: () => T) {}
  map<U>(f: (t: T) => U): Task<U> {
    return new Task(() => f(this.run()));
  }
  flatMap<U>(f: (t: T) => Task<U>): Task<U> {
    return new Task(() => f(this.run()).run());
  }
}

/** @impl FlatMap<Task> */
export const flatMapTask = {
  map: (ta: Task<unknown>, f: (a: unknown) => unknown) => ta.map(f),
  flatMap: (ta: Task<unknown>, f: (a: unknown) => Task<unknown>) => ta.flatMap(f),
};

const task = let: {
  x << new Task(() => 10);
  y << new Task(() => x * 2);
}
yield: x + y;
assert(task.run() === 30);

// ============================================================================
// 12. TYPE-LEVEL ASSERTIONS — verifying typeclass shapes
// ============================================================================

typeAssert<Extends<typeof numericNumber, Numeric<number>>>();
typeAssert<Extends<typeof integralNumber, Integral<number>>>();
typeAssert<Extends<typeof floatingNumber, Floating<number>>>();
typeAssert<Extends<typeof groupNumber, Group<number>>>();

typeAssert<Extends<typeof eqNumber, Eq<number>>>();
typeAssert<Extends<typeof ordNumber, Ord<number>>>();
typeAssert<Extends<typeof semigroupNumber, Semigroup<number>>>();
typeAssert<Extends<typeof monoidNumber, Monoid<number>>>();

typeAssert<Equal<Ordering, -1 | 0 | 1>>();
typeAssert<Extends<typeof LT, Ordering>>();
typeAssert<Extends<typeof EQ_ORD, Ordering>>();
typeAssert<Extends<typeof GT, Ordering>>();

// Pair is a readonly tuple
typeAssert<Equal<ReturnType<typeof pair<number, string>>, readonly [number, string]>>();

// ============================================================================
// 13. OPERATORS — ===, < and + on your own types
// ============================================================================

// The `syntax/*/ops` imports at the top of this file turn the operators on.
// Each one calls the instance in scope for the operand's type.

/** @derive(Eq, Ord, Show) */
interface Version {
  major: number;
  minor: number;
}

const v1_2: Version = { major: 1, minor: 2 };
const v1_10: Version = { major: 1, minor: 10 };
assert(v1_2 === { major: 1, minor: 2 }); // compares the fields, not the reference
assert(v1_2 !== v1_10);
assert(v1_2 < v1_10); // field by field, in the order they are declared
assert(Version.Show.show(v1_10) === "Version(major = 1, minor = 10)");

interface Money {
  cents: number;
}

/** @impl Monoid<Money> */
const addMoney: Monoid<Money> = {
  empty: () => ({ cents: 0 }),
  combine: (a, b) => ({ cents: a.cents + b.cents }),
};

const lunch: Money = { cents: 1850 };
const coffee: Money = { cents: 450 };
const bill: Money = lunch + coffee + coffee;
assert(bill.cents === 2750);

// ============================================================================
// 14. = implicit() — Auto-Resolution of Typeclass Instances
// ============================================================================

// The `= implicit()` default parameter pattern enables automatic resolution of
// typeclass instances. When a function has implicit parameters (Eq<A>, Ord<A>,
// Numeric<A>, etc.), the transformer fills them in at call sites based on type
// inference.
//
// NOTE: These examples show the DESIGN of = implicit(). The actual transformation
// happens at compile time when the typesugar transformer is active.

// --------------------------------------------------------------------------
// 14.1 Manual Dictionary-Passing (Without = implicit())
// --------------------------------------------------------------------------

// Without = implicit(), you pass instances explicitly:
function sortWithManual<A>(xs: A[], O: Ord<A>): A[] {
  return [...xs].sort((a, b) => O.compare(a, b));
}

// Caller must provide the instance:
const sortedManual = sortWithManual([3, 1, 4, 1, 5], ordNumber);
assert(sortedManual[0] === 1);
assert(sortedManual[4] === 5);

// --------------------------------------------------------------------------
// 14.2 With = implicit() (Design Pattern)
// --------------------------------------------------------------------------

// With = implicit(), the transformer resolves instances automatically:
//
// function sortWith<A>(xs: A[], O: Ord<A> = implicit()): A[] {
//   return [...xs].sort((a, b) => O.compare(a, b));
// }
//
// // At call site:
// sortWith([3, 1, 4]); // Transformer infers Ord<number> → ordNumber
//
// Compiles to:
// sortWith([3, 1, 4], ordNumber);

// Once the instance is resolved, specialization is automatic (PEP-053) — no
// extra call needed. The dictionary is eliminated and its methods inlined
// directly at the call site:
//
// sortWith([3, 1, 4], ordNumber); // No runtime dictionary lookup
//
// This is the "progressive disclosure" model:
// 1. Operators/methods just work (fully implicit)
// 2. = implicit() for generic functions (auto-filled at call site)
// 3. Passing a known instance auto-specializes — always, no annotation needed

// --------------------------------------------------------------------------
// 14.3 Generic Operations Using = implicit() Pattern
// --------------------------------------------------------------------------

// Generic min using Ord:
function minWith<A>(a: A, b: A, O: Ord<A>): A {
  return O.lessThan(a, b) ? a : b;
}

assert(minWith(10, 5, ordNumber) === 5);
assert(minWith("apple", "banana", ordString) === "apple");

// Generic max using Ord:
function maxWith<A>(a: A, b: A, O: Ord<A>): A {
  return O.greaterThan(a, b) ? a : b;
}

assert(maxWith(10, 5, ordNumber) === 10);
assert(maxWith("apple", "banana", ordString) === "banana");

// Generic clamp using Ord:
function clampWithOrd<A>(value: A, lo: A, hi: A, O: Ord<A>): A {
  if (O.lessThan(value, lo)) return lo;
  if (O.greaterThan(value, hi)) return hi;
  return value;
}

assert(clampWithOrd(50, 0, 100, ordNumber) === 50);
assert(clampWithOrd(-10, 0, 100, ordNumber) === 0);
assert(clampWithOrd(150, 0, 100, ordNumber) === 100);

// Generic combine using Semigroup:
function combineAll<A>(xs: A[], S: Semigroup<A>, zero: A): A {
  return xs.reduce((acc, x) => S.combine(acc, x), zero);
}

assert(combineAll([1, 2, 3, 4], semigroupNumber, 0) === 10);
assert(combineAll(["hello", " ", "world"], semigroupString, "") === "hello world");

// ============================================================================
// 15. DERIVING ON UNIONS — @derive on a discriminated union
// ============================================================================

// Eq compares the tag first, then the fields of that variant. Destructure gives
// each variant a constructor that is also a pattern in match().

/** @derive(Eq, Destructure) */
type Payment =
  | { kind: "cash"; amount: number }
  | { kind: "card"; amount: number; last4: string };

const paid: Payment = { kind: "card", amount: 12, last4: "4242" };
const paidAgain: Payment = { kind: "card", amount: 12, last4: "4242" };
const paidCash: Payment = { kind: "cash", amount: 12 };
assert(paid === paidAgain);
assert(paid !== paidCash);

const receipt = (p: Payment) =>
  match(p)
    .case(Cash(amount)).then(`$${amount} in cash`)
    .case(Card(amount, last4)).then(`$${amount} on card ${last4}`);
assert(receipt(Card(12, "4242")) === "$12 on card 4242");
assert(receipt(Cash(5)) === "$5 in cash");

// ============================================================================
// SHOWCASE COMPLETE
// ============================================================================

console.log("✓ @typesugar/std showcase completed successfully");
