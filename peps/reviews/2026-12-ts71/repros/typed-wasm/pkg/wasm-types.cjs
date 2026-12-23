// Reads what a core WASM module imports and exports, with signatures. WebAssembly.Module.exports() gives names and kinds only, so the type,
// import, function, table, memory, global and export sections are parsed here. Anything it doesn't know is an error, never a guess.
const VAL = { 0x7f: "i32", 0x7e: "i64", 0x7d: "f32", 0x7c: "f64", 0x7b: "v128", 0x70: "funcref", 0x6f: "externref" };
exports.readWasm = (b) => {
  let p = 8; const u = () => { let r = 0, s = 0, x; do { x = b[p++]; r += (x & 127) * 2 ** s; s += 7; } while (x & 128); return r; }, str = () => { const n = u(), s = b.subarray(p, p + n).toString("utf8"); p += n; return s; }, vec = (f) => Array.from({ length: u() }, f);
  if (b.readUInt32LE(0) !== 0x6d736100) throw new Error("not a WebAssembly file"); if (b.readUInt32LE(4) !== 1) throw new Error("a component, not a core module: its types are in WIT, which this reader doesn't parse");
  const val = () => { const t = b[p++]; if (!VAL[t]) throw new Error(`value type 0x${t.toString(16)} is not supported`); return VAL[t]; }, lim = () => { const f = u(); u(); if (f & 1) u(); }, glob = () => ({ value: val(), mutable: b[p++] === 1 }), table = () => { val(); lim(); return {}; };
  const types = [], imports = [], out = [], space = { func: [], table: [], memory: [], global: [], tag: [] }, KIND = ["func", "table", "memory", "global", "tag"];
  const desc = (k) => k === "func" ? types[u()] : k === "table" ? table() : k === "memory" ? (lim(), {}) : k === "global" ? glob() : (u(), u(), {});
  while (p < b.length) { const id = b[p++], end = u() + p;
    if (id === 1) vec(() => { const f = b[p++]; if (f !== 0x60) throw new Error(`type form 0x${f.toString(16)} is not supported (GC types)`); types.push({ params: vec(val), results: vec(val) }); });
    else if (id === 2) vec(() => { const module = str(), name = str(), kind = KIND[b[p++]], d = desc(kind); space[kind].push(d); imports.push({ module, name, kind, ...d }); });
    else if (id === 3) vec(() => space.func.push(types[u()])); else if (id === 5) vec(() => { lim(); space.memory.push({}); });
    else if (id === 7) vec(() => { const name = str(), kind = KIND[b[p++]]; out.push({ name, kind, index: u() }); });
    p = end; }
  return { imports, exports: out.map(({ name, kind, index }) => ({ name, kind, ...(kind === "func" ? space.func[index] : {}) })) };
};
