/**
 * Test helper: give a test file's own type a hand-written type rewrite.
 *
 * Production code derives rewrites from `@opaque` / `@adt` declarations
 * (transformer-core's providers). Tests that exercise one erasure rule in
 * isolation (an inline pattern, a custom accessor) register a provider here
 * instead. The provider still answers per declaration, never through a
 * build-wide name table: it accepts a declaration with the entry's name that
 * lives in the entry's `declarationFile` (or `sourceModule`, compared as a
 * module path), and the entry's `declarationFile` is set to that file.
 *
 * Providers registered here are removed after each test.
 */

import { afterEach } from "vitest";
import { registerTypeRewriteProvider, type TypeRewriteEntry } from "@typesugar/core";

/** A hand-written entry; `declarationFile` defaults to the matched declaration's file. */
export type TestTypeRewrite = Omit<TypeRewriteEntry, "declarationFile"> & {
  readonly declarationFile?: string;
};

const unregisters: Array<() => void> = [];

afterEach(() => {
  while (unregisters.length > 0) unregisters.pop()!();
});

/** Register `entry` for the declaration(s) it describes, until the test ends. */
export function provideTypeRewrite(entry: TestTypeRewrite): () => void {
  const unregister = provideTypeRewriteForFile(entry);
  unregisters.push(unregister);
  return unregister;
}

/**
 * Register `entry` for the rest of the test file (a top-level fixture). Each
 * test file runs with its own module instances, so it ends with the file.
 */
export function provideTypeRewriteForFile(entry: TestTypeRewrite): () => void {
  return registerTypeRewriteProvider({
    name: `test rewrite for ${entry.typeName}`,
    derive(declaration) {
      if (declaration.name.text !== entry.typeName) return undefined;
      const file = declaration.getSourceFile().fileName;
      if (!coversFile(file, entry)) return undefined;
      return { ...entry, declarationFile: file };
    },
  });
}

function normalizeSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

function stripScriptExtension(p: string): string {
  return p.replace(/\.d\.[cm]?ts$/, "").replace(/\.[cm]?[jt]sx?$/, "");
}

function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:[/\\]/.test(p);
}

const PACKAGE_CODE_DIRS = ["src", "dist", "lib", "build", "esm", "cjs"];

/**
 * Does the entry describe a declaration in `fileName`? Exact `declarationFile`
 * when given; else `sourceModule` as a module (absolute path, package subpath
 * under a usual code dir, or path suffix); else any file.
 */
function coversFile(fileName: string, entry: TestTypeRewrite): boolean {
  const file = stripScriptExtension(normalizeSlashes(fileName));
  if (entry.declarationFile) {
    return stripScriptExtension(normalizeSlashes(entry.declarationFile)) === file;
  }
  if (!entry.sourceModule) return true;
  const mod = normalizeSlashes(entry.sourceModule);
  if (isAbsolutePath(mod)) return stripScriptExtension(mod) === file;

  const sub = /^((?:@[^/]+\/)?([^/.][^/]*))\/(.+)$/.exec(mod);
  if (sub) {
    const [, fullPkg, pkgDir, rest] = sub;
    const subPath = stripScriptExtension(rest);
    for (const root of new Set([pkgDir, fullPkg])) {
      for (const dir of PACKAGE_CODE_DIRS) {
        const tail = `/${root}/${dir}/${subPath}`;
        if (file.endsWith(tail) || file.endsWith(`${tail}/index`)) return true;
      }
    }
  }

  const modulePath = stripScriptExtension(mod.replace(/^@/, "").replace(/^(\.\.?\/)+/, ""));
  return (
    file === modulePath ||
    file.endsWith("/" + modulePath) ||
    file.endsWith("/" + modulePath + "/index")
  );
}
