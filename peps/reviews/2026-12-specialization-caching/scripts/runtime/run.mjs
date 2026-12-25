// All cases on one node binary, 3 processes at a time, rounds in random order: node run.mjs <node> <out.json> [rounds=5]
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { cases } from "./cases.mjs";
const [node, out, rounds = "5"] = process.argv.slice(2),
  here = new URL(".", import.meta.url).pathname;
const jobs = [];
for (const [c, d] of Object.entries(cases))
  for (const n of d.sizes)
    for (const how of ["dict", "bound", "inline"])
      for (const k of [1, 2, 4, 8])
        if (k <= Object.keys(d.insts).length)
          for (let r = 0; r < +rounds; r++) jobs.push([c, n, how, k]);
// The three variants must give the same results before any is timed.
for (const [c, d] of Object.entries(cases))
  for (const n of d.sizes) {
    const k = Math.min(8, Object.keys(d.insts).length);
    const r = ["dict", "bound", "inline"].map((h) =>
      execFileSync(node, [`${here}one.mjs`, c, n, h, k, "check"], { encoding: "utf8" })
    );
    if (r[0] !== r[1] || r[0] !== r[2])
      throw new Error(`${c} ${n}: variants differ\n${r.join("")}`);
  }
jobs.sort(() => Math.random() - 0.5);
const load0 = os.loadavg(),
  res = {};
await Promise.all(
  [0, 1, 2].map(async () => {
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
  JSON.stringify(
    {
      node: execFileSync(node, ["-v"], { encoding: "utf8" }).trim(),
      cpu: os.cpus()[0].model,
      load: [load0, os.loadavg()],
      res,
    },
    null,
    0
  )
);
