// Prototype of approach B: runs typesugar's real CLI with program B (the expanded text) checked and emitted by TypeScript 7.1.
// usage: B_ENGINE=ts7 [B_JS=<dir>] [B_LOG=<file>] node --require ./b-hook.cjs <repo>/packages/transformer/dist/cli.js check --strict --project <tsconfig>
// Run `npm i` in this folder first (typescript 7.1.2). Build the repository first.
// The macro engine keeps running on the repository's TypeScript 5.9/6. Only the ts.createProgram call inside checkExpandedProgram is replaced:
// the expanded text goes to tsc 7.1 as a file-system layer over the disk, and its diagnostics come back as TypeScript 6 diagnostic objects.
// B_CHECK=6 with B_ENGINE=ts7: 7.1 reads tsconfig.json and supplies the library files, TypeScript 6 checks (PEP-071 Wave 1).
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
if (!["ts7", "lsp"].includes(log.engine) && !process.env.B_ENGINE_TS) return;
const cp = require("node:child_process"), spawn = cp.spawn; cp.spawn = (...a) => { const c = spawn(...a); children.push(c.pid); return c; }; require("node:module").syncBuiltinESMExports();
const { API } = require("typescript/sync"), { createFileSystemLayer } = require("typescript/fs");
// Policy 4: directives are applied to the text as written, so tsc must not see the printed copies. Only comments are changed: the same words in a
// string or a template are the program's data (and types). Same length keeps every offset.
const noDirectives = (t, name) => {
  if (!/@ts-(ignore|expect-error|nocheck)/.test(t)) return t;
  const jsx = /x$/.test(name), sf = ts.createSourceFile(name, t, 99, true, jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS), text = []; // spans that are data: strings, templates, regular expressions, JSX text
  (function walk(n) { if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isRegularExpressionLiteral(n) || ts.isJsxText(n)) text.push([ts.isJsxText(n) ? n.pos : n.getStart(sf), n.end]); ts.forEachChild(n, walk); })(sf);
  return t.replace(/@ts-(ignore|expect-error|nocheck)/g, (m, _k, at) => text.some(([s, e]) => at >= s && at < e) ? m : "@ts_" + m.slice(4));
};
const createProgram = (roots, options, host, reuse) => {
  if (process.env.B_CHECK === "6") return ts.createProgram(roots, options, host, reuse);
  if (log.engine === "ts7" && new Error().stack.includes("emitExpandedDeclarations")) return declarations7(roots, host);
  if (!["ts7", "lsp"].includes(log.engine) || !reuse || !new Error().stack.includes("checkExpandedProgram")) {
    const p = ts.createProgram(roots, options, host, reuse); // B_KEEP=1: rule 6 (a file with a syntax error reports nothing else) off, to see what an editor could show while typing
    if (process.env.B_KEEP && p) { const get = p.getSyntacticDiagnostics; p.getSyntacticDiagnostics = (...a) => new Error().stack.includes("checkExpandedProgram") ? [] : get(...a); }
    return p;
  }
  const texts = new Map(), expanded = new Set(); // file name -> the text B is served, where it differs from the disk
  const add = (f) => { const t = host.readFile(f), disk = ts.sys.readFile(f); if (t === undefined || t === disk) return false; const p = ts.normalizePath?.(f) ?? f; texts.set(p, f.endsWith(".d.ts") ? t : noDirectives(t, f)); expanded.add(p); return true; };
  ms(() => { for (const sf of reuse.getSourceFiles()) if (!reuse.isSourceFileDefaultLibrary(sf)) add(sf.fileName); }, "layerMs");
  const files = new Map();
  const file = (n) => { let f = files.get(n); if (!f) { const t = texts.get(n); f = t === undefined && reuse.getSourceFile(n) || ts.createSourceFile(n, t ?? ts.sys.readFile(n) ?? "", 99, true); files.set(n, f); } return f; };
  if (log.engine === "lsp") return lspProgram(roots, reuse, texts, file);
  api = ms(() => new API({ collectTiming: true }), "startMs");
  let program, names;
  for (;;) { // a macro can add an import of a file program A did not have: serve that one too
    const snap = ms(() => api.createSnapshot({ openProjects: [cfg], fileSystem: createFileSystemLayer([...texts]) }), "openMs");
    program = snap.getProjects()[0].program; names = program.getSourceFileNames();
    if (!names.filter((n) => !texts.has(n) && !reuse.getSourceFile(n) && add(n)).length) break;
  }
  const semantic = ms(() => program.getSemanticDiagnostics(), "checkMs"), syntactic = ms(() => program.getSyntacticDiagnostics(), "syntaxMs");
  Object.assign(log, { engineLib: path.dirname(reuse.getSourceFiles().find((f) => /lib\.es5\.d\.ts$/.test(f.fileName))?.fileName ?? "?").split("/").slice(-3).join("/"), files: names.length, layer: texts.size, raw: semantic.length + syntactic.length });
  const conv = converter(file);
  const by = (ds) => Map.groupBy(ds.map(conv), (d) => d.file?.fileName);
  const [sem, syn] = ms(() => [by(semantic), by(syntactic)], "convertMs");
  if (process.env.B_JS) { const out = ms(() => program.emitToString(), "emitMs"); for (const [f, o] of out.outputFiles) { const to = path.join(process.env.B_JS, path.relative(path.dirname(cfg), f)); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, o.text); } log.emitted = out.outputFiles.size; }
  return { getOptionsDiagnostics: () => program.getProgramDiagnostics().map(conv), getGlobalDiagnostics: () => program.getGlobalDiagnostics().map(conv), getSourceFiles: () => names.map((n) => texts.has(n) || sem.has(n) || syn.has(n) ? file(n) : { fileName: n }), getSourceFile: (n) => names.includes(n) ? file(n) : undefined, getSemanticDiagnostics: (sf) => sem.get(sf.fileName) ?? [], getSyntacticDiagnostics: (sf) => syn.get(sf.fileName) ?? [] };
};
// 7.1's diagnostics as TypeScript 6 objects; `file` gives the SourceFile of a name.
const converter = (file) => {
  const chain = (d) => d.messageChain?.length ? { messageText: d.text, category: d.category, code: d.code, next: d.messageChain.map((c) => { const m = chain(c); return typeof m === "string" ? { messageText: m, category: c.category, code: c.code } : m; }) } : d.text;
  const conv = (d) => ({ file: d.fileName ? file(d.fileName) : undefined, start: d.fileName ? d.pos : undefined, length: d.fileName ? d.end - d.pos : undefined, code: d.code, category: d.category, messageText: chain(d), reportsUnnecessary: d.reportsUnnecessary, relatedInformation: d.relatedInformation?.map(conv) });
  return conv;
};
// `typesugar build` writes .d.ts from a text of its own: the expansion with @opaque types kept (`Option<A>`), where the check sees what they stand for (`A | null`).
// So 7.1 needs a second snapshot for them.
const declarations7 = (roots, host) => {
  const texts = new Map(), seen = new Set(), add = (f) => { if (seen.has(f)) return false; seen.add(f); const t = host.readFile(f); if (t === undefined || t === ts.sys.readFile(f)) return false; texts.set(f, t); return true; };
  roots.forEach(add); api ??= new API(); let program;
  do { program = ms(() => api.createSnapshot({ openProjects: [cfg], fileSystem: createFileSystemLayer([...texts]) }), "dtsOpenMs").getProjects()[0].program; } while (program.getSourceFileNames().filter((n) => !/\/typescript-[^/]*\/lib\//.test(n) && add(n)).length);
  return { emit: (_f, write = ts.sys.writeFile) => { const out = ms(() => program.emitToString(), "dtsEmitMs"); log.dts = 0; for (const [f, o] of out.outputFiles) if (/\.d\.[cm]?ts(\.map)?$/.test(f)) { log.dts++; write(f, o.text, false); } const files = new Map(), file = (n) => files.get(n) ?? files.set(n, ts.createSourceFile(n, texts.get(n) ?? ts.sys.readFile(n) ?? "", 99, true)).get(n);
    return { emitSkipped: false, diagnostics: program.getDeclarationDiagnostics().map(converter(file)), emittedFiles: undefined }; } };
};
// B_ENGINE=lsp: the same check, with the errors taken from 7.1's language server, as an editor would get them. Does the policy then report what `check` reports?
const lspProgram = (roots, reuse, texts, file) => {
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "b-lsp-")), names = [...roots].filter((f) => !f.endsWith(".d.ts"));
  fs.writeFileSync(path.join(tmp, "in.json"), JSON.stringify({ root: path.dirname(cfg), files: names.map((f) => [f, texts.get(f) ?? ts.sys.readFile(f)]), serve: [...texts].filter(([f]) => !names.includes(f)) /* library .d.ts files typesugar changes for the check */ }));
  execFileSync(process.execPath, [path.join(__dirname, "lsp-diags.mjs"), path.join(tmp, "in.json"), path.join(tmp, "out.json")], { stdio: "inherit", timeout: 100000 });
  const got = JSON.parse(fs.readFileSync(path.join(tmp, "out.json"), "utf8")); fs.rmSync(tmp, { recursive: true }); log.raw = got.length;
  const by = Map.groupBy(got.filter((d) => d.category !== 2).map((d) => ({ file: file(d.fileName), start: d.pos, length: d.end - d.pos, code: d.code, category: d.category, messageText: d.text, reportsUnnecessary: d.reportsUnnecessary })), (d) => d.file.fileName);
  return { getOptionsDiagnostics: () => [], getGlobalDiagnostics: () => [], getSourceFiles: () => names.map(file), getSourceFile: (n) => names.includes(n) ? file(n) : undefined, getSemanticDiagnostics: (sf) => by.get(sf.fileName) ?? [], getSyntacticDiagnostics: () => [] };
};
// The packages import "typescript" as an ES module, whose exports can't be patched: serve them a module that re-exports the copy.
// A project's tsconfig may name a target or lib only 7.1 knows ("es2026"). 7.1 reads the config, the engine gets its nearest target and 7.1's lib files, so
// macros see the same built-in types as the check. B_LIBS=7 does this for every project, to compare.
const libs7 = path.join(path.dirname(require.resolve("typescript/package.json")), "..", "@typescript", `typescript-${process.platform}-${process.arch}`, "lib");
const useLibs7 = () => { ts.sys.getExecutingFilePath = () => path.join(libs7, "typescript.js"); log.libs = 7; };
if (process.env.B_LIBS === "7") useLibs7();
// Lib files name each other ("es2026.collection") by a list built into each version, and a name the engine doesn't know is skipped without a word. So every file is listed.
const libClosure = (names) => { const all = new Set(), add = (n) => { if (all.has(n) || !fs.existsSync(path.join(libs7, n))) return; all.add(n); for (const r of ts.preProcessFile(fs.readFileSync(path.join(libs7, n), "utf8")).libReferenceDirectives) add(`lib.${r.fileName.toLowerCase()}.d.ts`); }; names.forEach(add); return [...all]; };
const parseJsonConfigFileContent = (json, host, base, ...rest) => {
  const r = ts.parseJsonConfigFileContent(json, host, base, ...rest), unknown = r.errors.filter((e) => e.code === 6046);
  if (log.engine !== "ts7" || !unknown.length || !fs.existsSync(cfg)) return r;
  const a = new API(), p = a.parseConfigFile(cfg); a.close?.(); if (p.errors.some((e) => e.code === 6046)) return r; // a real typing error: 7.1 rejects it too
  const newest = Math.max(...Object.values(ts.ScriptTarget).filter((v) => typeof v === "number" && v < 99)); useLibs7();
  if (p.options.target !== undefined) r.options.target = p.options.target > newest ? 99 : p.options.target; if (!p.options.noLib) r.options.lib = libClosure(p.options.lib ?? [`lib.es${p.options.target + 2013}.full.d.ts`]);
  return { ...r, errors: r.errors.filter((e) => e.code !== 6046) };
};
const names = Object.keys(ts).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== "default"); globalThis.__bts = { ...Object.fromEntries(names.map((k) => [k, ts[k]])), createProgram, parseJsonConfigFileContent };
const source = `const t = globalThis.__bts; export default t; ${names.map((k) => `const _${k} = t.${k}; export { _${k} as ${k} };`).join("\n")}`;
require("node:module").registerHooks({
  resolve: (s, c, next) => s === "typescript" && c.conditions?.includes("import") && !c.parentURL?.startsWith(require("node:url").pathToFileURL(__dirname).href) ? { url: "typesugar-b:typescript", shortCircuit: true } : s === "typescript" && process.env.B_ENGINE_TS && !c.parentURL?.startsWith(require("node:url").pathToFileURL(__dirname).href) ? { url: require("node:url").pathToFileURL(tsPath).href, format: "commonjs", shortCircuit: true } : next(s, c),
  load: (u, c, next) => u === "typesugar-b:typescript" ? { format: "module", source, shortCircuit: true } : next(u, c),
});
