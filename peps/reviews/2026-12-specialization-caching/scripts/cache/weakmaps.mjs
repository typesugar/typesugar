// node weakmaps.mjs <built checkout>: what each WeakMap saved over fp, std and the contracts example (see weakmaps.cjs)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SourceMap } from "node:module";
const repo = path.resolve(process.argv[2]),
  here = import.meta.dirname,
  S = fs.mkdtempSync(path.join(os.tmpdir(), "wm-")),
  maps = new Map();
const where = (s) => {
  const [, f, l, c] = s.match(/^(.*):(\d+):(\d+)$/) ?? [, s, 1, 1];
  try {
    const m =
      maps.get(f) ??
      maps.set(f, new SourceMap(JSON.parse(fs.readFileSync(`${repo}/${f}.map`, "utf8")))).get(f);
    const e = m.findEntry(l - 1, c - 1);
    const line = fs
      .readFileSync(path.resolve(path.dirname(`${repo}/${f}`), e.originalSource), "utf8")
      .split("\n")[e.originalLine];
    return `${path.relative(repo, path.resolve(path.dirname(`${repo}/${f}`), e.originalSource))} ${line.match(/(?:const|let|readonly|private|static|this\.)\s*(\w+)\s*[:=]/)?.[1] ?? line.trim().slice(0, 40)}`;
  } catch {
    const text = fs.readFileSync(`${repo}/${f}`, "utf8").split("\n")[l - 1] ?? "";
    return `${f.replace(/chunk-\w+/, "chunk")} ${text.match(/(\w+)\s*=\s*(?:\/\*.*\*\/ )?new WeakMap/)?.[1] ?? ""}`;
  }
};
for (const d of process.argv.length > 3
  ? process.argv.slice(3)
  : ["packages/fp", "packages/std", "packages/graph"]) {
  const out = `${S}/${path.basename(d)}.json`;
  const r = spawnSync(
    process.execPath,
    [
      "-r",
      `${here}/weakmaps.cjs`,
      `${here}/disk.mjs`,
      repo,
      "one",
      path.resolve(repo, d),
      "off",
      "-",
      "0",
      "-",
    ],
    { encoding: "utf8", env: { ...process.env, WEAKMAPS_OUT: out } }
  );
  const sites = JSON.parse(fs.readFileSync(out, "utf8"));
  console.log(
    `\n${d}: ${r.stdout.trim().split("\n").pop()}\n${sites.length} WeakMap sites; ${sites.filter((s) => s.saved >= 1).length} saved at least 1 ms\n| ms saved | hits | misses | ms spent filling | cache |\n|--:|--:|--:|--:|---|`
  );
  for (const s of sites.filter((s) => s.saved >= 1))
    console.log(
      `| ${s.saved.toFixed(0)} | ${s.hits} | ${s.misses} | ${s.ms.toFixed(1)} | ${where(s.site)} |`
    );
  console.log(
    `never hit: ${sites
      .filter((s) => !s.hits)
      .map((s) => where(s.site).split(" ").pop())
      .join(", ")}`
  );
}
