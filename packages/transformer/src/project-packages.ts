/** What the project has installed, for `typesugar init` and `typesugar doctor`. */

import * as fs from "node:fs";
import * as path from "node:path";

export type PackageJson = {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
};

export function readPackageJson(dir: string): PackageJson | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf-8"));
  } catch {
    return undefined;
  }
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
  /** The version installed, or else the range that the project asks for. */
  version: string;
  major: number;
}

/** The project's own TypeScript, or undefined if it has none. */
export function projectTypeScript(cwd: string): ProjectTypeScript | undefined {
  const pkg = readPackageJson(cwd);
  const installed = findProjectTypeScript(cwd);
  // `^6.0.0` and `latest` say less than the installed version.
  const version =
    (installed && readPackageJson(installed)?.version) ??
    { ...pkg?.dependencies, ...pkg?.devDependencies }.typescript;
  if (!version) return undefined;
  const match = /(\d+)/.exec(version);
  // `latest` (and `next`) install TypeScript 7 since July 2026.
  const major = match ? Number(match[1]) : /^(latest|next)$/.test(version) ? 7 : NaN;
  return { version, major };
}
