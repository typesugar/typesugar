// Cost at run time of the ways a comparison can be emitted: on two sets, and on two numbers, where the instance itself
// costs almost nothing and what is left is the cost of reaching it.
import { eqNumber, eqSet, eqString } from "@typesugar/std";
const a = new Set(["red", "green", "blue"]), b = new Set(["blue", "green", "red"]);
const byHand = (x, y) => { if (x.size !== y.size) return false; for (const v of x) if (!y.has(v)) return false; return true; };
const eager = eqSet(eqString);
let first, firstNumber, viaFunction;
const get = () => (viaFunction ??= eqSet(eqString));
const nums = Float64Array.from({ length: 1024 }, (_, i) => i % 7);
const ways = {
  "sets: constant": [2e6, () => eager.equals(a, b)],
  "sets: built on first use, ??=": [2e6, () => (first ??= eqSet(eqString)).equals(a, b)],
  "sets: built on first use, in a function": [2e6, () => get().equals(a, b)],
  "sets: built at each call": [2e6, () => eqSet(eqString).equals(a, b)],
  "sets: by hand, size and has()": [2e6, () => byHand(a, b)],
  "numbers: constant": [2e7, (i) => eqNumber.equals(nums[i & 1023], nums[(i + 7) & 1023])],
  "numbers: built on first use, ??=": [2e7, (i) => (firstNumber ??= eqNumber).equals(nums[i & 1023], nums[(i + 7) & 1023])],
};
const out = Object.fromEntries(Object.keys(ways).map((k) => [k, []]));
let sink = 0;
for (let r = 0; r < 11; r++) for (const [k, [n, f]] of Object.entries(ways)) {
  const t = process.hrtime.bigint(); for (let i = 0; i < n; i++) if (f(i)) sink++;
  out[k].push(Number(process.hrtime.bigint() - t) / n);
}
for (const [k, v] of Object.entries(out)) { v.sort((p, q) => p - q); console.log(k.padEnd(42), v[5].toFixed(2), "ns", `(${v[0].toFixed(2)}-${v[10].toFixed(2)})`); }
console.log(sink, process.version);
