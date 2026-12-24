// Prototype: a macro package outside typesugar that calls require("typescript") (or imports it) gets the engine's TypeScript, whatever the project
// has installed. TypeScript 7's own main entry holds only the version, so without this such a macro fails with "ts.factory is undefined".
// Only macro packages (a "typesugar" field with "macros" in their package.json) are redirected: other tools in the process, such as ts-loader, keep the project's.
// usage: node --require ./macro-ts.cjs <repo>/packages/transformer/dist/cli.js check …
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module"), { pathToFileURL, fileURLToPath } = require("node:url");
// The engine's TypeScript is the one the installed typesugar resolves (under Vite, process.argv[1] is Vite).
const installed = path.join(process.cwd(), "node_modules/typesugar/package.json"), home = fs.existsSync(installed) ? installed : process.argv[1];
const engine = Module.createRequire(fs.realpathSync(home)).resolve("typescript"), url = pathToFileURL(engine).href, known = new Map();
const isMacroPackage = (file) => { // the nearest package.json that has a name
  const dir = path.dirname(file); if (known.has(dir)) return known.get(dir);
  let r = false; for (let d = dir; ; d = path.dirname(d)) { let p; try { p = JSON.parse(fs.readFileSync(path.join(d, "package.json"), "utf8")); } catch {} if (p?.name) { r = !!p.typesugar?.macros && !/^(@typesugar\/|(unplugin-)?typesugar$)/.test(p.name); break; } if (d === path.dirname(d)) break; }
  known.set(dir, r); return r; };
// "typescript/sync" and the other 7.1 entries stay the project's.
if (Module.registerHooks) Module.registerHooks({ resolve: (s, c, next) => s === "typescript" && c.parentURL?.startsWith("file:") && isMacroPackage(fileURLToPath(c.parentURL)) ? { url, format: "commonjs", shortCircuit: true } : next(s, c) });
else { // Node before 22.15: one hook for require(), and one on Node's loader thread for import
  const find = Module._resolveFilename; Module._resolveFilename = function (s, parent, ...rest) { return s === "typescript" && parent?.filename && isMacroPackage(parent.filename) ? engine : find.call(this, s, parent, ...rest); };
  const code = `import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url"; const known = new Map(); const isMacroPackage = ${isMacroPackage}; export const resolve = (s, c, next) => s === "typescript" && c.parentURL?.startsWith("file:") && isMacroPackage(fileURLToPath(c.parentURL)) ? { url: ${JSON.stringify(url)}, format: "commonjs", shortCircuit: true } : next(s, c);`;
  Module.register("data:text/javascript," + encodeURIComponent(code)); }
