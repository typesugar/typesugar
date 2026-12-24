// Full check of one tsconfig, one engine per process: every syntactic, semantic, program and global error. Prints one JSON line.
// usage: node wasm-check.mjs <ts6|native|wasm> <tsconfig>        (native = typescript/sync over the tsc process; wasm = the same API over the wasip1 build)
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
const [, , mode, cfg] = process.argv, config = path.resolve(cfg), cwd = path.dirname(config), T = {}, ms = (l, f) => { const s = performance.now(), r = f(); T[l] = Math.round(performance.now() - s); return r; };
let errors, files;
if (mode === "ts6") {
  const ts = (await import("ts6")).default, pc = ts.getParsedCommandLineOfConfigFile(config, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n")); } });
  const p = ms("open", () => ts.createProgram(pc.fileNames, pc.options)); errors = ms("check", () => ts.getPreEmitDiagnostics(p)).map((d) => `${d.file ? path.relative(cwd, d.file.fileName) : ""}:${d.start}:${d.code}`); files = p.getSourceFiles().length;
  const c0 = process.cpuUsage(), p2 = ms("open2", () => ts.createProgram(pc.fileNames, { ...pc.options, noFallthroughCasesInSwitch: true }, undefined, p)); ms("check2", () => ts.getPreEmitDiagnostics(p2)); const c1 = process.cpuUsage(c0); T.warmCpuMs = Math.round((c1.user + c1.system) / 1000);
} else {
  const { API } = await import("typescript/sync"); let transport;
  if (mode === "wasm") {
    const { WasmTransport, instantiateWasmSync } = await import("typescript/wasm"), { serverFS } = await import("typescript/fs");
    const mod = ms("compile", () => new WebAssembly.Module(fs.readFileSync(path.join(import.meta.dirname, "node_modules/@typescript/typescript-wasip1-wasm/lib/tsc.wasm")))), tryStat = (p) => fs.statSync(p, { throwIfNoEntry: false });
    // The reactor has no disk: every read comes back out to Node. "useOS" means the reactor's own in-memory files, which hold the bundled lib.*.d.ts.
    const top = `/${config.split("/")[1]}/`, host = (p) => p.startsWith(top);
    transport = ms("init", () => new WasmTransport({ instance: instantiateWasmSync(mod), cwd, fs: {
      fileExists: (p) => host(p) ? !!tryStat(p)?.isFile() : serverFS.useOS, directoryExists: (p) => host(p) ? !!tryStat(p)?.isDirectory() : serverFS.useOS,
      readFile: (p) => { if (!host(p)) return serverFS.useOS; try { return fs.readFileSync(p, "utf8"); } catch { return undefined; } },
      getAccessibleEntries: (p) => { if (!host(p)) return serverFS.useOS; const r = { files: [], directories: [], symlinks: [] }; try { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const l = e.isSymbolicLink(), s = l ? tryStat(path.join(p, e.name)) : e; if (!s) continue; (s.isDirectory() ? r.directories : r.files).push(e.name); if (l) r.symlinks.push(e.name); } } catch {} return r; },
      realpath: (p) => { if (!host(p)) return serverFS.identity; try { return fs.realpathSync(p); } catch { return p; } }, stat: (p) => { if (!host(p)) return serverFS.useOS; const s = tryStat(p); return s && { mode: s.mode, size: s.size, mtime: s.mtime }; }, writeFile: serverFS.noop, removeFile: serverFS.noop } }));
  }
  const api = ms("start", () => new API(transport ? { transport } : { cwd })), pc = api.parseConfigFile(config), p = ms("open", () => api.createProgram(pc.fileNames, pc.options));
  errors = ms("check", () => [...p.getProgramDiagnostics(), ...p.getSyntacticDiagnostics(), ...p.getGlobalDiagnostics(), ...p.getSemanticDiagnostics()]).map((d) => `${d.fileName ? path.relative(cwd, d.fileName) : ""}:${d.pos ?? d.start}:${d.code}`); files = p.getSourceFileNames?.().length;
  // The same project again in the warm process, with an option that forces a fresh check: what a watch or a playground pays after start-up.
  const c0 = process.cpuUsage(); const p2 = ms("open2", () => api.createProgram(pc.fileNames, { ...pc.options, noFallthroughCasesInSwitch: true })); ms("check2", () => [...p2.getProgramDiagnostics(), ...p2.getSyntacticDiagnostics(), ...p2.getGlobalDiagnostics(), ...p2.getSemanticDiagnostics()]); const c1 = process.cpuUsage(c0); T.warmCpuMs = Math.round((c1.user + c1.system) / 1000); api.close?.();
}
const u = process.resourceUsage(); console.log(JSON.stringify({ mode, project: path.basename(cwd), files, errors: errors.length, digest: [...errors].sort().join(" ").slice(0, 120), ...T, selfCpu: +((u.userCPUTime + u.systemCPUTime) / 1e6).toFixed(2), rssMb: Math.round(u.maxRSS / 1024), load: Math.round(os.loadavg()[0]) }));
