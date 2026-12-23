/**
 * What typesugar's TypeScript 6 takes from a project's TypeScript 7 or later:
 * its library files, and the targets and options that 6 doesn't know. So
 * `"target": "es2026"` isn't an error, and macros see the built-in types that
 * the project's `tsc` sees.
 *
 * TypeScript 6 keeps the targets and library names it knows in tables, internal
 * ones. The names that the project's version adds go into those: they then hold
 * wherever TypeScript reads a tsconfig (as in `watch`) or a library file.
 */

import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import * as ts from "typescript";
import { copyCompilerOptions } from "@typesugar/transformer-core";

interface NewerTypeScript {
  /** The folder of its package. */
  folder: string;
  /** The folder of its library files. */
  libs: string;
  /** The newest ES version that it has a target for, which is also its default. */
  newest: number;
}

/** TypeScript 6's names of library files, and its options with their named values. */
const { libMap, optionDeclarations } = ts as unknown as {
  libMap: Map<string, string>;
  optionDeclarations: readonly { name: string; type: string | Map<string, unknown> }[];
};

/** By the `package.json` of the project's TypeScript. */
const known = new Map<string, NewerTypeScript | undefined>();

/**
 * The TypeScript of the project that `configPath` configures, if it is newer than
 * typesugar's. From then on, TypeScript 6 knows that one's targets and library names.
 */
function newerTypeScript(configPath: unknown): NewerTypeScript | undefined {
  if (typeof configPath !== "string") return undefined;
  try {
    const require = createRequire(path.resolve(configPath));
    const manifest = require.resolve("typescript/package.json");
    if (!known.has(manifest)) known.set(manifest, readNewerTypeScript(manifest));
    return known.get(manifest);
  } catch {
    return undefined; // The project has none.
  }
}

function readNewerTypeScript(manifest: string): NewerTypeScript | undefined {
  const { version } = JSON.parse(fs.readFileSync(manifest, "utf-8"));
  if (!(Number.parseInt(version, 10) >= 7)) return undefined;
  // From version 7 the library files are in the package of the platform.
  const platform = `@typescript/typescript-${process.platform}-${process.arch}/package.json`;
  const libs = path.join(path.dirname(createRequire(manifest).resolve(platform)), "lib");

  const targets = optionDeclarations.find((o) => o.name === "target")!.type as Map<string, number>;
  let newest = 0;
  for (const file of fs.readdirSync(libs)) {
    const name = /^lib\.(.+)\.d\.ts$/.exec(file)?.[1];
    // `lib.es2026.full.d.ts` is the default library for a target, not a name to ask for.
    if (!name || name.endsWith(".full")) continue;
    if (!libMap.has(name)) libMap.set(name, file);
    const year = Number(/^es(20\d\d)$/.exec(name)?.[1] ?? 0);
    newest = Math.max(newest, year);
    // `ScriptTarget` counts the years, and `esnext` is far above them. So 6 writes the
    // JavaScript of its newest year for one after that, as 7 does (`using` and decorators are lowered).
    if (year && !targets.has(name)) targets.set(name, targetOf(year));
  }
  return { folder: path.dirname(manifest), libs, newest };
}

/** Reading the tsconfig at `configPath` then accepts what the project's TypeScript does. */
export function learnFromProject(configPath: string): void {
  newerTypeScript(configPath);
}

const targetOf = (year: number) => year - 2015 + ts.ScriptTarget.ES2015;

/**
 * `options`, naming the library that the project's TypeScript takes for its
 * target. TypeScript 6 has no name for a newer target's, and an older default.
 */
export function withProjectLibs(options: ts.CompilerOptions): ts.CompilerOptions {
  const newer = newerTypeScript(options.configFilePath);
  if (!newer || options.lib || options.noLib) return options;
  const target = options.target ?? targetOf(newer.newest);
  const lib =
    target > ts.ScriptTarget.ES2025 && target < ts.ScriptTarget.ESNext
      ? `lib.es${target - ts.ScriptTarget.ES2015 + 2015}.full.d.ts`
      : ts.getDefaultLibFileName(options);
  return copyCompilerOptions(options, { lib: [lib] });
}

/** Takes the library files from the project's TypeScript, if that is newer than typesugar's. */
export function useProjectLibs<
  Host extends {
    getDefaultLibLocation?(): string;
    getDefaultLibFileName(o: ts.CompilerOptions): string;
  },
>(host: Host, configPath: unknown): Host {
  const newer = newerTypeScript(configPath);
  if (newer) {
    host.getDefaultLibLocation = () => newer.libs;
    host.getDefaultLibFileName = (o) => path.join(newer.libs, ts.getDefaultLibFileName(o));
  }
  return host;
}

/** `ts.createCompilerHost`, with the library files of the project that `options` are for. */
export function createProjectHost(options: ts.CompilerOptions): ts.CompilerHost {
  return useProjectLibs(ts.createCompilerHost(options), options.configFilePath);
}

/** Is it the error for an option that only the project's TypeScript knows? */
export function isOptionOfProject(diagnostic: ts.Diagnostic, configPath: string): boolean {
  // TS5023: Unknown compiler option '{0}'. TS5025 has a suggestion as well.
  if (diagnostic.code !== 5023 && diagnostic.code !== 5025) return false;
  const newer = newerTypeScript(configPath);
  const { file, start, length } = diagnostic;
  if (!newer || !file || start === undefined || length === undefined) return false;
  const option = file.text.slice(start, start + length).replace(/^["']|["']$/g, "");
  return optionsOf(newer).has(option.toLowerCase());
}

/** Its compiler options, from the schema that editors use to complete a tsconfig. */
function optionsOf({ folder }: NewerTypeScript): Set<string> {
  const names = new Set<string>();
  try {
    const schema = fs.readFileSync(path.join(folder, "schemas", "tsconfig.schema.json"), "utf-8");
    JSON.parse(schema, function (key, value) {
      if (key === "compilerOptions") {
        for (const name of Object.keys(value?.properties ?? {})) names.add(name.toLowerCase());
      }
      return value;
    });
  } catch {
    // A version without the schema: its new options stay errors.
  }
  return names;
}
