// Like `cache`, and writes every distinct question with its dependency depth, who asked and what about. TRACE_OUT=<file>
// depth: 1 for a question about nodes and constants only; else 1 + the deepest question whose answer it takes as an argument.
const fs = require("node:fs");
module.exports = (b) => {
  const out = [], born = new Map(); // 7.1 object -> depth of the question that returned it
  const mark = (x, d) => { if (!x || typeof x !== "object") return; if (Array.isArray(x)) return x.forEach((y) => mark(y, d)); if (x instanceof Map) return x.forEach((y) => mark(y, d)); if (x.keyType) { mark(x.keyType, d); mark(x.valueType, d); return; } if (!born.has(x)) born.set(x, d); };
  process.on("exit", () => fs.writeFileSync(process.env.TRACE_OUT, out.map((o) => JSON.stringify(o)).join("\n")));
  Error.stackTraceLimit = 30;
  return { ask(_b, key, _gen, sync, { of, method, args }) {
    let d = 1; for (const a of [of, ...args]) if (born.has(a)) d = Math.max(d, born.get(a) + 1);
    const node = args.find((a) => a && a.__key && typeof a.kind === "number" && a.view); const t = performance.now(), got = sync(); mark(got, d);
    const by = new Error().stack.split("\n").slice(1).filter((l) => !/bridge\.cjs|strategies|ts6\//.test(l)).slice(0, 3).map((l) => (/at (?:Object\.|async )?([\w.$<>]+)/.exec(l) ?? [])[1]).join("<");
    out.push({ m: method, d, us: Math.round((performance.now() - t) * 1e3), by, k: node && require("typescript/ast").SyntaxKind[node.kind], user: node && !/\.d\.[cm]?ts$/.test(node._sourceFile.fileName) }); return got; } };
};
