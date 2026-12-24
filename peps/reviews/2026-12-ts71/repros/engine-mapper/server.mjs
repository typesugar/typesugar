// A content mapper that runs the real typesugar engine (TypeScript 5.9 in process) over a project's .sts files.
// TYPESUGAR_REPO names the checkout whose built packages it loads. The engine sees X.sts as X.sts.ts, so "./x.sts" imports resolve in it unchanged.
import { appendFileSync, readFileSync, readdirSync, existsSync } from "node:fs"; import path from "node:path";
import { serve } from "../rpc.mjs"; import { toSpans } from "./spans.mjs";
const log = (m) => process.env.PROBE_LOG && appendFileSync(process.env.PROBE_LOG, `${process.pid} ${m}\n`);
const REPO = process.env.TYPESUGAR_REPO, V = (f) => (f.endsWith(".sts") ? f + ".ts" : f), W = (f) => (f.endsWith(".sts.ts") ? f.slice(0, -3) : f);
let T; const projects = new Map(), buffers = new Map();
const load = async () => (T ??= { m: await import(path.join(REPO, "packages/transformer/dist/index.js")), ts: (await import(path.join(REPO, "node_modules/typescript/lib/typescript.js"))).default });
const sources = (dir) => readdirSync(path.join(dir, "src"), { recursive: true }).map((f) => path.join(dir, "src", f)) /* not node_modules: a recursive read follows its links */.filter((f) => /\.s?ts$/.test(f) && !f.includes("node_modules") && !f.endsWith(".d.ts") && !f.includes("/out/"));
const read = (f) => { f = W(f); return buffers.get(f) ?? (existsSync(f) ? readFileSync(f, "utf8") : undefined); };
serve({
  initialize: () => ({ positionEncoding: "utf-16", diagnosticSource: "typesugar" }),
  openProject: (p) => { projects.set(p.projectHandle, { cfg: p.configFileName, dir: path.dirname(p.configFileName) }); return {}; },
  closeProject: (p) => { projects.delete(p.projectHandle); return null; },
  transform: async ({ projectHandle, fileName, content }) => {
    const t0 = performance.now(), { m, ts } = await load(), p = projects.get(projectHandle); buffers.set(fileName, content);
    const o = ts.parseJsonConfigFileContent(ts.readConfigFile(p.cfg, ts.sys.readFile).config, ts.sys, p.dir).options;
    const first = !p.pipe; p.pipe ??= new m.TransformationPipeline(o, sources(p.dir).map(V), { readFile: read, fileExists: (f) => read(f) !== undefined, cacheDir: false });
    if (!first) p.pipe.invalidate(V(fileName));
    const r = p.pipe.transform(V(fileName)); const errors = r.diagnostics.filter((d) => d.severity === "error");
    log(`transform ${path.basename(fileName)} changed=${r.changed} ${(performance.now() - t0).toFixed(0)}ms errors=${errors.length}`);
    const mappings = toSpans(r.code, content, r.sourceMap, r.expansions); if (process.env.PROBE_DUMP) appendFileSync(process.env.PROBE_DUMP, JSON.stringify({ fileName, code: r.code, mappings, macro: r.diagnostics }) + "\n");
    return { text: r.code, extension: ".ts", mappings, ...(process.env.PROBE_MACRO_DIAGS && errors.length ? { diagnostics: errors.map((d) => ({ start: d.start, length: d.length, code: d.code ?? 9999, messageText: d.message })) } : {}) };
  },
});
