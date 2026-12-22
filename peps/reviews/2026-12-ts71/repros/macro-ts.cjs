// Prototype: a macro package outside typesugar that calls require("typescript") (or imports it) gets the engine's TypeScript, whatever the project
// has installed. TypeScript 7's own main entry holds only the version, so without this such a macro fails with "ts.factory is undefined".
// usage: node --require ./macro-ts.cjs <repo>/packages/transformer/dist/cli.js check …
const fs = require("node:fs"), path = require("node:path"), { createRequire, registerHooks } = require("node:module"), { pathToFileURL, fileURLToPath } = require("node:url");
// The engine's TypeScript is the one the installed typesugar resolves (under Vite, process.argv[1] is Vite).
const installed = path.join(process.cwd(), "node_modules/typesugar/package.json"), home = fs.existsSync(installed) ? installed : process.argv[1];
const engine = createRequire(fs.realpathSync(home)).resolve("typescript"), url = pathToFileURL(engine).href;
registerHooks({ resolve(specifier, context, next) {
  if (specifier !== "typescript") return next(specifier, context); // "typescript/sync" and the other 7.1 entries stay the project's
  let found; try { found = next(specifier, context); } catch { return { url, format: "commonjs", shortCircuit: true }; } // not installed next to the package
  const pkg = path.join(path.dirname(path.dirname(fileURLToPath(found.url))), "package.json"); // <typescript>/lib/version.cjs
  return Number(JSON.parse(fs.readFileSync(pkg, "utf8")).version.split(".")[0]) >= 7 ? { url, format: "commonjs", shortCircuit: true } : found;
} });
