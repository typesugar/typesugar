// Expands a project with typesugar's real engine and reports what it cost, with the checker on TypeScript 6 or on 7.1.
// usage: REPO=<built checkout> node expand.mjs <tsconfig> <engine> [--out dir] [--edit file] [--rounds n]
//   engine: ts6 | ts7:<strategy>   strategies are the files in strategies/
// Prints one JSON line: CPU of node and of the tsc process, wall time, peak memory of both, questions asked. The disk cache of expansions is off.
import { createRequire, registerHooks, syncBuiltinESMExports } from "node:module"; import path from "node:path"; import fs from "node:fs"; import os from "node:os"; import { execFileSync } from "node:child_process"; import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url), [cfgArg, engine, ...rest] = process.argv.slice(2), opt = (n, d) => { const i = rest.indexOf(n); return i < 0 ? d : rest[i + 1]; };
const cfg = path.resolve(cfgArg), REPO = path.resolve(process.env.REPO), strategyName = engine.startsWith("ts7") ? engine.split(":")[1] ?? "single" : undefined;
const cp = require("node:child_process"), spawn = cp.spawn, kids = []; cp.spawn = (...a) => { const c = spawn(...a); kids.push(c.pid); return c; }; syncBuiltinESMExports();
const ts = require("ts6"), { Bridge } = strategyName ? require("./bridge.cjs") : {};
// The pipeline and its host keep the reader they find when they are made, so an edit is given to this one, installed first. `__disk` is what is really on disk.
let edited; const disk = globalThis.__disk = ts.sys.readFile; ts.sys.readFile = (p, e) => edited && path.resolve(p) === edited.file ? edited.text : disk(p, e);
// Bridge } = strategyName ? require("./bridge.cjs") : {};
const bridges = []; let shared; const out = { project: path.basename(path.dirname(cfg)), engine, phases: {} };
const createProgram = (...a) => {
  if (process.env.LAZY && strategyName && a[2]?.preprocessedFiles) {
    const [roots, options, host] = a, u = process.cpuUsage(); const { createLazyProgram } = require("./lazy.cjs"); let b;
    const before = shared?.program; const p = createLazyProgram({ ts, roots, options, host, open: (texts) => {
      const make = require(`./strategies/${strategyName}.cjs`); b = new Bridge({ ts, program: { getSourceFiles: () => [] }, configFile: cfg, texts, api: shared?.api, base: shared?.snapshot }); b.stats.layerTexts = texts.size; b.stats.openTotalMs = b.stats.openMs; shared = b; bridges.push(b);
      return { p7: b.p7, bridge: (program) => { if (!b.byPath.size) { b.program = program; for (const sf of program.getSourceFiles()) b.byPath.set(b.canon(sf.fileName), sf); if (before?.getSourceFiles().length) b.changed = new Set(program.getSourceFiles().filter((f) => !f.isDeclarationFile && before.getSourceFile(f.fileName)?.text !== f.text).map((f) => f.fileName)); b.strategy = make(b); } return b; } }; } });
    const c = process.cpuUsage(u); (out.createProgramCpu ??= []).push(Math.round((c.user + c.system) / 1e3)); out.lazy ??= p.__lazy; out.lazyFiles = p.getSourceFiles().length; return p;
  }
  const [roots, options, host] = a, u = process.cpuUsage(), p = ts.createProgram(...a), c = process.cpuUsage(u); (out.createProgramCpu ??= []).push(Math.round((c.user + c.system) / 1e3));
  if (!strategyName || !host?.preprocessedFiles) { if (!host?.preprocessedFiles && process.env.NO_TS6) { p.getTypeChecker = () => { (out.ts6Checker ??= []).push(new Error().stack.split("\n")[2].trim().slice(0, 160)); return Object.getPrototypeOf(p).getTypeChecker?.call(p); }; } return p; }
  const own = p.getTypeChecker; p.__ts6Checker = own; let b; p.getTypeChecker = () => (b ??= open(p, host)).checker; return p;
};
const open = (program, host) => {
  const s = performance.now(), texts = new Map();
  for (const sf of program.getSourceFiles()) if (!sf.isDeclarationFile && disk(sf.fileName) !== sf.text) texts.set(sf.fileName, sf.text);
  const make = require(`./strategies/${strategyName}.cjs`);
  const b = new Bridge({ ts, program, configFile: cfg, texts, api: shared?.api, base: shared?.snapshot, strategy: undefined }); b.strategy = make(b); shared = b; b.stats.layerTexts = texts.size; b.stats.openTotalMs = performance.now() - s; bridges.push(b); return b;
};
// The lib files are 7.1's in both engines, so that both see the same declarations at the same positions.
const libs7 = path.join(path.dirname(require.resolve("typescript/package.json")), "..", "@typescript", `typescript-${process.platform}-${process.arch}`, "lib"); ts.sys.getExecutingFilePath = () => path.join(libs7, "typescript.js");
const names = Object.keys(ts).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default"); globalThis.__ts6 = { ...Object.fromEntries(names.map((k) => [k, ts[k]])), createProgram };
const source = `const t = globalThis.__ts6; export default t; ${names.map((k) => `const _${k} = t.${k}; export { _${k} as ${k} };`).join("\n")}`, mine = pathToFileURL(import.meta.dirname).href, ts6url = pathToFileURL(require.resolve("ts6")).href;
registerHooks({ resolve: (s, c, next) => s === "typescript" && !c.parentURL?.startsWith(mine) ? (c.conditions?.includes("import") ? { url: "ts6:typescript", shortCircuit: true } : { url: ts6url, format: "commonjs", shortCircuit: true }) : next(s, c), load: (u, c, next) => u === "ts6:typescript" ? { format: "module", source, shortCircuit: true } : process.env.NO_ROUTES && /type-system\/dist\/macros\.c?js$/.test(u) ? ((r) => ({ ...r, source: (r.source ?? fs.readFileSync(new URL(u), "utf8")).toString().replace("function canHoldRefined(program, file) {", "function canHoldRefined(program, file) { return false;") }))(next(u, c)) : next(u, c) });

// instructions retired barely depend on what else the machine runs; CPU ms do
const usage = (pids) => pids.length ? JSON.parse(execFileSync(path.join(import.meta.dirname, "rusage"), pids.map(String), { encoding: "utf8" })) : [];
const both = () => { const [n] = usage([process.pid]), k = usage(kids); const sum = (f) => k.reduce((t, x) => t + x[f], 0); return { ni: n.instr, nc: n.user + n.sys, ki: sum("instr"), kc: sum("user") + sum("sys"), np: n.peakMb, kp: Math.max(0, ...k.map((x) => x.peakMb)) }; };
const u0 = process.cpuUsage(); const loaded = await import(pathToFileURL(path.join(REPO, "packages/transformer/dist/index.js")).href);
const loadCpu = (() => { const c = process.cpuUsage(u0); return Math.round((c.user + c.system) / 1e3); })();
const total = (f) => bridges.reduce((n, b) => n + b.stats[f], 0), G = 1e9;
const measure = (label, f) => { const a = both(), s = performance.now(), q = total("questions"), d = total("distinct"), r0 = shared?.client.__n ?? 0; const r = f(), wall = Math.round(performance.now() - s), z = both(); out.phases[label] = { gi: +((z.ni + z.ki - a.ni - a.ki) / G).toFixed(2), nodeGi: +((z.ni - a.ni) / G).toFixed(2), tscGi: +((z.ki - a.ki) / G).toFixed(2), cpu: Math.round(z.nc + z.kc - a.nc - a.kc), cpuNode: Math.round(z.nc - a.nc), cpuTsc: Math.round(z.kc - a.kc), wall, ...(strategyName ? { questions: total("questions") - q, distinct: total("distinct") - d, requests: (shared?.client.__n ?? 0) - r0 } : {}) }; return r; };
const pipeline = loaded.createPipeline(cfg, { verbose: false, transformerConfig: { cacheDir: false } });
const results = measure("cold", () => pipeline.transformAll());
// The check of the expanded program (program B) on 7.1. With macros on TypeScript 6 this needs a tsc of its own (PEP-071 Wave 2); with macros on 7.1 it is an update of the snapshot they used.
const { API: API7 } = require("typescript/sync"), { createFileSystemLayer: layer7 } = require("typescript/fs"); let own7, snapB;
const checkB = (rs) => { const files = [...rs.keys()], texts = [...rs].map(([f, r]) => [f, r.code]); const fileSystem = layer7(texts); if (shared && !process.env.OWN_TSC) snapB = (snapB ?? shared.snapshot).update({ openProjects: [cfg], fileSystem }); else { own7 ??= new API7(); snapB = snapB ? snapB.update({ openProjects: [cfg], fileSystem }) : own7.createSnapshot({ openProjects: [cfg], fileSystem }); } const p = snapB.getProjects()[0].program; return files.reduce((n, f) => n + p.getSemanticDiagnostics(f).length, 0); };
if (rest.includes("--check")) out.errorsB = measure("check", () => checkB(results));
if (opt("--edit")) { const f = path.resolve(path.dirname(cfg), opt("--edit")), text = fs.readFileSync(f, "utf8"); // an edit that changes one file's text without changing its meaning: held in memory, never written
  const rounds = +(opt("--rounds") ?? 3); for (let i = 0; i < rounds; i++) { edited = { file: f, text: `${text}\nexport const __edit${i} = ${i};\n` }; pipeline.invalidate(f); const r = measure(`edit${i}`, () => pipeline.transform(f)); if (!r.code.includes(`__edit${i} = ${i}`)) throw new Error(`the edit did not reach the expansion of ${f}`); if (rest.includes("--check")) { results.set(f, r); measure(`edit${i}check`, () => checkB(results)); } } }
{ const u = both(); out.peakMb = { node: u.np, tsc: u.kp }; } out.load = +os.loadavg()[0].toFixed(0);
const texts = [...results].map(([f, r]) => [path.relative(path.dirname(cfg), f), r.code, r.diagnostics.map((d) => `${d.code ?? ""} ${d.start ?? ""} ${d.message ?? d.messageText}`), JSON.stringify(r.sourceMap ?? null)]);
out.loadCpu = loadCpu; out.files = texts.length; out.changed = [...results.values()].filter((r) => r.changed).length; out.diagnostics = texts.reduce((n, t) => n + t[2].length, 0);
if (opt("--out")) for (const [f, code, ds, map] of texts) { const to = path.join(opt("--out"), f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, code); fs.writeFileSync(to + ".map", map); fs.writeFileSync(to + ".diag", ds.join("\n") + "\n"); }
if (strategyName) { const b = bridges[0]; const show = (o) => o instanceof Set ? [...o].slice(0, 8) : o; out.bridge = { bridges: bridges.length, openMs: Math.round(b.stats.openMs), openTotalMs: Math.round(b.stats.openTotalMs), files7: b.stats.files7, bytesIn: b.client.__in, layer: b.stats.layerTexts, gaps: Object.fromEntries(["textDiffers", "unmapped", "noFile", "lost", "missing"].filter((k) => b.stats[k]).map((k) => [k, show(b.stats[k])])) , extra: b.strategy.stats }; if (process.env.TOP) out.bridge.top = Object.fromEntries(Object.entries(b.stats.byMethod).sort((x, y) => y[1] - x[1]).slice(0, 14)); if (process.env.TRACE7) out.bridge.rpc = Object.fromEntries(Object.entries(b.client.__by).sort((x, y) => y[1][1] - x[1][1]).slice(0, 16).map(([k, v]) => [k, `${v[0]}x ${v[1].toFixed(0)}ms ${(v[2] / 1024).toFixed(0)}KB`])); }
console.log(JSON.stringify(out)); process.exit(0);
