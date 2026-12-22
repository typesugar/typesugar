// Prototype of approach B: runs typesugar's real CLI with program B (the expanded text) checked and emitted by TypeScript 7.1.
// usage: B_ENGINE=ts7 [B_JS=<dir>] [B_LOG=<file>] node --require ./b-hook.cjs <repo>/packages/transformer/dist/cli.js check --strict --project <tsconfig>
// Run `npm i` in this folder first (typescript 7.1.2). Build the repository first.
// The macro engine keeps running on the repository's TypeScript 5.9/6. Only the ts.createProgram call inside checkExpandedProgram is replaced:
// the expanded text goes to tsc 7.1 as a file-system layer over the disk, and its diagnostics come back as TypeScript 6 diagnostic objects.
// B_ENGINE=ts6 leaves everything as it is and only writes the CPU log, so both runs load the same files.
const path = require("node:path"), fs = require("node:fs"), { execFileSync } = require("node:child_process"), { createRequire } = require("node:module");
const cli = fs.realpathSync(process.argv[1]);
const tsPath = process.env.B_ENGINE_TS ? require.resolve(process.env.B_ENGINE_TS) : createRequire(cli).resolve("typescript"); // B_ENGINE_TS=ts6: run the engine on TypeScript 6.0.3
const ts = require(tsPath);
const log = { engine: process.env.B_ENGINE ?? "ts6", ts6: ts.version };
const ms = (f, k) => { const s = performance.now(); try { return f(); } finally { log[k] = Math.round((log[k] ?? 0) + performance.now() - s); } };
let api, children = [];
const argOf = (n) => { const i = process.argv.indexOf(n); return i < 0 ? undefined : process.argv[i + 1]; };
const cfg = path.resolve(argOf("--project") ?? argOf("-p") ?? "tsconfig.json");
const cpu = () => children.reduce((n, pid) => { try { const [m, s] = execFileSync("ps", ["-o", "cputime=", "-p", String(pid)], { encoding: "utf8" }).trim().split(":"); return n + 60 * m + Number(s); } catch { return n; } }, 0);
process.on("exit", () => {
  const { utime, stime } = process.getActiveResourcesInfo ? (({ user, system }) => ({ utime: user / 1e6, stime: system / 1e6 }))(process.cpuUsage()) : {};
  log.nodeCpu = +(utime + stime).toFixed(2); log.tsgoCpu = +cpu().toFixed(2); log.cpu = +(log.nodeCpu + log.tsgoCpu).toFixed(2); log.load = +require("node:os").loadavg()[0].toFixed(0);
  if (process.env.B_LOG) fs.appendFileSync(process.env.B_LOG, JSON.stringify(log) + "\n");
});
if (log.engine !== "ts7" && !process.env.B_ENGINE_TS) return;
const cp = require("node:child_process"), spawn = cp.spawn; cp.spawn = (...a) => { const c = spawn(...a); children.push(c.pid); return c; }; require("node:module").syncBuiltinESMExports();
const { API } = require("typescript/sync"), { createFileSystemLayer } = require("typescript/fs");
// Policy 4: directives are applied to the text as written, so tsc must not see the printed copies. Same length keeps every offset.
const noDirectives = (t) => t.replaceAll("@ts-expect-error", "@ts_expect-error").replaceAll("@ts-ignore", "@ts_ignore").replaceAll("@ts-nocheck", "@ts-nocheck");
const createProgram = (roots, options, host, reuse) => {
  if (log.engine !== "ts7" || !reuse || !new Error().stack.includes("checkExpandedProgram")) return ts.createProgram(roots, options, host, reuse);
  const texts = new Map(), expanded = new Set(); // file name -> the text B is served, where it differs from the disk
  const add = (f) => { const t = host.readFile(f), disk = ts.sys.readFile(f); if (t === undefined || t === disk) return false; const p = ts.normalizePath?.(f) ?? f; texts.set(p, f.endsWith(".d.ts") ? t : noDirectives(t)); expanded.add(p); return true; };
  ms(() => { for (const sf of reuse.getSourceFiles()) if (!reuse.isSourceFileDefaultLibrary(sf)) add(sf.fileName); }, "layerMs");
  api = ms(() => new API({ collectTiming: true }), "startMs");
  let program, names;
  for (;;) { // a macro can add an import of a file program A did not have: serve that one too
    const snap = ms(() => api.createSnapshot({ openProjects: [cfg], fileSystem: createFileSystemLayer([...texts]) }), "openMs");
    program = snap.getProjects()[0].program; names = program.getSourceFileNames();
    if (!names.filter((n) => !texts.has(n) && !reuse.getSourceFile(n) && add(n)).length) break;
  }
  const semantic = ms(() => program.getSemanticDiagnostics(), "checkMs"), syntactic = ms(() => program.getSyntacticDiagnostics(), "syntaxMs");
  Object.assign(log, { files: names.length, layer: texts.size, raw: semantic.length + syntactic.length });
  const files = new Map();
  const file = (n) => { let f = files.get(n); if (!f) { const t = texts.get(n); f = t === undefined && reuse.getSourceFile(n) || ts.createSourceFile(n, t ?? ts.sys.readFile(n) ?? "", 99, true); files.set(n, f); } return f; };
  const chain = (d) => d.messageChain?.length ? { messageText: d.text, category: d.category, code: d.code, next: d.messageChain.map((c) => { const m = chain(c); return typeof m === "string" ? { messageText: m, category: c.category, code: c.code } : m; }) } : d.text;
  const conv = (d) => ({ file: d.fileName ? file(d.fileName) : undefined, start: d.fileName ? d.pos : undefined, length: d.fileName ? d.end - d.pos : undefined, code: d.code, category: d.category, messageText: chain(d), reportsUnnecessary: d.reportsUnnecessary, relatedInformation: d.relatedInformation?.map(conv) });
  const by = (ds) => Map.groupBy(ds.map(conv), (d) => d.file?.fileName);
  const [sem, syn] = ms(() => [by(semantic), by(syntactic)], "convertMs");
  if (process.env.B_JS) { const out = ms(() => program.emitToString(), "emitMs"); for (const [f, o] of out.outputFiles) { const to = path.join(process.env.B_JS, path.relative(path.dirname(cfg), f)); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, o.text); } log.emitted = out.outputFiles.size; }
  return { getOptionsDiagnostics: () => program.getProgramDiagnostics().map(conv), getGlobalDiagnostics: () => program.getGlobalDiagnostics().map(conv), getSourceFiles: () => names.map((n) => texts.has(n) || sem.has(n) || syn.has(n) ? file(n) : { fileName: n }), getSourceFile: (n) => names.includes(n) ? file(n) : undefined, getSemanticDiagnostics: (sf) => sem.get(sf.fileName) ?? [], getSyntacticDiagnostics: (sf) => syn.get(sf.fileName) ?? [] };
};
// The packages import "typescript" as an ES module, whose exports can't be patched: serve them a module that re-exports the copy.
const names = Object.keys(ts).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default"); globalThis.__bts = { ...Object.fromEntries(names.map((k) => [k, ts[k]])), createProgram };
const source = `const t = globalThis.__bts; export default t; ${names.map((k) => `const _${k} = t.${k}; export { _${k} as ${k} };`).join("\n")}`;
require("node:module").registerHooks({
  resolve: (s, c, next) => s === "typescript" && c.conditions?.includes("import") && !c.parentURL?.startsWith(require("node:url").pathToFileURL(__dirname).href) ? { url: "typesugar-b:typescript", shortCircuit: true } : s === "typescript" && process.env.B_ENGINE_TS && !c.parentURL?.startsWith(require("node:url").pathToFileURL(__dirname).href) ? { url: require("node:url").pathToFileURL(tsPath).href, format: "commonjs", shortCircuit: true } : next(s, c),
  load: (u, c, next) => u === "typesugar-b:typescript" ? { format: "module", source, shortCircuit: true } : next(u, c),
});
