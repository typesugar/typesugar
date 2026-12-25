//! Design by Contract
//! requires:, ensures: and assert: blocks become runtime checks

import "typesugar/required";
import "@typesugar/contracts";
import { forall, requires, PreconditionError } from "@typesugar/contracts";
import { comptime } from "typesugar";
import "@typesugar/contracts/syntax";

const MAX_BALANCE = comptime(() => 1_000_000);

// requires: is checked on entry, ensures: on return. Amounts are whole cents:
// with fractions, rounding could make the sums differ.
// 👀 Check JS Output: label blocks become if-throw statements
function transfer(from: number, to: number, amount: number): [number, number] {
  requires: { amount > 0; amount <= from; }
  ensures: { result[0] + result[1] === from + to; }
  return [from - amount, to + amount];
}

// Happy path
const [fromBal, toBal] = transfer(1000, 500, 200);
console.log("Transfer:", fromBal, "→", toBal);

// Contract violations throw PreconditionError
try {
  transfer(100, 500, -50);
} catch (e: any) {
  console.log("\nNegative amount:", e.message);
}

try {
  transfer(100, 500, 200);
} catch (e: any) {
  console.log("Insufficient:", e.message);
}

// assert: checks a condition at one point of the body, in any of its blocks
function average(values: number[]): number {
  let sum = 0;
  for (const value of values) {
    assert: { (Number.isFinite(value), "every value must be finite"); }
    sum += value;
  }
  return values.length === 0 ? 0 : sum / values.length;
}

console.log("\nAverage:", average([1, 2, 3]));
try {
  average([1, NaN]);
} catch (e: any) {
  console.log("Not finite:", e.message);
}

// forall: a condition about every element. It reads them all, so it costs O(n)
function total(prices: readonly number[]): number {
  requires: { (forall(prices, (p) => p >= 0), "no price may be negative"); }
  return prices.reduce((sum, p) => sum + p, 0);
}

console.log("\nTotal:", total([2, 3.5]));
try {
  total([2, -1]);
} catch (e: any) {
  console.log("Negative price:", e.message);
}

// Inline contracts for quick validation
function createPort(port: number) {
  requires(port >= 1 && port <= 65535, `Invalid port: ${port}`);
  return port;
}

console.log("\nPort:", createPort(8080));
console.log("Max:", MAX_BALANCE);

// In production: contracts.mode = "none" strips ALL checks
// Try: swap the requires: conditions and see which fires first
