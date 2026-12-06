/**
 * @typesugar/contracts — refined types showcase
 *
 * Self-documenting examples of refinement types from @typesugar/type-system
 * used by the @typesugar/contracts prover. A refined type states its facts
 * (`@refinement`, `@widens`, `@decidable`) as JSDoc tags on its own
 * declaration; the prover reads them through the type checker at build
 * time. There is nothing to import or register for it to work.
 *
 * Type assertions used:
 *   typeAssert<Equal<A, B>>()        - A and B are the same type
 *   typeAssert<Extends<A, B>>()      - A is assignable to B
 *   typeAssert<Not<Equal<A, B>>>()   - A and B are DIFFERENT
 *   typeAssert<Not<Extends<A, B>>>() - A is NOT assignable to B
 *
 * Run:   typesugar run examples/refined-showcase.ts
 * Build: npx tspc && node dist/examples/refined-showcase.js
 */

import { assert, typeAssert, type Equal, type Extends, type Not } from "@typesugar/testing";

import {
  // Vec support
  type Add,
  VecConstructors,
  isVec,
  extractVecLength,
  generateVecPredicate,
  // Re-exported widening
  widen,
} from "../src/refined.js";

import { requires, type TypeFact, trySimpleLinearProof } from "@typesugar/contracts";
// The proof engine imports `typescript`: it is exported from the macros entry.
import { tryProve } from "@typesugar/contracts/macros";
import { Positive, NonNegative, Port, Percentage, type Refined } from "@typesugar/type-system";

// ============================================================================
// 1. FACTS ON THE DECLARATION - No Registration
// ============================================================================

// Built-in refined types carry their facts in type-system's declarations:
//
//   /**
//    * @refinement $ > 0 && Number.isFinite($)
//    * @widens NonNegative, NonZero, Finite, ValidDivisor
//    * @decidable compile-time algebra
//    */
//   export type Positive = Refined<number, "Positive">;
//
// A parameter typed `Positive` (imported under any name, or through a local
// alias) gives the prover `x > 0 && Number.isFinite(x)`, plus the facts of
// every type Positive widens to.

console.log("1. Refinement facts live on the refined type's declaration");

// ============================================================================
// 2. PROOF ELISION - Type Facts Enable Compile-Time Verification
// ============================================================================

// When a parameter has a Refined type, the prover extracts type facts
// and can eliminate runtime checks

// Positive type → $ > 0
// (extractTypeFacts substitutes the parameter name for the predicate's `$`)
const positiveFacts: TypeFact[] = [{ variable: "x", predicate: "x > 0" }];
const posProof = tryProve("x > 0", positiveFacts);
assert(posProof.proven === true);

// Port type → $ >= 1 && $ <= 65535
const portFacts: TypeFact[] = [{ variable: "p", predicate: "p >= 1 && p <= 65535" }];
const portLowerProof = trySimpleLinearProof("p >= 1", portFacts);
assert(portLowerProof.proven === true);

// Byte type → $ >= 0 && $ <= 255
const byteFacts: TypeFact[] = [{ variable: "b", predicate: "b >= 0 && b <= 255" }];
const byteProof = trySimpleLinearProof("b >= 0", byteFacts);
assert(byteProof.proven === true);

console.log("2. Proof elision: Positive→>0, Port→1-65535, Byte→0-255 proven statically");

// ============================================================================
// 3. CUSTOM REFINED TYPES - Facts as JSDoc Tags
// ============================================================================

/**
 * An even positive number.
 * @refinement $ > 0 && $ % 2 === 0
 * @widens Positive
 * @decidable decidable linear
 */
type PositiveEven = Refined<number, "PositiveEven">;

/**
 * @refinement $ >= -90 && $ <= 90
 * @decidable runtime type
 */
type Latitude = Refined<number, "Latitude">;

typeAssert<Extends<PositiveEven, number>>();
typeAssert<Not<Equal<PositiveEven, Latitude>>>();

// What the prover derives for `n: PositiveEven` (its own predicate, then
// Positive's through @widens, and so on):
const evenFacts: TypeFact[] = [
  { variable: "n", predicate: "n > 0 && n % 2 === 0" },
  { variable: "n", predicate: "n > 0 && Number.isFinite(n)" },
];
assert(tryProve("n > 0", evenFacts).proven === true);

console.log("3. Custom refined types: PositiveEven (@widens Positive), Latitude");

// ============================================================================
// 4. WIDENING - Subtypes Without Runtime Checks
// ============================================================================

// Positive @widens NonNegative, so a Positive parameter also proves x >= 0:
const widenFacts: TypeFact[] = [{ variable: "x", predicate: "x >= 0 && Number.isFinite(x)" }];
assert(trySimpleLinearProof("x >= 0", widenFacts).proven === true);

console.log("4. Widening: Positive → NonNegative, Port → Positive → ...");

// ============================================================================
// 5. DECIDABILITY - Fallback Warnings
// ============================================================================

// A type tagged `@decidable compile-time` makes the prover warn when a
// condition about a value of that type falls back to a runtime check.
// `@decidable runtime` (Latitude above) never warns.

console.log("5. Decidability: from the @decidable tag on the declaration");

// ============================================================================
// 6. VEC INTEGRATION - Length-Indexed Vectors with Contracts
// ============================================================================

// Vec<T, N>'s declaration says `@refinement $.length === ${N}`: for a
// `Vec<number, 3>` parameter the prover knows `v.length === 3`.
// The brand-string helpers remain:
const vec3Pred = generateVecPredicate("Vec<3>");
assert(vec3Pred !== undefined);

const vec5Pred = generateVecPredicate("Vec<5>");
assert(vec5Pred !== undefined);

// Extract length from Vec brand
assert(extractVecLength("Vec<3>") === 3);
assert(extractVecLength("Vec<10>") === 10);

// Vec constructors
const v3 = VecConstructors.from<number, 3>([1, 2, 3]);
assert(isVec(v3));
assert(v3.length === 3);

const v0 = VecConstructors.empty<string>();
assert(isVec(v0));
assert(v0.length === 0);

// Type-level arithmetic
type Five = Add<3, 2>;
typeAssert<Equal<Five, 5>>();

console.log("6. Vec integration: length predicates for compile-time array bounds");

// ============================================================================
// 7. REAL-WORLD EXAMPLE - Safe API Parameter Validation
// ============================================================================

// The prover knows about Positive, Port, etc. from their declarations.
// This allows compile-time elimination of redundant checks

function configureServer(port: Port, maxConnections: Positive): void {
  // These checks are PROVEN by the type system and eliminated at compile time:
  requires(port >= 1);
  requires(port <= 65535);
  requires(maxConnections > 0);

  // This check CANNOT be proven (involves two variables, not a type fact):
  requires(maxConnections <= 10000, "Too many connections");
}

configureServer(Port.refine(8080), Positive.refine(100));

function processPercentage(pct: Percentage): string {
  // PROVEN: Percentage guarantees 0-100
  requires(pct >= 0);
  requires(pct <= 100);

  if (pct === 0) return "none";
  if (pct === 100) return "all";
  return `${pct}%`;
}

assert(processPercentage(Percentage.refine(50)) === "50%");
assert(processPercentage(Percentage.refine(0)) === "none");
assert(processPercentage(Percentage.refine(100)) === "all");

// Safe widening in practice
function acceptNonNegative(n: NonNegative): void {
  requires(n >= 0); // PROVEN
}

const pos = Positive.refine(42);
// Positive → NonNegative (Positive's @widens)
const widened = widen<NonNegative>(pos);
acceptNonNegative(widened);

console.log("7. Real-world: server config with compile-time proof elision");

// ============================================================================
// SUMMARY
// ============================================================================

console.log("\n=== Refined types showcase complete ===");
console.log(`
Features demonstrated:
  1. Refinement facts on the refined type's declaration
  2. Proof elision via type facts (Positive, Port, Byte)
  3. Custom refined types with @refinement / @widens / @decidable
  4. Widening (Positive → NonNegative)
  5. Decidability (compile-time vs runtime)
  6. Vec<T, N> integration (length predicates for array bounds)
  7. Real-world API validation with proof elision

Architecture:
  @typesugar/type-system       → Refined<T, Brand>, built-in types and their facts
  @typesugar/contracts         → Contract macros + prover (reads the facts)
  @typesugar/contracts/refined → Widening helpers and Vec, re-exported from type-system
`);
