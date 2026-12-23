// PEP-072's table of results by project, from the rounds in <dir>. usage: node table.mjs <dir>
import fs from "node:fs";
const d = process.argv[2], by = {};
for (const f of fs.readdirSync(d)) { const m = /^(.*)\.(\d+)\.ts6\.json$/.exec(f); if (m) (by[m[1]] ??= []).push(["ts6", "ts7"].map((e) => JSON.parse(fs.readFileSync(`${d}/${m[1]}.${m[2]}.${e}.json`)))); }
const mid = (a) => { a = [...a].sort((x, y) => x - y); const h = a.length >> 1; return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2; };
const whole = (k) => ({ phases: p }) => p.cold[k] + p.check[k], edit = (k) => ({ phases: p }) => [1, 2, 3, 4].reduce((n, i) => n + p[`edit${i}`][k] + p[`edit${i}check`][k], 0) / 4;
const rows = Object.entries(by).map(([n, ps]) => { const r = (f) => ps.map(([a, b]) => f(b) / f(a)), q = r(whole("cpu")); return { n, files: ps[0][0].files, ch: ps[0][0].changed, pairs: ps.length, cpu: mid(q), lo: Math.min(...q), hi: Math.max(...q), wall: mid(r(whole("wall"))), ec: mid(r(edit("cpu"))), ew: mid(r(edit("wall"))), a: Math.round(mid(ps.map(([x]) => edit("wall")(x)))), b: Math.round(mid(ps.map(([, y]) => edit("wall")(y)))), more: ps.map(([x, y]) => edit("wall")(y) - edit("wall")(x)) }; }).sort((x, y) => x.cpu - y.cpu);
for (const r of rows) console.log(`| ${r.n} | ${r.files} | ${r.ch} | ${r.cpu.toFixed(2)} (${r.lo.toFixed(2)}–${r.hi.toFixed(2)}) | ${r.wall.toFixed(2)} | ${r.ec.toFixed(2)} | ${r.ew.toFixed(2)} (${r.a} → ${r.b} ms) |`);
const over = (k, t = 1.005) => rows.filter((r) => r[k] >= t).map((r) => `${r.n} ${r[k].toFixed(2)}`);
for (const k of ["cpu", "wall", "ec", "ew"]) console.log(k, "above:", over(k).length, over(k).join(", "));
const w = rows.map((r) => [r.n, Math.round(mid(r.more)), Math.round(Math.max(...r.more))]); console.log("edit ms more, median", w.sort((a, b) => b[1] - a[1]).slice(0, 3).join(" | "), "worst round", w.sort((a, b) => b[2] - a[2]).slice(0, 3).join(" | "), "pairs", rows.map((r) => r.pairs).join(""));
