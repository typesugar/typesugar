// The errors TypeScript 7.1's language server gives for a project when the open files hold typesugar's expanded text. Called by b-hook.cjs (B_ENGINE=lsp).
// usage: node lsp-diags.mjs <in.json> <out.json>   in: { root, files: [[name, text], …], serve: the same, opened but not asked about }
import fs from "node:fs"; import { start, uri } from "./lsp-client.mjs";
const { root, files, serve } = JSON.parse(fs.readFileSync(process.argv[2], "utf8")), c = await start(root), out = [];
const offsets = (t) => { const s = [0]; for (let i = 0; i < t.length; i++) if (t[i] === "\n") s.push(i + 1); return (p) => s[p.line] + p.character; };
for (const [f, t] of [...serve, ...files]) c.open(f, /x$/.test(f) ? "typescriptreact" : "typescript", t);
for (const [f, t] of files) { const at = offsets(t), r = await c.req("textDocument/diagnostic", { textDocument: { uri: uri(f) } }, 60000); for (const d of r.items ?? []) out.push({ fileName: f, pos: at(d.range.start), end: at(d.range.end), code: +d.code, category: d.severity === 1 ? 1 : d.severity === 2 ? 0 : d.severity === 4 ? 2 : 3, text: d.message, reportsUnnecessary: d.tags?.includes(1) || undefined }); }
fs.writeFileSync(process.argv[3], JSON.stringify(out)); await c.stop(); process.exit(0);
