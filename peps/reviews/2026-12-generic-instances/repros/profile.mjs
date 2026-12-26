// Inclusive time of named functions in a V8 CPU profile, counted once per stack.
import fs from "node:fs"; import path from "node:path";
const names = process.argv[3].split(",");
const dir = process.argv[2]; const p = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0])));
const byId = new Map(p.nodes.map((n) => [n.id, n])); const parent = new Map(); for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
const incl = new Map(); let total = 0;
p.samples.forEach((s, i) => { const dt = p.timeDeltas[i] / 1000; total += dt; const seen = new Set();
  for (let id = s; id; id = parent.get(id)) seen.add(byId.get(id).callFrame.functionName);
  const f = byId.get(s).callFrame.functionName; if (f === "(idle)" || f === "(program)") return; for (const k of seen) incl.set(k, (incl.get(k) ?? 0) + dt); });
console.log(dir, "total", total.toFixed(0), "ms");
for (const n of names) if (incl.has(n)) console.log("  ", n.padEnd(34), incl.get(n).toFixed(0), "ms", ((100 * incl.get(n)) / total).toFixed(1) + "%");
