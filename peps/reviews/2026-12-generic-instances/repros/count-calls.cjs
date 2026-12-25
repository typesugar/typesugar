// Counts what a command asks the type checker:  node --require ./count-calls.cjs <path to typesugar's cli.js> check
// The count is the same on every run, whatever else the machine does. The checks TypeScript makes itself don't count.
const fs = require("node:fs"), path = require("node:path");
// npm may give each typesugar package a copy of TypeScript of its own.
const cli = path.dirname(fs.realpathSync(process.argv[1]));
const homes = [cli, ...["core", "macros", "transformer", "transformer-core"].map((p) => path.join(cli, "../../@typesugar", p))];
const copies = new Set(homes.flatMap((dir) => { try { return [require.resolve("typescript", { paths: [dir] })]; } catch { return []; } }));
let calls = 0;
const seen = new WeakSet();
function count(checker) {
  if (!seen.has(checker)) {
    seen.add(checker);
    for (const [name, f] of Object.entries(checker)) if (typeof f === "function") checker[name] = (...args) => (calls++, f(...args));
  }
  return checker;
}
for (const copy of copies) {
  const ts = require(copy);
  const createProgram = (...args) => {
    const program = ts.createProgram(...args), get = program.getTypeChecker;
    program.getTypeChecker = () => count(get());
    return program;
  };
  require.cache[copy].exports = { ...ts, createProgram };
}
process.on("exit", () => console.error(`${calls} checker calls`));
