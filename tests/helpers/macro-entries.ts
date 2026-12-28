import * as fs from "fs";
import * as path from "path";

const packages = path.join(__dirname, "../../packages");

/** The file that each package's `typesugar.macros` names, as `import` finds it. */
export const macroEntries = fs.readdirSync(packages).flatMap((name): [string, string][] => {
  const dir = path.join(packages, name);
  const file = path.join(dir, "package.json");
  if (!fs.existsSync(file)) return [];
  const { typesugar, exports } = JSON.parse(fs.readFileSync(file, "utf-8"));
  // A facade names another package, which is in the list itself.
  if (!typesugar?.macros?.startsWith(".")) return [];
  const entry = exports[typesugar.macros];
  return [[name, path.join(dir, entry.import?.default ?? entry)]];
});

/** The file that `import module` runs. */
export function runtimeOf(module: string): string {
  const dir = path.join(packages, module.replace("@typesugar/", ""));
  const { exports } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf-8"));
  return path.join(dir, exports["."].import.default);
}
