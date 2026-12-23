/**
 * Which TypeScript a macro package from outside typesugar loads.
 *
 * Its `import ts from "typescript"` finds the project's, and TypeScript 7 has
 * no compiler API there. So a macro package gets the engine's own TypeScript.
 * Nothing else in the process does: a bundler or another loader keeps the
 * project's. The other entries (`typescript/sync`) stay the project's too.
 *
 * A library that a macro package loads is another package, so it keeps the
 * project's: a macro package has to bundle one that loads `typescript`.
 */

import * as fs from "node:fs";
import * as nodeModule from "node:module";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getUnsupportedTypeScriptReason } from "@typesugar/core";

interface Resolved {
  url: string;
  format?: string;
  shortCircuit?: boolean;
}
type NextResolve = (specifier: string, context: { parentURL?: string }) => Resolved;

/** `module.registerHooks`, from Node 22.15. */
type RegisterHooks = (hooks: {
  resolve(specifier: string, context: { parentURL?: string }, next: NextResolve): Resolved;
}) => void;

/** The folders of the macro packages that get the engine's TypeScript, by their real paths. */
const folders = new Set<string>();

/**
 * From now on, the macro package that `entry` (a real path) is a file of loads
 * the engine's TypeScript. Does nothing for one that already finds the same
 * file, as typesugar's own packages mostly do. Throws when it would get a TypeScript without a
 * compiler API and this Node can't change that.
 */
export function useEngineTypeScript(entry: string): void {
  const folder = packageFolder(entry);
  if (folders.has(folder)) return;
  const engines = typescriptOf(import.meta.url);
  const own = typescriptOf(entry);
  // Bundled into the VS Code extension, the engine has no file to give.
  if (!engines || own === engines) return;

  if (folders.size === 0) {
    const { registerHooks } = nodeModule as unknown as { registerHooks?: RegisterHooks };
    if (!registerHooks) return needsNewerNode(own);
    const url = pathToFileURL(engines).href;
    registerHooks({
      resolve: (specifier, context, next) =>
        specifier === "typescript" && isInMacroPackage(context.parentURL)
          ? { url, format: "commonjs", shortCircuit: true }
          : next(specifier, context),
    });
  }
  folders.add(folder);
}

function needsNewerNode(typescript: string | undefined): void {
  const found = typescript && nodeModule.createRequire(import.meta.url)(typescript);
  if (found && getUnsupportedTypeScriptReason(found) === undefined) return;
  throw new Error(
    `it needs TypeScript 6 and finds ${found ? `TypeScript ${found.version}` : "none"}. ` +
      `typesugar gives it one on Node 22.15 or later, and this is ${process.version}`
  );
}

/** Is it a file of one of the macro packages, and not of a package installed inside one? */
function isInMacroPackage(url: string | undefined): boolean {
  if (!url?.startsWith("file:")) return false;
  const file = fileURLToPath(url);
  for (const folder of folders) {
    const relative = path.relative(folder, file);
    const parts = relative.split(path.sep);
    if (!path.isAbsolute(relative) && parts[0] !== ".." && !parts.includes("node_modules")) {
      return true;
    }
  }
  return false;
}

/** The real path of the `typescript` that `file` would load. */
function typescriptOf(file: string): string | undefined {
  try {
    return fs.realpathSync(nodeModule.createRequire(file).resolve("typescript"));
  } catch {
    return undefined;
  }
}

/** The folder of the package that `file` is in. A `dist/cjs/package.json` has no name. */
function packageFolder(file: string): string {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf-8"));
      if (typeof manifest.name === "string") return dir;
    } catch {
      // None here, or not JSON.
    }
    if (dir === path.dirname(dir)) return path.dirname(file);
  }
}
