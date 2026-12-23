// Small LSP client for `tsc --lsp --stdio`: open/change buffers, pull diagnostics, hover, definition, rename, completion.
import { spawn } from "node:child_process"; import { pathToFileURL } from "node:url"; import { readFileSync } from "node:fs"; import path from "node:path";
export const uri = (f) => pathToFileURL(f).href;
export async function start(root, { env = process.env, args = [], command = process.execPath, commandArgs = [path.join(import.meta.dirname, "node_modules/typescript/bin/tsc")], initializationOptions = { runExternalCode: true } } = {}) {
  const p = spawn(command, [...commandArgs, "--lsp", "--stdio", ...args], { cwd: root, env });
  let buf = Buffer.alloc(0), id = 0; const pending = new Map(); const notes = []; let stderr = "";
  p.stderr.on("data", (d) => (stderr += d));
  p.on("exit", (code) => { for (const q of pending.values()) q.rej(new Error(`server exited ${code}: ${stderr.slice(-1500)}`)); pending.clear(); });
  const send = (m) => { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...m })); p.stdin.write(`Content-Length: ${b.length}\r\n\r\n`); p.stdin.write(b); };
  p.stdout.on("data", (d) => { buf = Buffer.concat([buf, d]); for (;;) { const h = buf.indexOf("\r\n\r\n"); if (h < 0) return; const len = +/Content-Length: *(\d+)/i.exec(buf.subarray(0, h).toString())[1]; if (buf.length < h + 4 + len) return; const m = JSON.parse(buf.subarray(h + 4, h + 4 + len).toString()); buf = buf.subarray(h + 4 + len);
    if (m.id !== undefined && m.method) { const r = m.method === "workspace/configuration" ? m.params.items.map(() => null) : null; send({ id: m.id, result: r }); if (m.method === "client/registerCapability") notes.push(m); }
    else if (m.id !== undefined) { const q = pending.get(m.id); pending.delete(m.id); m.error ? q.rej(new Error(JSON.stringify(m.error))) : q.res(m.result); } else notes.push(m); } });
  const req = (method, params, ms = 20000) => new Promise((res, rej) => { const i = ++id; const t = setTimeout(() => rej(new Error(`timeout ${method}\n${stderr.slice(-2000)}`)), ms); pending.set(i, { res: (x) => (clearTimeout(t), res(x)), rej: (x) => (clearTimeout(t), rej(x)) }); send({ id: i, method, params }); });
  const note = (method, params) => send({ method, params });
  const versions = new Map(), texts = new Map();
  await req("initialize", { processId: process.pid, rootUri: uri(root), workspaceFolders: [{ uri: uri(root), name: "p" }], initializationOptions, capabilities: { textDocument: { diagnostic: { relatedDocumentSupport: true }, publishDiagnostics: {}, hover: { contentFormat: ["plaintext"] }, definition: {}, rename: { prepareSupport: true }, completion: {} }, workspace: { workspaceEdit: { documentChanges: true }, didChangeWatchedFiles: { dynamicRegistration: true }, configuration: true } } });
  note("initialized", {});
  const pos = (f, needle, delta = 0) => { const t = texts.get(f); const o = (typeof needle === "number" ? needle : t.indexOf(needle)) + delta; const l = t.slice(0, o).split("\n"); return { line: l.length - 1, character: l.at(-1).length }; };
  return { req, note, notes, texts, pos, stderr: () => stderr, pid: p.pid,
    open(f, languageId = "typescript", text = readFileSync(f, "utf8")) { versions.set(f, 1); texts.set(f, text); note("textDocument/didOpen", { textDocument: { uri: uri(f), languageId, version: 1, text } }); },
    change(f, text) { const v = versions.get(f) + 1; versions.set(f, v); texts.set(f, text); note("textDocument/didChange", { textDocument: { uri: uri(f), version: v }, contentChanges: [{ text }] }); },
    saved(...files) { note("workspace/didChangeWatchedFiles", { changes: files.map((f) => ({ uri: uri(f), type: 2 })) }); },
    async diags(f) { const r = await req("textDocument/diagnostic", { textDocument: { uri: uri(f) } }); return (r.items ?? []).map((d) => `${d.range.start.line + 1}:${d.range.start.character + 1}-${d.range.end.line + 1}:${d.range.end.character + 1} ${d.source ?? ""}${d.code}: ${d.message.split("\n")[0]}`); },
    at: (method, f, needle, delta, extra = {}) => req(method, { textDocument: { uri: uri(f) }, position: pos(f, needle, delta), ...extra }),
    async stop() { try { await req("shutdown", null, 3000); note("exit", null); } catch {} p.kill(); } };
}
