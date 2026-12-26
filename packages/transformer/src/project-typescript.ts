/**
 * What typesugar's TypeScript 6 takes from a project's TypeScript 7 or later:
 * its library files, and the targets, library names and options that 6 doesn't
 * know. So `"target": "es2026"` isn't an error, and macros see the built-in
 * types that the project's `tsc` sees.
 *
 * TypeScript 6 keeps the targets and library names it knows in tables, internal
 * ones and the same for every program. The tables hold a project's own names
 * while its tsconfig is read or a program is made for it (`inProject`): the
 * versions put the same name in different files, so what is right for one
 * project loses files of another.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import * as ts from "typescript";
import { copyCompilerOptions } from "@typesugar/transformer-core";

interface Tables {
  /** A library's name, as in `lib` or `/// <reference lib="…" />`, to its file. */
  libraries: ReadonlyMap<string, string>;
  /** A target's name to its `ScriptTarget`. */
  targets: ReadonlyMap<string, number>;
}

interface NewerTypeScript extends Tables {
  /** The path of its `package.json`. */
  manifest: string;
  /** The name in there: a project can have it under another. */
  name: string;
  version: string;
  /** The folder of its library files. */
  folder: string;
  /** Its `tsc`. */
  tsc: string;
  /** The user who owns the package. */
  owner: number;
  /** Its default target. */
  newest: number;
}

const { libMap, optionDeclarations } = ts as unknown as {
  libMap: Map<string, string>;
  optionDeclarations: readonly { name: string; type: string | Map<string, number> }[];
};
const targetMap = optionDeclarations.find((o) => o.name === "target")!.type as Map<string, number>;

/** TypeScript 6's own. */
const own: Tables = { libraries: new Map(libMap), targets: new Map(targetMap) };

/** By the path of the project's tsconfig. */
const known = new Map<string, NewerTypeScript | undefined>();

/** The TypeScript of the project that `configPath` configures, if it is newer than typesugar's. */
function newerTypeScript(configPath: unknown): NewerTypeScript | undefined {
  if (typeof configPath !== "string") return undefined;
  const config = path.resolve(configPath);
  if (!known.has(config)) known.set(config, readNewerTypeScript(config));
  return known.get(config);
}

/**
 * For the key of a cache of expansions: its version, whose library files say what the types of
 * the expanded code are. Undefined for a project that uses TypeScript 6's.
 */
export const newerVersion = (configPath: unknown): string | undefined =>
  newerTypeScript(configPath)?.version;

/** What the project has, of any version. */
function installedTypeScript(
  configPath: string
): { manifest: string; name: string; version: string; bin?: object } | undefined {
  try {
    const manifest = createRequire(path.resolve(configPath)).resolve("typescript/package.json");
    return { ...JSON.parse(fs.readFileSync(manifest, "utf-8")), manifest };
  } catch {
    return undefined;
  }
}

const isNewer = (version: string): boolean => Number.parseInt(version, 10) >= 7;

function readNewerTypeScript(config: string): NewerTypeScript | undefined {
  try {
    const { manifest, name, version, bin } = installedTypeScript(config)!;
    if (!isNewer(version)) return undefined;
    // From version 7, `tsc` and the library files are in the platform's package. The
    // project's `typescript` can be an alias, such as of `@typescript/native-preview`.
    const base = `@typescript/${path.posix.basename(name)}-${process.platform}-${process.arch}`;
    const platform = createRequire(manifest).resolve(`${base}/package.json`);
    const folder = path.join(path.dirname(platform), "lib");
    const tool = Object.keys(bin ?? {})[0] ?? "tsc"; // The preview's is `tsgo`.
    const tsc = path.join(folder, process.platform === "win32" ? `${tool}.exe` : tool);
    return {
      manifest,
      name,
      version,
      folder,
      tsc,
      owner: fs.statSync(manifest).uid,
      ...tablesOf(new Set(fs.readdirSync(folder))),
    };
  } catch {
    return undefined; // The project has none, or only part of one.
  }
}

/** The tables of the TypeScript that has these library files. */
function tablesOf(files: ReadonlySet<string>): Tables & { newest: number } {
  const names = new Set<string>();
  for (const file of files) {
    const name = /^lib\.(.+)\.d\.ts$/.exec(file)?.[1];
    // `lib.es2026.full.d.ts` is the default library of a target, not one to ask for.
    if (name && !name.endsWith(".full")) names.add(name);
  }
  const years = [...names]
    .flatMap((name) => /^es(20\d\d)$/.exec(name)?.[1] ?? [])
    .sort()
    .reverse();

  const fileOf = (name: string, file: string | undefined): string | undefined => {
    // `lib.es6.d.ts` is a target's default library too: the name is for `lib.es2015.d.ts`.
    if (names.has(name) && name !== "es6") return `lib.${name}.d.ts`;
    if (file && files.has(file)) return file;
    // What a year's library took over from `esnext` has its file there.
    const part = /^esnext(\..+)$/.exec(name)?.[1];
    const year = years.find((y) => names.has(`es${y}${part}`));
    return year && `lib.es${year}${part}.d.ts`;
  };
  const libraries = new Map<string, string>();
  for (const name of new Set([...own.libraries.keys(), ...names])) {
    const file = fileOf(name, own.libraries.get(name));
    if (file) libraries.set(name, file);
  }

  // `ScriptTarget` counts the years, and `esnext` is far above them. So 6 writes the JavaScript
  // of its newest year for one after that, as 7 does (`using` and decorators are lowered).
  const targets = new Map(own.targets);
  for (const year of years) targets.set(`es${year}`, targetOf(Number(year)));
  return { libraries, targets, newest: targetOf(Number(years[0])) };
}

const targetOf = (year: number): number => year - 2015 + ts.ScriptTarget.ES2015;

/** Whose names the tables hold: TypeScript 6's own when undefined. */
let current: NewerTypeScript | undefined;

function hold(names: NewerTypeScript | undefined): void {
  if (names === current) return;
  current = names;
  const { libraries, targets } = names ?? own;
  libMap.clear();
  for (const [name, file] of libraries) libMap.set(name, file);
  targetMap.clear();
  for (const [name, target] of targets) targetMap.set(name, target);
}

/**
 * What `use` returns, with the targets and library names of the project that
 * `configPath` configures. Read a tsconfig and make a program in here; without
 * a project, too, since the caller may be in one.
 */
export function inProject<T>(configPath: unknown, use: () => T): T {
  const before = current;
  hold(newerTypeScript(configPath));
  try {
    return use();
  } finally {
    hold(before);
  }
}

/** The rest of this process is `inProject`: for a command, which has a single project. */
export function stayInProject(configPath: string): void {
  hold(newerTypeScript(configPath));
}

/**
 * A project's options as TypeScript 6 needs them: with the name of the library
 * that the project's TypeScript takes by default, where 6 has another.
 */
export function withProjectDefaults(options: ts.CompilerOptions): ts.CompilerOptions {
  const newer = newerTypeScript(options.configFilePath);
  if (!newer) return options;
  const changes: ts.CompilerOptions = {};
  // 7 takes any version here, and 6 doesn't. What 6.0 deprecates, 7 has removed: it's an
  // error there whatever this says, and "5.0" leaves it one here.
  if (options.ignoreDeprecations !== undefined) changes.ignoreDeprecations = "5.0";
  if (!options.lib && !options.noLib) {
    const target = options.target ?? newer.newest;
    const isNewer = target > ts.ScriptTarget.ES2025 && target < ts.ScriptTarget.ESNext;
    const year = target - ts.ScriptTarget.ES2015 + 2015;
    changes.lib = [isNewer ? `lib.es${year}.full.d.ts` : ts.getDefaultLibFileName(options)];
  }
  return copyCompilerOptions(options, changes);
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
    host.getDefaultLibLocation = () => newer.folder;
    host.getDefaultLibFileName = (o) => path.join(newer.folder, ts.getDefaultLibFileName(o));
  }
  return host;
}

/** `ts.createCompilerHost`, with the library files of the project that `options` are for. */
export function createProjectHost(options: ts.CompilerOptions): ts.CompilerHost {
  return useProjectLibs(ts.createCompilerHost(options), options.configFilePath);
}

/** "Unknown compiler option", and the same with a suggestion. */
const UNKNOWN_OPTION = [5023, 5025];
/** Those, a value of the wrong type, and one that isn't among the option's. */
const OPTION_ERRORS = [...UNKNOWN_OPTION, 5024, 6046];

/**
 * The errors in a tsconfig, given the ones that TypeScript 6 found. An option
 * that 6 doesn't know may be one of the project's newer version: its own `tsc`
 * says what is wrong with those. (Its JSON schema for a tsconfig can't: it leaves
 * out some, such as `checkers`.) A value that 6 doesn't know stays an error, as 6
 * would do something else.
 */
export function errorsInProject(
  errors: readonly ts.Diagnostic[],
  configPath: string
): readonly ts.Diagnostic[] {
  const others = errors.filter((d) => !UNKNOWN_OPTION.includes(d.code));
  if (others.length === errors.length) return errors;
  const newer = newerTypeScript(configPath);
  const found = newer && optionErrorsOf(newer, path.resolve(configPath));
  if (!found) return errors;
  // By text, as the two versions can name a file in a linked folder differently.
  const isNew = (f: ts.Diagnostic) =>
    !others.some((d) => d.code === f.code && d.start === f.start && d.file?.text === f.file?.text);
  return [...others, ...found.filter(isNew)];
}

/**
 * May its `tsc` be run? Not a program that another user has put in a folder above
 * the project: 7's launcher runs one of these owners' only.
 */
function canRun({ tsc, owner }: NewerTypeScript): boolean {
  const owners = [0, process.geteuid?.(), owner];
  return owners.includes(fs.statSync(tsc, { throwIfNoEntry: false })?.uid);
}

/** The TypeScript of a project, for a program that asks its API (`project-checker/`). */
export type RunnableTypeScript = Pick<NewerTypeScript, "manifest" | "name" | "version" | "tsc">;

/** Is the project's TypeScript version 7 or later, also when it can't be run? */
export const hasNewerTypeScript = (configPath: string): boolean =>
  isNewer(installedTypeScript(configPath)?.version ?? "");

/** The project's TypeScript if it is version 7 or later and its `tsc` can be run; else what there is, in words. */
export function runnableTypeScript(configPath: string): RunnableTypeScript | string {
  const newer = newerTypeScript(configPath);
  if (newer) {
    if (canRun(newer)) return newer;
    const why = fs.existsSync(newer.tsc) ? "belongs to another user" : "is missing";
    return `TypeScript ${newer.version}, whose tsc ${why}`;
  }
  const installed = installedTypeScript(configPath);
  if (!installed) return "no TypeScript of its own";
  const { version } = installed;
  // Such as after `npm install --omit=optional`, or with `node_modules` from another machine.
  const lacks = isNewer(version)
    ? ` without its package for ${process.platform}-${process.arch}`
    : "";
  return `TypeScript ${version}${lacks}`;
}

/** What the project's own `tsc` finds wrong with the options; undefined if it can't say. */
function optionErrorsOf(newer: NewerTypeScript, config: string): ts.Diagnostic[] | undefined {
  if (!canRun(newer)) return undefined;
  const { tsc } = newer;
  // It names files from the folder in PWD, if that is a name of the one it runs in.
  const cwd = fs.realpathSync(path.dirname(config));
  const { status, stdout } = spawnSync(
    tsc,
    ["--showConfig", "--pretty", "false", "-p", config],
    // Without an error it lists every file of the project.
    { cwd, env: { ...process.env, PWD: cwd }, encoding: "utf-8", maxBuffer: Infinity }
  );
  if (status === 0) return [];
  if (!/^(.+\(\d+,\d+\): )?error TS\d+: /m.test(stdout ?? "")) return undefined;
  const errors: ts.Diagnostic[] = [];
  // `tsconfig.json(5,3): error TS5023: Unknown compiler option 'foo'.`
  const line = /^(.+)\((\d+),(\d+)\): error TS(\d+): (.+)$/gm;
  for (const [, name, row, column, code, messageText] of stdout.matchAll(line)) {
    if (!OPTION_ERRORS.includes(Number(code))) continue;
    const text = ts.sys.readFile(path.resolve(cwd, name));
    if (text === undefined) return undefined;
    const file = ts.parseJsonText(path.resolve(cwd, name), text);
    const start = file.getPositionOfLineAndCharacter(Number(row) - 1, Number(column) - 1);
    const category = ts.DiagnosticCategory.Error;
    errors.push({ file, start, length: 1, code: Number(code), category, messageText });
  }
  return errors;
}
