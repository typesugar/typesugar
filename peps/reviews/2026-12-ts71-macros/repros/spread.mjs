// How far the median of <n> pairs strays: each project's pairs are resampled, and the middle 90% of the medians compared with the median.
// usage: node spread.mjs <dir>
import fs from "node:fs";
const d = process.argv[2], by = {};
for (const f of fs.readdirSync(d)) { const m = /^(.*)\.(\d+)\.ts6\.json$/.exec(f); if (m) (by[m[1]] ??= []).push(["ts6", "ts7"].map((e) => JSON.parse(fs.readFileSync(`${d}/${m[1]}.${m[2]}.${e}.json`)).phases)); }
const mid = (a) => { a = [...a].sort((x, y) => x - y); const h = a.length >> 1; return a.length % 2 ? a[h] : (a[h - 1] + a[h]) / 2; };
const whole = (k) => (p) => p.cold[k] + p.check[k], edit = (k) => (p) => [1, 2, 3, 4].reduce((n, i) => n + p[`edit${i}`][k] + p[`edit${i}check`][k], 0) / 4;
for (const [name, f] of [["check cpu", whole("cpu")], ["check wall", whole("wall")], ["edit cpu", edit("cpu")], ["edit wall", edit("wall")]]) {
  const off = Object.entries(by).map(([n, pairs]) => { const r = pairs.map(([a, b]) => f(b) / f(a)), m = mid(r), s = Array.from({ length: 4000 }, () => mid(r.map(() => r[Math.floor(Math.random() * r.length)]))).sort((a, b) => a - b); return [n, Math.max(s[3800] - m, m - s[200]) / m]; }).sort((a, b) => a[1] - b[1]);
  const q = (x) => (100 * off[Math.floor(x * (off.length - 1))][1]).toFixed(1) + "%";
  console.log(name.padEnd(11), "median project", q(0.5), "| 90% of projects within", q(0.9), "| worst", off.at(-1)[0], q(1));
}
// The worst single round of an edit, in ms more than the baseline.
const worst = Object.entries(by).map(([n, ps]) => { const g = ps.map(([a, b]) => edit("wall")(b) - edit("wall")(a)); return [n, Math.round(mid(g)), Math.round(Math.max(...g))]; }).sort((a, b) => b[2] - a[2]);
console.log("edit, ms more: median / worst round", worst.slice(0, 5).map((w) => w.join(" ")).join(", "));
