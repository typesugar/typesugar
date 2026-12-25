// Cost at run time of the four ways a Set comparison can be emitted.
import { eqSet, eqString } from "@typesugar/std";
const a = new Set(["red", "green", "blue"]), b = new Set(["blue", "green", "red"]);
const hoisted = eqSet(eqString);
const inlined = (x, y) => { if (x.size !== y.size) return false; for (const v of x) if (!y.has(v)) return false; return true; };
const N = 5_000_000;
const ways = {
  "hoisted const, eqSet(eqString)": () => hoisted.equals(a, b),
  "built at each call, eqSet(eqString)": () => eqSet(eqString).equals(a, b),
  "hand-written, size and has()": () => inlined(a, b),
};
const med = (xs) => xs.sort((p, q) => p - q)[xs.length >> 1];
const out = Object.fromEntries(Object.keys(ways).map((k) => [k, []]));
let sink = 0;
for (let r = 0; r < 7; r++) for (const [k, f] of Object.entries(ways)) {
  const t = process.hrtime.bigint(); for (let i = 0; i < N; i++) if (f()) sink++;
  out[k].push(Number(process.hrtime.bigint() - t) / N);
}
for (const [k, v] of Object.entries(out)) console.log(k.padEnd(40), med(v).toFixed(1), "ns", `(${Math.min(...v).toFixed(1)}-${Math.max(...v).toFixed(1)})`);
console.log(sink, process.version);
