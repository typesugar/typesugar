/**
 * Which TypeScript a macro package from outside typesugar loads.
 *
 * Its `import ts from "typescript"` finds the project's, and TypeScript 7 has
 * no compiler API there. So the files that its macros entry loads get the
 * engine's own TypeScript, if they are in that package or in another macro
 * package. Nothing else in the process does: a bundler or another loader keeps
 * the project's, and so do the files of a package that nothing loads for its
 * macros. The other entries (`typescript/sync`) stay the project's too.
 *
 * A library that a macro package loads isn't a macro package, so it keeps the
 * project's: a macro package has to bundle one that loads `typescript`. A file
 * that the process had loaded before the macros entry keeps it as well.
 *
 * This needs `module.registerHooks`. Without it, before Node 22.15 (and in
 * 23.0 to 23.4), a macro package needs TypeScript 6 in the project: there
 * `require()` of an ES module ignores the older `module.register`.
 */

import * as fs from "node:fs";
import * as nodeModule from "node:module";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as ts from "typescript";

interface Resolved {
  url: string;
  format?: string;
  shortCircuit?: boolean;
}
type NextResolve = (specifier: string, context: { parentURL?: string }) => Resolved;
type RegisterHooks = (hooks: {
  resolve(specifier: string, context: { parentURL?: string }, next: NextResolve): Resolved;
}) => void;

const { registerHooks } = nodeModule as unknown as { registerHooks?: RegisterHooks };

/** The names that load TypeScript 6's compiler API. */
const COMPILER_API = /^typescript(?:\/lib\/(?:typescript|tsserverlibrary)(?:\.js)?)?$/;

/** The files that get the engine's TypeScript, by URL. */
const macroFiles = new Set<string>();

/**
 * From now on `entry`, the file of a macros entry, and what it loads get the
 * engine's TypeScript. Does nothing when `entry` finds that one already.
 */
export function useEngineTypeScript(entry: string): void {
  if (!registerHooks) return;
  const engine = typescriptOf(fileURLToPath(import.meta.url));
  // Bundled into the VS Code extension, the engine has no file of its own to give.
  if (!engine || typescriptOf(entry) === engine || !isRunning(engine)) return;

  if (macroFiles.size === 0) {
    const url = pathToFileURL(engine).href;
    registerHooks({
      resolve(specifier, context, next) {
        const from = context.parentURL;
        if (from === undefined || !macroFiles.has(from)) return next(specifier, context);
        if (COMPILER_API.test(specifier)) return { url, format: "commonjs", shortCircuit: true };
        const found = next(specifier, context);
        if (isMacroFile(found.url, from)) macroFiles.add(found.url);
        return found;
      },
    });
  }
  macroFiles.add(pathToFileURL(entry).href);
}

/** Is `url`, which the macro file `from` loads, in the same package or in another macro package? */
function isMacroFile(url: string, from: string): boolean {
  if (!url.startsWith("file:")) return false;
  const { folder, manifest } = packageOf(fileURLToPath(url));
  return (
    manifest?.typesugar?.macros !== undefined || folder === packageOf(fileURLToPath(from)).folder
  );
}

/** Is `file` the TypeScript that this module runs on, and not another that it happens to find? */
function isRunning(file: string): boolean {
  return nodeModule.createRequire(file)(file).createProgram === ts.createProgram;
}

/** The real path of the TypeScript that `file` would load. */
function typescriptOf(file: string): string | undefined {
  try {
    const found = fs.realpathSync(nodeModule.createRequire(file).resolve("typescript"));
    if (packageOf(found).manifest?.name !== "@typesugar/typescript") return found;
    // The one that typesugar's packages have forwards to core's.
    return typescriptOf(nodeModule.createRequire(found).resolve("@typesugar/core/typescript.cjs"));
  } catch {
    return undefined;
  }
}

interface Manifest {
  name?: string;
  typesugar?: { macros?: unknown };
}

/** The package that `file` is in. A `dist/cjs/package.json` has no name, so it isn't one. */
function packageOf(file: string): { folder: string; manifest?: Manifest } {
  for (let folder = path.dirname(file); ; folder = path.dirname(folder)) {
    try {
      const text = fs.readFileSync(path.join(folder, "package.json"), "utf-8");
      const manifest: Manifest = JSON.parse(text);
      if (typeof manifest.name === "string") return { folder, manifest };
    } catch {
      // None here, or not JSON.
    }
    if (folder === path.dirname(folder)) return { folder: path.dirname(file) };
  }
}
