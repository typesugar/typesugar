// The one loader the macro's output calls. No import source and no .wasm import: Node 22.12 has neither. Compiles once per URL.
const compiled = new Map();
const compile = async (url) => url.protocol === "file:" ? WebAssembly.compile(await process.getBuiltinModule("node:fs/promises").readFile(url)) : WebAssembly.compileStreaming(fetch(url));
export const wasmModule = Object.assign(() => { throw new Error("wasmModule() must be expanded by typesugar at build time"); }, {
  load: (url) => async (imports) => { let m = compiled.get(url.href); if (!m) compiled.set(url.href, m = compile(url)); return (await WebAssembly.instantiate(await m, imports)).exports; } });
export const owned = (ptr, free) => ({ ptr, [Symbol.dispose]() { free(ptr); } });
