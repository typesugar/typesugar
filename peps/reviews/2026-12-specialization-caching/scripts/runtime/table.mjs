// node table.mjs <run.json>...: ns per call, median of processes (min-max), and each copy against passing the instance
import fs from "node:fs";
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1],
  f = (x) => (x >= 100 ? x.toFixed(0) : x.toPrecision(3));
for (const p of process.argv.slice(2)) {
  const d = JSON.parse(fs.readFileSync(p));
  console.log(`\n## ${d.node}, ${d.cpu}, load ${d.load.map((l) => l[0].toFixed(1)).join(" to ")}`);
  for (const key of ["hot", "cold100", "cold1"]) {
    console.log(
      `\n${key}\n| case | size | instances | passed | bound | written in | bound/passed | written in/passed |\n|---|--:|--:|--:|--:|--:|--:|--:|`
    );
    for (const k of Object.keys(d.res)
      .filter((k) => k.includes(" dict "))
      .sort()) {
      const v = ["dict", "bound", "inline"].map((h) =>
        d.res[k.replace("dict", h)].map((r) => r[key])
      );
      if (key !== "hot" && !k.endsWith(" 1")) continue;
      const [c, n, , i] = k.split(" ");
      console.log(
        `| ${c} | ${n} | ${i} | ${v.map((a) => `${f(med(a))} (${f(Math.min(...a))}-${f(Math.max(...a))})`).join(" | ")} | ${(med(v[1]) / med(v[0])).toFixed(2)} | ${(med(v[2]) / med(v[0])).toFixed(2)} |`
      );
    }
  }
}
