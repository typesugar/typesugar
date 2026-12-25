// What the disk transform cache saves where it is used: node disk.mjs <built checkout> [rounds=3]
// Each measurement is a fresh process that expands every file of a project through the pipeline, as a bundler plugin does.
// off: no disk cache; cold: writes one; warm: every file from it; edit: one file that others import has changed (then restored).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const repo = path.resolve(process.argv[2]);
const projects = {
  fp: ["packages/fp", "src/typeclasses/eq.ts"],
  std: ["packages/std", "src/typeclasses/index.ts"],
  graph: ["packages/graph", "src/types.ts"],
  "effect-service": ["examples/dry-runs/effect-service", null],
};
if (process.argv[3] === "one") {
  const [dir, mode, cache, strict, edited] = process.argv.slice(4),
    t0 = performance.now();
  const ts = createRequire(`${repo}/packages/transformer/package.json`)("typescript"),
    { TransformationPipeline } = await import(
      pathToFileURL(`${repo}/packages/transformer/dist/pipeline.js`)
    );
  const t1 = performance.now(),
    cpu0 = process.cpuUsage(),
    config = `${dir}/tsconfig.json`,
    c = ts.parseJsonConfigFileContent(
      ts.readConfigFile(config, ts.sys.readFile).config,
      ts.sys,
      dir
    );
  const files = c.fileNames.filter((f) => !/\.(test|d)\.tsx?$/.test(f));
  const text =
    edited && edited !== "-"
      ? ts.sys.readFile(edited) + "\nexport interface EditedByTheBenchmark { a: number }\n"
      : undefined;
  const readFile = (f) =>
    text !== undefined && path.normalize(f) === edited ? text : ts.sys.readFile(f);
  const p = new TransformationPipeline(
    { ...c.options, noEmit: false, composite: false, incremental: false },
    files,
    { readFile, diskCache: mode === "off" ? false : cache, cacheDir: false, strict: strict === "1" }
  );
  await p.initHasher?.();
  await new Promise((r) => setTimeout(r, 30));
  const t2 = performance.now();
  let errors = 0,
    changed = 0;
  const out = [];
  for (const f of files) {
    const r = p.transform(f);
    errors += r.diagnostics.length;
    changed += r.changed ? 1 : 0;
    out.push(r.code);
  }
  if (strict === "1") p.strictTypecheck();
  const t3 = performance.now();
  p.cleanup();
  const cpu = process.cpuUsage(cpu0);
  const { createHash } = await import("node:crypto");
  console.log(
    JSON.stringify({
      files: files.length,
      changed,
      errors,
      load: t1 - t0,
      expand: t3 - t2,
      cpu: (cpu.user + cpu.system) / 1000,
      save: performance.now() - t3,
      hash: createHash("sha1").update(out.join("\0")).digest("hex").slice(0, 8),
    })
  );
  process.exit();
}
const rounds = +(process.argv[3] ?? 3),
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tsgr-cache-")),
  med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
console.log(
  `${process.version}, load ${os.loadavg()[0].toFixed(1)}, ${rounds} rounds; ms to expand all files: median (range), and CPU ms\n| project | files (changed by macros) | check afterwards | off | cold | warm | one edit | same output |\n|---|--:|---|--:|--:|--:|--:|---|`
);
for (const [name, [d, e]] of Object.entries(projects))
  for (const strict of ["0", "1"]) {
    const r = { off: [], cold: [], warm: [], edit: [] };
    const dir = `${repo}/${d}`;
    let info;
    for (let i = 0; i < rounds; i++)
      for (const m of Object.keys(r)) {
        if (m === "edit" && !e) continue;
        const cache = path.join(tmp, `${name}${strict}${i}`);
        info = JSON.parse(
          execFileSync(
            process.execPath,
            [
              process.argv[1],
              repo,
              "one",
              dir,
              m,
              cache,
              strict,
              m === "edit" ? `${dir}/${e}` : "-",
            ],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
          )
            .trim()
            .split("\n")
            .pop()
        );
        r[m].push(info);
      }
    const cell = (a) =>
      a.length
        ? `${med(a.map((x) => x.expand)).toFixed(0)} (${Math.min(...a.map((x) => x.expand)).toFixed(0)}-${Math.max(...a.map((x) => x.expand)).toFixed(0)}), ${med(a.map((x) => x.cpu)).toFixed(0)}`
        : "";
    const same =
      new Set([...r.off, ...r.cold, ...r.warm].map((x) => `${x.hash} ${x.errors}`)).size === 1;
    console.log(
      `| ${name} | ${r.off[0].files} (${r.off[0].changed}) | ${strict === "1" ? "strict" : "no"} | ${Object.values(r).map(cell).join(" | ")} | ${same ? "yes" : "NO"} |`
    );
  }
fs.rmSync(tmp, { recursive: true });
