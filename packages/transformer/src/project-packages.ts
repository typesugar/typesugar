/** What the project has installed, for `typesugar init` and `typesugar doctor`. */

import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";

export type PackageJson = {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  typesugar?: { macros?: string };
};

export function readPackageJson(dir: string): PackageJson | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf-8"));
  } catch {
    return undefined;
  }
}

/** The names of the scripts in `cwd`'s package.json that match `command`. */
export function scriptsRunning(cwd: string, command: RegExp): string[] {
  return Object.entries(readPackageJson(cwd)?.scripts ?? {}).flatMap(([name, script]) =>
    typeof script === "string" && command.test(script) ? [name] : []
  );
}

/** The scripts that run ts-patch, or its compiler `tspc`, on the project's TypeScript. */
export function tsPatchScripts(cwd: string): string[] {
  return packagesSharingTypeScript(cwd).flatMap((dir, i) => {
    const where = i === 0 ? "" : ` (in ${path.relative(cwd, path.join(dir, "package.json"))})`;
    return scriptsRunning(dir, /\b(ts-patch|tspc)\b/).map((name) => name + where);
  });
}

/** `cwd` and every directory above it, nearest first. */
export function* selfAndAncestors(cwd: string): Generator<string> {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    yield dir;
    if (dir === path.dirname(dir)) return;
  }
}

/**
 * The directory of package `name` as Node finds it from `cwd`. In a workspace
 * it is often in the root's `node_modules`, declared only by the root.
 */
export function findInstalledPackage(cwd: string, name: string): string | undefined {
  // Yarn Plug'n'Play has no node_modules.
  if (process.versions.pnp) {
    try {
      const { resolve } = createRequire(path.join(cwd, "package.json"));
      return path.dirname(resolve(`${name}/package.json`));
    } catch {
      return undefined;
    }
  }
  for (const dir of selfAndAncestors(cwd)) {
    const candidate = path.join(dir, "node_modules", name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/**
 * The directory of the project's own TypeScript. In a project without one, npm can put the
 * package that typesugar's packages have under that name (`packages/typescript`) in its place;
 * that is not the project's.
 */
export function findProjectTypeScript(cwd: string): string | undefined {
  const dir = findInstalledPackage(cwd, "typescript");
  return dir && readPackageJson(dir)?.name === "@typesugar/typescript" ? undefined : dir;
}

export interface ProjectTypeScript {
  /** The version installed, or else what the project asks for. */
  version: string;
  /** Undefined if only installing would tell, such as for `latest` or `catalog:`. */
  major?: number;
}

/**
 * The TypeScript that the project's tools run: the one installed where Node finds it, declared or
 * not. If none is installed, the one declared.
 */
export function projectTypeScript(cwd: string): ProjectTypeScript | undefined {
  const installed = findProjectTypeScript(cwd);
  const version = installed && readPackageJson(installed)?.version;
  if (version) return { version, major: majorOf(version) };
  const range = declaredRange(readPackageJson(cwd));
  return range === undefined ? undefined : { version: range, major: majorOf(range) };
}

/**
 * The TypeScript that the project chose, in its own package.json or in that of its workspace. One
 * that is only installed came with another package, such as npm's pick for an optional peer
 * dependency.
 */
export function chosenTypeScript(cwd: string): ProjectTypeScript | undefined {
  for (const dir of packagesSharingTypeScript(cwd)) {
    const range = declaredRange(readPackageJson(dir));
    if (range !== undefined) {
      return projectTypeScript(cwd) ?? { version: range, major: majorOf(range) };
    }
  }
  return undefined;
}

/**
 * `cwd`, and the directories above it up to the one that has TypeScript installed (a workspace's
 * root); all of them if none has. What is above that one is another project's.
 */
function packagesSharingTypeScript(cwd: string): string[] {
  const dirs = [...selfAndAncestors(cwd)];
  const at = dirs.findIndex((dir) => fs.existsSync(path.join(dir, "node_modules", "typescript")));
  return at < 0 ? dirs : dirs.slice(0, at + 1);
}

/** Is it known that typesugar's editor plugin and ts-patch can't run on this one? They need 6. */
export function cannotRunPlugins(
  typescript: ProjectTypeScript | undefined
): typescript is ProjectTypeScript & { major: number } {
  return typescript?.major !== undefined && typescript.major !== 6;
}

function declaredRange(pkg: PackageJson | undefined): string | undefined {
  return { ...pkg?.dependencies, ...pkg?.devDependencies }.typescript;
}

/** The major version of `6.0.3`, `^6.0.0`, `~6.1` or `6.x`. Any other range may allow several. */
function majorOf(version: string): number | undefined {
  const match = /^[\^~=v]?(\d+)(\.[\dx*]+)*(-[\w.-]+)?$/.exec(version.trim());
  return match ? Number(match[1]) : undefined;
}
