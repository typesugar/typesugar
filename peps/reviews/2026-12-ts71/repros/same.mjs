// Compares two `typesugar check` logs error by error. usage: node same.mjs <5.9 log> <7.1 log>
import fs from "node:fs"; import path from "node:path";
const read = (f) => { const t = fs.readFileSync(f, "utf8").replaceAll("\x1b", "").replace(/\[\d+m/g, ""), out = []; for (const m of t.matchAll(/^(.*?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/gm)) out.push({ k: `${path.basename(m[1])}(${m[2]},${m[3]}): ${m[5]}`, t: m[6], s: m[4] }); return { out, t }; };
const [a, b] = process.argv.slice(2).map(read), left = b.out.slice(), only = [], text = [], sev = [];
for (const d of a.out) { let i = left.findIndex((x) => x.k === d.k && x.t === d.t); if (i < 0) { i = left.findIndex((x) => x.k === d.k); if (i >= 0) text.push([d.k, d.t, left[i].t]); } if (i < 0) only.push(d); else { if (left[i].s !== d.s) sev.push(`${d.k.split(": ")[1]} ${d.s}->${left[i].s}`); left.splice(i, 1); } }
const err = (x) => `${x.out.filter((d) => d.s === "error").length} errors, ${x.out.filter((d) => d.s === "warning").length} warnings`;
console.log(`5.9 ${err(a)} | 7.1 ${err(b)} | only 5.9 ${only.length} | only 7.1 ${left.length} | same place, other text ${text.length} | other severity ${sev.length}${sev.length ? " (" + Object.entries(Object.groupBy(sev, (x) => x)).map(([k, v]) => `${v.length} × ${k}`).join(", ") + ")" : ""}`);
for (const d of only) console.log("  only 5.9:", d.k, d.t.slice(0, 200)); for (const d of left) console.log("  only 7.1:", d.k, d.t.slice(0, 200)); for (const [k, x, y] of text) console.log("  text:", k, "\n    5.9:", x.slice(0, 260), "\n    7.1:", y.slice(0, 260));
