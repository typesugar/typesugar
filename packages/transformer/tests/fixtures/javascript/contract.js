import "typesugar/required";
import "@typesugar/contracts/syntax";
/** @typedef {import("@typesugar/type-system").Positive} Positive */

/**
 * @param {number} total
 * @param {number} ways
 * @returns {number}
 */
export function share(total, ways) {
  requires: { ways > 0; }
  return Math.floor(total / ways);
}
/** @param {Positive} n */
export const half = (n) => share(100, n);
/** @template T @param {readonly T[]} xs @param {(x: T) => boolean} ok @returns {T | undefined} */
export const find = (xs, ok) => xs.find(ok);
export const bad = share(10, 0);
half(-1);
