//! @derive
//! Auto-generate typeclass instances + operator overloading

import "typesugar/required";
import { derive, Eq, Clone, Debug, summon } from "typesugar";
// Opt this file into Eq's operator syntax (PEP-052) — without this import,
// === stays the native, unrewritten operator.
import "@typesugar/std/syntax/eq/ops";

// @derive() generates typeclass instances at compile time.
// With Eq derived, === is rewritten to use structural equality!
// 👀 Check JS Output — each derived instance becomes a companion property on the class

/** @derive(Eq, Clone, Debug) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}

const p1 = new Point(1, 2);
const p2 = new Point(1, 2);
const p3 = new Point(3, 4);

// Operator overloading: === compiles to Point.Eq.equals()
console.log("p1 === p2:", p1 === p2); // true
console.log("p1 === p3:", p1 === p3); // false

// summon() retrieves the derived instance. The Clone imported here is both the
// derive marker and the Clone typeclass, so the copy is typed as a Point.
const cloneTC = summon<Clone<Point>>();
const p1Copy = cloneTC.clone(p1);
console.log("clone(p1):", p1Copy);
console.log("clone === original:", p1Copy === p1); // true (same values, compared by Point.Eq)

// Debug instance — developer-facing string representation
const debugTC = summon<Debug<Point>>();
console.log("debug(p1):", debugTC.debug(p1));
// Output: "Point { x: 1, y: 2 }"

// Try: add a z field to Point and watch the derived === comparison expand
