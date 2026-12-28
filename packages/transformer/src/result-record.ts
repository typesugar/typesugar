/**
 * What an expansion rests on, and whether that is still so (PEP-075).
 *
 * The rule: a run that uses a kept result gives what a run without it gives.
 * So everything an expansion read is recorded beside the result, and one
 * function, {@link stillHolds}, checks the record. The cache in memory and the
 * one on disk both ask it. What can't be recorded, such as the time, makes the
 * result one that isn't kept (`notCacheable`).
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as ts from "typescript";
import {
  answerNow,
  hashFileOnDisk,
  type Question,
  type RecordedAnswer,
  type ResolvedImport,
} from "@typesugar/core";

/** The file an import leads to now, or null. */
export type LeadsTo = (file: string, specifier: string, mode: ts.ResolutionMode) => string | null;

/** A file added or a package moved leaves every dependency as it was, but not what is imported. */
export function leadToTheSame(imports: readonly ResolvedImport[], leadsTo: LeadsTo): boolean {
  // No format is null once it has been through the disk cache's JSON.
  return imports.every(
    ([file, specifier, to, mode]) => leadsTo(file, specifier, mode ?? undefined) === to
  );
}

/** What the project's files say, taken together ({@link ProjectFiles}). */
export interface ProjectState {
  /** What they declare or bring in for files that don't import it. */
  readonly forAll: string;
  /** What is installed for them, and how their packages say that they are read. */
  readonly installed: string;
  /** The text of every one of them. */
  readonly texts: string;
  /** Which files they are, and what each imports from a package or a declaration file. */
  readonly imports: string;
}

/** Everything the expansion of one file rests on. Plain data: it is stored as JSON. */
export interface ResultRecord {
  /** The hash of the file's own text. */
  readonly contentHash: string;
  /** What applies to every file ({@link computeCacheConfigKey}). */
  readonly key: string;
  /** The files it imports, directly or not, and those that macros read, with their hashes. */
  readonly dependencies: Readonly<Record<string, string>>;
  /** The imports that led there, and those that a macro asked about (`recordImport`). */
  readonly imports: readonly ResolvedImport[];
  /** {@link ProjectState.forAll} */
  readonly forAll: string;
  /** {@link ProjectState.installed} */
  readonly installed: string;
  /** {@link ProjectState.texts}, if a macro looked at every file of the project. */
  readonly projectTexts?: string;
  /** {@link ProjectState.imports}, if a macro looked at those of every file. */
  readonly projectImports?: string;
  /** What macros asked apart from files. */
  readonly answers: readonly RecordedAnswer[];
  /** What was read that can't be asked again: the result isn't used in another process. */
  readonly notCacheable: readonly string[];
}

/** How things are now, to compare a record with. */
export interface CurrentState {
  readonly key: string;
  /** The current hash of a dependency. It is given the stored one, whose form says how it was made. */
  hashOf(dependency: string, stored: string): string | undefined;
  readonly leadsTo: LeadsTo;
  /** As last looked at. `lookAgain` also finds an edit that nobody has reported. */
  project(lookAgain?: boolean): ProjectState;
  /** The hash of the answer to a macro's question now (`answerNow`). */
  answer(question: Question, name: string): string;
}

/** Can an edit of any file of the project change the result? */
export const restsOnEveryFile = ({ projectTexts, projectImports }: ResultRecord): boolean =>
  projectTexts !== undefined || projectImports !== undefined;

/**
 * Is everything that `record` names as it was? Whether the result may be used at
 * all is another question (`notCacheable`).
 */
export function stillHolds(record: ResultRecord, contentHash: string, now: CurrentState): boolean {
  if (record.contentHash !== contentHash || record.key !== now.key) return false;
  for (const [file, stored] of Object.entries(record.dependencies)) {
    if (now.hashOf(file, stored) !== stored) return false;
  }
  if (!leadToTheSame(record.imports, now.leadsTo)) return false;
  const { projectTexts, projectImports } = record;
  const { forAll, installed, texts, imports } = now.project(restsOnEveryFile(record));
  if (record.forAll !== forAll || record.installed !== installed) return false;
  if (projectTexts !== undefined && projectTexts !== texts) return false;
  if (projectImports !== undefined && projectImports !== imports) return false;
  return record.answers.every(([question, name, answer]) => now.answer(question, name) === answer);
}

/**
 * What the result rests on apart from its dependencies, for a host that keeps results and
 * compares only files, such as webpack: the linked macro packages' own files, and whether
 * there is anything that isn't a file. A macro file that has changed since it was loaded
 * counts as such: the host would note the new text beside the old macro's output.
 */
export function apartFromDependencies(record: ResultRecord): {
  macroFiles?: Set<string>;
  restsOnMoreThanFiles?: true;
} {
  const macroFiles = new Set<string>();
  let more = record.notCacheable.length > 0 || restsOnEveryFile(record);
  for (const [question, name, answer] of record.answers) {
    if (question === "bytes" && answerNow(question, name) === answer) macroFiles.add(name);
    else more = true;
  }
  return {
    ...(macroFiles.size > 0 ? { macroFiles } : {}),
    ...(more ? { restsOnMoreThanFiles: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// What applies to every file
// ---------------------------------------------------------------------------

/**
 * The format of a stored entry. Bump on any change to the entry's shape
 * or to what a cached `code` means. "2": entries carry a `configKey` and
 * diagnostics (review findings #3/#15). "3": `code` has no type assertions
 * where it erased something, and `checked` is what to type-check. "4": entries
 * say which `// @ts-expect-error` comments accepted a macro's error. "5": entries
 * carry the imports that led to their dependencies. "6": the dependencies
 * include the files that macros read. "7": entries say what `erasableSyntaxOnly`
 * rejects in the source. "8": a diagnostic can be information (TS9602), which was
 * a warning. "9": entries carry one record of everything they rest on (PEP-075).
 * "10": generic instances are used, and built once per block or file (PEP-073).
 * "11": a record can rest on what the project's files import, and not on their texts.
 */
const FORMAT_VERSION = "11";

let cachedTypesugarVersion: string | undefined;

/**
 * The installed `@typesugar/transformer` version, read from its package.json
 * (walking up from this module). Part of every disk-cache key so upgrading
 * typesugar never serves output produced by an older transformer.
 */
export function getTypesugarVersion(): string {
  if (cachedTypesugarVersion !== undefined) return cachedTypesugarVersion;
  let version = "unknown";
  try {
    let dir = typeof __dirname === "string" ? __dirname : process.cwd();
    for (let i = 0; i < 8; i++) {
      const pkgPath = path.join(dir, "package.json");
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
          name?: string;
          version?: string;
        };
        if (pkg.name === "@typesugar/transformer" && pkg.version) {
          version = pkg.version;
          break;
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // keep "unknown"
  }
  cachedTypesugarVersion = version;
  return version;
}

let ownBuild: string | undefined;

/**
 * Which build of typesugar this is, when it isn't an installed one: in a checkout, a rebuilt
 * compiler has the version it had. The size and time of each JavaScript file of this package
 * and of typesugar's packages that it depends on; empty for an installed typesugar.
 */
export function buildInCheckout(packageFolder: string): string {
  const files: string[] = [];
  const seen = new Set<string>();
  const visit = (folder: string): void => {
    if (seen.has(folder) || isInstalled(folder + path.sep)) return;
    seen.add(folder);
    const manifest = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf-8")) as {
      dependencies?: Record<string, string>;
    };
    const dist = path.join(folder, "dist");
    for (const name of fs.existsSync(dist) ? fs.readdirSync(dist).sort() : []) {
      if (!/\.[cm]?js$/.test(name)) continue;
      const { size, mtimeMs } = fs.statSync(path.join(dist, name));
      files.push(`${folder} ${name} ${size} ${mtimeMs}`);
    }
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      const linked = path.join(folder, "node_modules", name);
      if (name.startsWith("@typesugar/") && fs.existsSync(linked)) visit(fs.realpathSync(linked));
    }
  };
  try {
    visit(fs.realpathSync(packageFolder));
  } catch {
    // No files to read, as in a browser.
  }
  return files.length > 0 ? shortHash(files.join("\n")) : "";
}

/**
 * `value` as text, the same for the same value whatever the order of its keys: a function
 * by its source, and an object that was met before by its number, so a cycle ends.
 */
export function stableStringify(value: unknown): string {
  const seen = new Map<object, number>();
  let getterDepth = 0;
  const write = (v: unknown): string => {
    if (typeof v === "bigint") return `${v}n`;
    if (typeof v === "function" || typeof v === "symbol") return JSON.stringify(String(v));
    if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "undefined";
    const known = seen.get(v);
    if (known !== undefined) return `#${known}`;
    seen.set(v, seen.size);
    if (Array.isArray(v)) return `[${v.map(write).join(",")}]`;
    if (v instanceof RegExp) return JSON.stringify(String(v));
    if (v instanceof Date) return `Date(${v.getTime()})`;
    if (v instanceof Map) return `Map(${[...v].map(write).join(",")})`;
    if (v instanceof Set) return `Set(${[...v].map(write).join(",")})`;
    const names = Object.keys(v).sort();
    // What an object of a class has, such as a `URL`. A getter may make a new one each time.
    const own = getterDepth < 3 ? gettersOf(v) : [];
    const entry = (k: string): string => `${JSON.stringify(k)}:${write(valueOf(v, k))}`;
    const entries = names.map(entry);
    getterDepth++;
    entries.push(...own.map(entry));
    getterDepth--;
    return `{${entries.join(",")}}`;
  };
  return write(value);
}

/** The getters that `value` has from its classes. */
function gettersOf(value: object): string[] {
  const found = new Set<string>();
  let from: object | null = Object.getPrototypeOf(value);
  // The last one is `Object.prototype`, also of an object from another realm.
  for (; from && Object.getPrototypeOf(from) !== null; from = Object.getPrototypeOf(from)) {
    for (const [name, { get }] of Object.entries(Object.getOwnPropertyDescriptors(from))) {
      if (get) found.add(name);
    }
  }
  return [...found].sort();
}

function valueOf(value: object, name: string): unknown {
  try {
    return (value as Record<string, unknown>)[name];
  } catch (error) {
    return String(error);
  }
}

export function shortHash(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** `TYPESUGAR_*` variables that change what is printed about a run, and not its output. */
const NOT_ABOUT_OUTPUT = new Set(["TYPESUGAR_PROFILE", "TYPESUGAR_VERBOSE"]);

/** What `comptime` and typesugar's own settings can see of the machine and the process. */
function environment(): unknown {
  const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions();
  const variables = Object.entries(process.env)
    .filter(([name]) => name.startsWith("TYPESUGAR_") && !NOT_ABOUT_OUTPUT.has(name))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const { platform, arch, version } = process;
  return { platform, arch, node: version, typescript: ts.version, timeZone, locale, variables };
}

/**
 * Key identifying everything that applies to every file: typesugar's version, the
 * format, the compiler options, the settings, the environment and what kind of
 * output is stored (e.g. expanded TS vs emitted JS -- two commands sharing a cache
 * dir must never read each other's entries). A setting is in it whether or not a
 * macro asked for it, so none can be forgotten.
 */
export function computeCacheConfigKey(parts: {
  compilerOptions?: Record<string, unknown>;
  cfgConfig?: unknown;
  /** The project's whole typesugar config. */
  settings?: unknown;
  kind?: string;
  extra?: unknown;
}): string {
  ownBuild ??= typeof __dirname === "string" ? buildInCheckout(path.dirname(__dirname)) : "";
  // Not the syntax tree of the tsconfig they were read from: it holds the file's
  // layout and numbers that TypeScript assigns as it goes.
  const { configFile: _configFile, ...compilerOptions } = parts.compilerOptions ?? {};
  return shortHash(
    stableStringify({
      version: getTypesugarVersion(),
      build: ownBuild,
      format: FORMAT_VERSION,
      environment: environment(),
      compilerOptions,
      cfgConfig: parts.cfgConfig ?? null,
      settings: parts.settings ?? null,
      kind: parts.kind ?? "expanded-ts",
      extra: parts.extra ?? null,
    })
  );
}

// ---------------------------------------------------------------------------
// Installed packages
// ---------------------------------------------------------------------------

/**
 * Where a package manager writes what it has installed, from the folder that holds
 * `node_modules`: pnpm, npm, Yarn (its `node_modules` linker, Yarn 1, Plug'n'Play).
 * Each changes with a version and, apart from Yarn 1's, with a patch.
 */
const INSTALLED_LISTS = [
  "node_modules/.pnpm/lock.yaml",
  "node_modules/.package-lock.json",
  "node_modules/.yarn-state.yml",
  "node_modules/.yarn-integrity",
  ".pnp.cjs",
];

export const isInstallList = (file: string): boolean =>
  INSTALLED_LISTS.some((list) => file.endsWith(path.sep + path.normalize(list)));

/** `folders` and all the folders above them. */
function* withThoseAbove(folders: Iterable<string>): Iterable<string> {
  const seen = new Set<string>();
  for (const folder of folders) {
    for (let dir = path.resolve(folder); !seen.has(dir); dir = path.dirname(dir)) {
      seen.add(dir);
      yield dir;
    }
  }
}

/** The lists of what is installed for `folders`. */
export function installListsFor(folders: Iterable<string>): string[] {
  return [...withThoseAbove(folders)].flatMap(installListsIn);
}

/** The lists in `folder` of what is installed in its `node_modules`. */
function installListsIn(folder: string): string[] {
  return INSTALLED_LISTS.map((list) => path.join(folder, list)).filter((f) => fs.existsSync(f));
}

/**
 * The lists that have the installed package that `file` is in. None if it was installed
 * without one (Bun, or by hand).
 */
export function installListsOf(file: string): string[] {
  const folders = [...file.matchAll(/[\\/]node_modules(?=[\\/])/g)].map((m) =>
    file.slice(0, m.index)
  );
  return folders.flatMap((folder) => installListsIn(folder || path.sep));
}

/**
 * What the package managers and the `package.json` files say about `folders` and all the
 * folders above them, since an import can lead there.
 */
export function installedFor(folders: Iterable<string>): string[] {
  const found: string[] = [];
  for (const dir of withThoseAbove(folders)) {
    for (const list of installListsIn(dir)) found.push(`${list} ${hashFileOnDisk(list)}`);
    const said = packageIn(dir);
    if (said !== undefined) found.push(`${dir} ${stableStringify(said)}`);
  }
  return found;
}

/** Is `file` in a folder named `node_modules`? */
export const isInstalled = (file: string): boolean => /[\\/]node_modules[\\/]/.test(file);

/** The `package.json` of the installed package that `file` is in, if it is in one. */
export function manifestOf(file: string | null): string | undefined {
  const [, folder] =
    /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(file ?? "") ?? [];
  return folder && path.join(folder, "package.json");
}

/** What the `package.json` in `folder` says about how the files there are read and found. */
function packageIn(folder: string): unknown {
  try {
    const text = fs.readFileSync(path.join(folder, "package.json"), "utf-8");
    const { name, type, imports, exports } = JSON.parse(text) as Record<string, unknown>;
    return { name, type, imports, exports };
  } catch {
    return undefined; // None here, or an unreadable one, which says nothing.
  }
}
