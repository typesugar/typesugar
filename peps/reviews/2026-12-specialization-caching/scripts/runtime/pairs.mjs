// Two types through one function, for every ordered pair of instances: node pairs.mjs <node> <out.json> [rounds=1]
// The first type's calls are timed. A pair's ratio is passing the instance / a copy that names it (above 1: the copy is faster).
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { cases } from "./cases.mjs";
const [node, out, rounds = "1"] = process.argv.slice(2),
  here = new URL(".", import.meta.url).pathname,
  jobs = [],
  res = {};
const sizes = { find: 20, evaluate: 20, sort: 20, eqSet: 20, show: 1, lift2: 1 };
for (const [c, size] of Object.entries(sizes)) {
  const ns = Object.keys(cases[c].insts);
  for (const a of ns)
    for (const b of ns)
      for (const how of ["dict", "bound"])
        for (let r = 0; r < +rounds; r++)
          jobs.push([c, size, how, a === b ? `${a},` : `${a},${b}`]);
}
for (const j of jobs) j[3] = j[3].replace(/,$/, "");
jobs.sort(() => Math.random() - 0.5);
const load = os.loadavg()[0];
await Promise.all(
  [0, 1, 2, 3].map(async () => {
    for (let j; (j = jobs.pop()); )
      await new Promise((ok, no) =>
        execFile(node, [`${here}one.mjs`, ...j.map(String)], (e, o) => {
          if (e) return no(e);
          (res[j.join(" ")] ??= []).push(JSON.parse(o));
          ok();
        })
      );
  })
);
fs.writeFileSync(
  out,
  JSON.stringify({
    node: execFileSync(node, ["-v"], { encoding: "utf8" }).trim(),
    load: [load, os.loadavg()[0]],
    res,
  })
);
const best = (a) => Math.min(...a.map((x) => x.hot)),
  q = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
console.log(
  `${execFileSync(node, ["-v"], { encoding: "utf8" }).trim()}, load ${load.toFixed(1)}, size: ${JSON.stringify(sizes)}\n| case | types | pairs | passed / copy: median | 10%-90% | worst | copy saves, ns a call: median, 90% |\n|---|--:|--:|--:|--:|--:|--:|`
);
for (const [c, size] of Object.entries(sizes))
  for (const two of [false, true]) {
    const r = [],
      d = [];
    for (const k of Object.keys(res).filter(
      (k) => k.startsWith(`${c} ${size} dict `) && k.includes(",") === two
    )) {
      const x = best(res[k]),
        y = best(res[k.replace("dict", "bound")]);
      r.push(x / y);
      d.push(x - y);
    }
    r.sort((a, b) => a - b);
    d.sort((a, b) => a - b);
    console.log(
      `| ${c} | ${two ? 2 : 1} | ${r.length} | ${q(r, 0.5).toFixed(2)} | ${q(r, 0.1).toFixed(2)}-${q(r, 0.9).toFixed(2)} | ${r.at(-1).toFixed(2)} | ${q(d, 0.5).toFixed(1)}, ${q(d, 0.9).toFixed(1)} |`
    );
  }
