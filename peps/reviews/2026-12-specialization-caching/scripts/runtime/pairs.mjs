// Two types through one function, for every ordered pair of instances: node pairs.mjs <node> <out.json> [rounds=1]
// The first type's calls are timed. The ratio is passing the instance / a copy (above 1: the copy is
// faster), for a copy with the methods written in, which typesugar makes, and for one that names the instance.
// `node pairs.mjs table <out.json>...` prints the tables again.
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { cases } from "./cases.mjs";
const sizes = { find: 20, evaluate: 20, sort: 20, eqSet: 20, show: 1, lift2: 1 };
if (process.argv[2] === "table")
  for (const f of process.argv.slice(3)) print(JSON.parse(fs.readFileSync(f, "utf8")));
else {
  const [node, out, rounds = "1"] = process.argv.slice(2),
    here = new URL(".", import.meta.url).pathname,
    jobs = [],
    res = {};
  for (const [c, size] of Object.entries(sizes)) {
    const ns = Object.keys(cases[c].insts);
    for (const a of ns)
      for (const b of ns)
        for (const how of ["dict", "bound", "inline"])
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
  print(JSON.parse(fs.readFileSync(out, "utf8")));
}
function print({ node, load, res }) {
  const best = (a) => Math.min(...a.map((x) => x.hot)),
    q = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(2);
  console.log(
    `\n${node}, load ${load.map((l) => l.toFixed(0)).join(" to ")}\n| function | types | pairs | names it: median | 10%-90% | ns saved, median | written in: median | 10%-90% |\n|---|---|--:|--:|--:|--:|--:|--:|`
  );
  for (const [c, size] of Object.entries(sizes))
    for (const kind of ["one", "two, number is one", "two others"]) {
      const r = { inline: [], bound: [] },
        saved = [];
      for (const k of Object.keys(res).filter((k) => k.startsWith(`${c} ${size} dict `))) {
        const names = k.split(" ")[3].split(",");
        if (
          kind !==
          (names.length === 1
            ? "one"
            : names.includes("number")
              ? "two, number is one"
              : "two others")
        )
          continue;
        for (const h of ["inline", "bound"])
          if (res[k.replace("dict", h)]) r[h].push(best(res[k]) / best(res[k.replace("dict", h)]));
        saved.push(best(res[k]) - best(res[k.replace("dict", "bound")]));
      }
      if (!saved.length) continue;
      for (const a of [r.inline, r.bound, saved]) a.sort((x, y) => x - y);
      const cells = (a) => (a.length ? `${q(a, 0.5)} | ${q(a, 0.1)}-${q(a, 0.9)}` : " | ");
      console.log(
        `| ${c} | ${kind} | ${saved.length} | ${cells(r.bound)} | ${q(saved, 0.5)} | ${cells(r.inline)} |`
      );
    }
}
