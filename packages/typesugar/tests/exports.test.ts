/**
 * The built entries: ESM and CommonJS export the same names, `required` has no
 * JavaScript, and every bundler `unplugin-typesugar` supports has an entry here.
 */
import { it, expect } from "vitest";
import { createRequire } from "node:module";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const pkgRoot = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

type Conditions = { import: { default?: string }; require: { default?: string } };
const readExports = (dir: string): Record<string, Conditions> =>
  require(path.join(dir, "package.json")).exports;

const own = readExports(pkgRoot);
const names = (m: object) =>
  Object.keys(m)
    .filter((k) => k !== "__esModule")
    .sort();

// `register` installs Node's module hooks when loaded.
const loadable = Object.entries(own).filter(([k]) => k !== "./required" && k !== "./register");

it.each(loadable)("%s exports the same names in ESM and CommonJS", async (_key, conditions) => {
  const esm = await import(pathToFileURL(path.join(pkgRoot, conditions.import.default!)).href);
  const cjs = require(path.join(pkgRoot, conditions.require.default!));
  expect(names(cjs).length).toBeGreaterThan(0);
  expect(names(cjs)).toEqual(names(esm));
});

it("./required has types and no JavaScript, so loading it fails", () => {
  expect(own["./required"].import.default).toBeUndefined();
  expect(own["./required"].require.default).toBeUndefined();
});

it("has an entry for every unplugin-typesugar entry", () => {
  const unplugin = readExports(path.resolve(pkgRoot, "../unplugin-typesugar"));
  const missing = Object.keys(unplugin).filter((k) => k !== "." && !(k in own));
  expect(missing).toEqual([]);
});
