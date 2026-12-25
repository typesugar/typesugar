// One file edited between two processes that share a disk cache, and `typesugar run`: node edits.mjs <built checkout> [rounds=3] [run: only the last part]
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const repo = path.resolve(process.argv[2]),
  n = +(process.argv[3] ?? 3),
  disk = `${import.meta.dirname}/disk.mjs`,
  S = fs.mkdtempSync(path.join(os.tmpdir(), "ed-")),
  show = (a) => {
    a.sort((x, y) => x - y);
    return `${a[a.length >> 1].toFixed(0)} (${a[0].toFixed(0)}-${a.at(-1).toFixed(0)})`;
  };
console.log(
  `${process.version}, load ${os.loadavg()[0].toFixed(1)}; ms, median of ${n} (range)\n| project | edited file | no cache | cache, after the edit |\n|---|---|--:|--:|`
);
for (const [d, f] of process.argv[4] === "run"
  ? []
  : [
      ["packages/fp", "src/io/io-app.ts"],
      ["packages/fp", "src/typeclasses/eq.ts"],
      ["packages/std", "src/extensions/number.ts"],
      ["packages/std", "src/typeclasses/index.ts"],
    ]) {
  const dir = `${repo}/${d}`,
    off = [],
    on = [];
  const one = (mode, cache, e) =>
    JSON.parse(
      execFileSync(process.execPath, [disk, repo, "one", dir, mode, cache, "0", e], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
        .trim()
        .split("\n")
        .pop()
    ).expand;
  for (let i = 0; i < n; i++) {
    const c = `${S}/${path.basename(d)}${i}${path.basename(f)}`;
    one("cold", c, "-");
    off.push(one("off", "-", `${dir}/${f}`));
    on.push(one("edit", c, `${dir}/${f}`));
  }
  console.log(`| ${d} | ${f} | ${show(off)} | ${show(on)} |`);
}
const app = "examples/dry-runs/parser-compiler/src/main.ts",
  cli = `${repo}/packages/transformer/dist/cli.js`,
  run = (...a) => {
    const t = performance.now();
    spawnSync(process.execPath, [cli, "run", app, ...a], { cwd: repo });
    return performance.now() - t;
  };
const plain = [],
  warm = [];
run("--cache", `${S}/run`);
for (let i = 0; i < n; i++) {
  plain.push(run());
  warm.push(run("--cache", `${S}/run`));
}
console.log(`\ntypesugar run ${app}: ${show(plain)}; with a warm --cache: ${show(warm)}`);
fs.rmSync(S, { recursive: true });
