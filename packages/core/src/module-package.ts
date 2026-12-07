/**
 * The package a file or an import specifier belongs to.
 *
 * Macro identity is (module, export name), where `module` is a package
 * (PEP-060 item 8). These map a declaration's file, or an import specifier,
 * to that package, so a reference resolved through the checker can be matched
 * against a registered macro.
 */

/**
 * Map a file path to the package it belongs to, like "typesugar" or
 * "@typesugar/units"; undefined for a file outside any package.
 *
 * The LAST `node_modules/<pkg>` segment names the package: under pnpm's store
 * layout the real path is `node_modules/.pnpm/<id>/node_modules/<pkg>/` (the
 * checker reports realpaths), and the first segment is `.pnpm`. Inside this
 * monorepo, `packages/<name>/` maps to `@typesugar/<name>` (and
 * `packages/typesugar/` to `typesugar`).
 */
export function packageOfFile(fileName: string): string | undefined {
  const normalized = fileName.replace(/\\/g, "/");

  const nodeModulesMatches = [
    ...normalized.matchAll(/\/node_modules\/((?:@[^/]+\/)?[^/]+)/g),
  ].filter((m) => !m[1].startsWith("."));
  const nodeModulesMatch = nodeModulesMatches[nodeModulesMatches.length - 1];
  if (nodeModulesMatch) return nodeModulesMatch[1];

  const packagesMatch = normalized.match(/\/packages\/([a-z0-9-]+)\//);
  if (packagesMatch) {
    const pkgName = packagesMatch[1];
    return pkgName === "typesugar" ? "typesugar" : `@typesugar/${pkgName}`;
  }

  return undefined;
}

/**
 * The package an import specifier names: `@scope/name` for a scoped
 * specifier, the first segment otherwise (`@typesugar/std/syntax/do` →
 * `@typesugar/std`, `lodash/fp` → `lodash`). A relative or absolute specifier
 * names no package and is returned unchanged.
 */
export function packageOfSpecifier(specifier: string): string {
  if (specifier.startsWith(".") || specifier.startsWith("/")) return specifier;
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) return parts.slice(0, 2).join("/");
  return parts[0];
}
