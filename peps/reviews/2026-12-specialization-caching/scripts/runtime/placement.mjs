// Where the copy stands: node placement.mjs [rounds=7]. A call inside a function, as typesugar writes it today (the copy is
// made in the block of the call, each time the block runs), against one copy in the module and against passing the instance.
import { execFileSync } from "node:child_process";
import os from "node:os";
const P = "({ equals: (a, b) => a === b })",
  B = (s) => `{ for (const x of items) if (${s}) return x; return undefined; }`;
const src = {
  passed: `const f = (items, t, E) => ${B("E.equals(x, t)")}; const one = (xs, t) => f(xs, t, E0), two = (xs, t) => f(xs, t, E1);`,
  block: `const one = (xs, t) => { const f = (items, t) => ${B("x === t")}; return f(xs, t); }, two = (xs, t) => { const f = (items, t) => ${B("x.id === t.id")}; return f(xs, t); };`,
  module: `const f0 = (items, t) => ${B("x === t")}, f1 = (items, t) => ${B("x.id === t.id")}; const one = (xs, t) => f0(xs, t), two = (xs, t) => f1(xs, t);`,
};
if (process.argv[2] === "one") {
  const [how, size, k] = process.argv.slice(3),
    n0 = +size;
  const { one, two } = new Function(
    `const E0 = ${P}, E1 = { equals: (a, b) => a.id === b.id }; ${src[how]} return { one, two };`
  )();
  const A = [0, 1, 2, 3].map((o) => Array.from({ length: n0 }, (_, i) => i + o)),
    Z = A.map((a) => a.map((id) => ({ id })));
  let sink = 0;
  const r1 = (n) => {
    for (let i = 0; i < n; i++) {
      const a = A[i & 3];
      if (one(a, a[n0 - 1]) === -1) sink++;
    }
  };
  const r2 = (n) => {
    for (let i = 0; i < n; i++) {
      const a = Z[i & 3];
      if (two(a, a[n0 - 1]) === null) sink++;
    }
  };
  const t = (f, n) => {
    const s = process.hrtime.bigint();
    f(n);
    return Number(process.hrtime.bigint() - s);
  };
  const cold = t(r1, 100) / 100;
  const until = performance.now() + 60;
  while (performance.now() < until) {
    r1(50);
    if (k === "2") r2(50);
  }
  let n = 1;
  while (t(r1, n) < 12e6) n *= 2;
  const s = [];
  for (let i = 0; i < 9; i++) s.push(t(r1, n) / n);
  console.log(JSON.stringify([cold, s.sort((a, b) => a - b)[4]]));
  process.exit();
}
const rounds = +(process.argv[2] ?? 7),
  med = (a) => a.sort((x, y) => x - y)[a.length >> 1].toFixed(1);
console.log(
  `${process.version}, load ${os.loadavg()[0].toFixed(1)}; ns a call, median (range) of ${rounds} processes\n| items | instances | when | passed | copy in the block | copy in the module |\n|--:|--:|---|--:|--:|--:|`
);
for (const size of [1, 5, 100])
  for (const k of [1, 2]) {
    const r = { passed: [], block: [], module: [] };
    for (let i = 0; i < rounds; i++)
      for (const h of Object.keys(r))
        r[h].push(JSON.parse(execFileSync(process.execPath, [process.argv[1], "one", h, size, k])));
    ["first 100", "hot"].forEach((w, j) =>
      console.log(
        `| ${size} | ${k} | ${w} | ${Object.values(r)
          .map((v) => {
            const a = v.map((x) => x[j]);
            return `${med(a)} (${a[0].toFixed(1)}-${a.at(-1).toFixed(1)})`;
          })
          .join(" | ")} |`
      )
    );
  }
