// Lists every call that typesugar skips specializing (TS9602) in the repo's examples and in its packages' sources,
// with the source line, and counts the calls it did specialize.
//   node skipped.mjs <built checkout> <out.json>
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const repo = path.resolve(process.argv[2]),
  out = process.argv[3];
const ts = createRequire(`${repo}/packages/transformer/package.json`)("typescript");
const { TransformationPipeline } = await import(
  pathToFileURL(`${repo}/packages/transformer/dist/pipeline.js`)
);
const walk = (d) =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) =>
      /^(node_modules|dist|build|\.git)$/.test(e.name) || e.isSymbolicLink()
        ? []
        : e.isDirectory()
          ? walk(path.join(d, e.name))
          : [path.join(d, e.name)]
    );
const packages = fs
  .readdirSync(`${repo}/packages`)
  .filter((p) => fs.existsSync(`${repo}/packages/${p}/tsconfig.json`));
const base = { target: 99, module: 99, moduleResolution: 100, strict: true, skipLibCheck: true };
const read = (c) =>
  ts.parseJsonConfigFileContent(
    ts.readConfigFile(c, ts.sys.readFile).config,
    ts.sys,
    path.dirname(c)
  );
const jobs = [];
for (const r of ["examples", "docs/examples", ...packages.map((p) => `packages/${p}/examples`)]
  .map((r) => `${repo}/${r}`)
  .filter(fs.existsSync))
  for (const f of walk(r).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts"))) {
    let dir = path.dirname(f),
      config;
    while (dir !== repo && !config) {
      if (fs.existsSync(`${dir}/tsconfig.json`)) config = `${dir}/tsconfig.json`;
      dir = path.dirname(dir);
    }
    jobs.push({
      set: "examples",
      files: [f],
      options: { ...base, ...(config ? read(config).options : {}), rootDir: undefined },
    });
  }
for (const p of packages) {
  const c = read(`${repo}/packages/${p}/tsconfig.json`);
  const files = c.fileNames.filter(
    (f) => f.includes(`/packages/${p}/src/`) && !/\.(test|d)\.tsx?$/.test(f)
  );
  if (files.length) jobs.push({ set: "packages", files, options: c.options });
}
const skipped = [],
  hoisted = [];
for (const { set, files, options } of jobs) {
  const pipeline = new TransformationPipeline(
    { ...options, noEmit: false, declaration: false, incremental: false, composite: false },
    files,
    { readFile: ts.sys.readFile, fileExists: ts.sys.fileExists, cacheDir: false }
  );
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8"),
      rel = path.relative(repo, f);
    let r;
    try {
      r = pipeline.transform(f);
    } catch (e) {
      console.error(rel, String(e).slice(0, 200));
      continue;
    }
    for (const d of r.diagnostics ?? []) {
      const m = /Auto-specialization of (\S+) skipped — ([^]*)/.exec(d.message ?? "");
      if (!m) continue;
      const line = text.slice(0, d.start).split("\n").length;
      skipped.push({
        set,
        at: `${rel}:${line}`,
        fn: m[1],
        reason: m[2].split("\n")[0],
        source: text.split("\n")[line - 1].trim(),
      });
    }
    for (const m of (r.code ?? "").matchAll(
      /^const (__\w+) = \/\*#__PURE__\*\/|^(?:var|const) (__\w+_\w+_\d*__) =/gm
    ))
      hoisted.push(`${set} ${rel} ${m[1] ?? m[2]}`);
  }
}
const kind = (r) =>
  /only visible as/.test(r)
    ? "instance from a .d.ts"
    : /function is (imported|declared in another file)/.test(r)
      ? "function imported"
      : r
          .replace(/its body calls \S+/, "its body calls X")
          .replace(/'[^']+'/g, "X")
          .slice(0, 70);
const count = {};
for (const s of skipped)
  (count[s.set] ??= {})[kind(s.reason)] = ((count[s.set] ??= {})[kind(s.reason)] ?? 0) + 1;
fs.writeFileSync(out, JSON.stringify({ count, hoisted, skipped }, null, 1));
console.log(jobs.length, "programs", count, "hoisted:", hoisted.length);
