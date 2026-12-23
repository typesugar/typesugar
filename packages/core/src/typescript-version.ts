/**
 * The TypeScript version guard (PEP-060 item 1, PEP-071 Wave 1).
 *
 * typesugar's engine is built on TypeScript's JavaScript compiler API
 * (`ts.factory`, `ts.createProgram`, transformers, the type checker), which
 * TypeScript 7 removed: its package root exports only the version. So every
 * package that needs the API depends on TypeScript 6 itself, under the name
 * `typescript` (see `packages/typescript`), and a project can have any version
 * as its own. Another version still gets in two ways:
 *
 * - an `overrides` or `resolutions` entry for `typescript` in the project
 *   replaces typesugar's copy too;
 * - a program that loads typesugar hands it its own TypeScript, or a
 *   `ts.Program` made by it: the editor (tsserver), `tspc` (ts-patch) and
 *   ts-loader.
 *
 * Without this guard that fails on the first `ts.factory` access with an opaque
 * "Cannot read properties of undefined", or, with TypeScript 5, reads types
 * wrongly: 6.0 renumbered `ts.TypeFlags`. Every host calls
 * {@link assertSupportedTypeScript} once, before it touches the compiler API.
 *
 * This module only reads `version`/`versionMajorMinor`/`factory`/`createProgram`
 * from the module it is given, so it is safe to call on TypeScript 7.
 */

import * as ts from "typescript";

/** The `typescript` versions typesugar's engine runs on. */
export const SUPPORTED_TYPESCRIPT_RANGE = ">=6.0.0 <7.0.0";

const SUPPORTED_MAJOR = 6;

/** Troubleshooting entry the guard's message links to. */
export const TYPESCRIPT_SUPPORT_URL =
  "https://typesugar.org/getting-started/troubleshooting#typescript-7";

/** Thrown by {@link assertSupportedTypeScript} for a TypeScript typesugar cannot run on. */
export class UnsupportedTypeScriptError extends Error {
  /** The `version` the rejected module reported (`"unknown"` if none). */
  readonly typescriptVersion: string;

  constructor(message: string, typescriptVersion: string) {
    super(message);
    this.name = "UnsupportedTypeScriptError";
    this.typescriptVersion = typescriptVersion;
  }
}

interface TypeScriptLike {
  version?: unknown;
  versionMajorMinor?: unknown;
  factory?: unknown;
  createProgram?: unknown;
  default?: unknown;
}

/**
 * ESM-interop wrappers (`import ts from "typescript"` through some bundlers)
 * can put the real module under `default`. Prefer whichever object actually
 * carries a `version`.
 */
function unwrap(tsModule: unknown): TypeScriptLike {
  const mod = (tsModule ?? {}) as TypeScriptLike;
  if (typeof mod.version !== "string" && mod.default && typeof mod.default === "object") {
    return mod.default as TypeScriptLike;
  }
  return mod;
}

/**
 * Why `tsModule` can't run typesugar, or `undefined` if it can: it isn't
 * TypeScript 6, or it lacks `ts.factory` / `ts.createProgram`.
 *
 * `host` names the program that `tsModule` belongs to ("The editor"). Without
 * it, `tsModule` is typesugar's own copy.
 */
export function getUnsupportedTypeScriptReason(
  tsModule: unknown,
  host?: string
): string | undefined {
  const mod = unwrap(tsModule);
  const version = typeof mod.version === "string" ? mod.version : "unknown";
  const majorMinor = typeof mod.versionMajorMinor === "string" ? mod.versionMajorMinor : version;
  const major = Number.parseInt(majorMinor, 10);

  // Node's ESM view of a CJS module may expose only some names directly, with
  // the full module under `default`; accept the API from either.
  const full =
    mod.default && typeof mod.default === "object" ? (mod.default as TypeScriptLike) : mod;
  const hasApi =
    (mod.factory ?? full.factory) !== undefined &&
    typeof (mod.createProgram ?? full.createProgram) === "function";
  if (major === SUPPORTED_MAJOR && hasApi) return undefined;

  const found =
    major === SUPPORTED_MAJOR
      ? `TypeScript ${version} without its compiler API (ts.factory, ts.createProgram)`
      : `TypeScript ${version}`;
  return host === undefined
    ? `[typesugar] typesugar needs its own TypeScript ${SUPPORTED_MAJOR} but got ${found}. ` +
        `An "overrides" or "resolutions" entry for "typescript" in your package.json ` +
        `replaces it for every package; see ${TYPESCRIPT_SUPPORT_URL}`
    : `[typesugar] ${host} runs ${found}, and typesugar needs TypeScript ${SUPPORTED_MAJOR} ` +
        `there: npm install --save-dev typescript@${SUPPORTED_MAJOR}; see ${TYPESCRIPT_SUPPORT_URL}`;
}

/** Modules already accepted, so repeat calls from several hosts cost nothing. */
const accepted = new WeakSet<object>();

/**
 * Throw an {@link UnsupportedTypeScriptError} with one actionable message if
 * `tsModule` can't run typesugar. It is the TypeScript of the program named by
 * `host`, or typesugar's own. Call once per host, before the first
 * compiler-API access.
 */
export function assertSupportedTypeScript(tsModule: unknown = ts, host?: string): void {
  const key = typeof tsModule === "object" && tsModule !== null ? tsModule : undefined;
  if (key && accepted.has(key)) return;
  const reason = getUnsupportedTypeScriptReason(tsModule, host);
  if (reason !== undefined) {
    const version = unwrap(tsModule).version;
    throw new UnsupportedTypeScriptError(reason, typeof version === "string" ? version : "unknown");
  }
  if (key) accepted.add(key);
}

/**
 * Throw an {@link UnsupportedTypeScriptError} if `program` was made by a
 * TypeScript whose types this one misreads. A tool that hands over only its
 * program, such as ts-loader, doesn't say which TypeScript it runs.
 */
export function assertProgramOfSupportedTypeScript(program: ts.Program): void {
  // 6.0 renumbered the flags, and `TypeFlags.String` with them.
  if (program.getTypeChecker().getStringType().flags === ts.TypeFlags.String) return;
  throw new UnsupportedTypeScriptError(
    `[typesugar] The build tool that runs typesugar (such as ts-loader) uses another TypeScript, ` +
      `and typesugar needs TypeScript ${SUPPORTED_MAJOR} there: ` +
      `npm install --save-dev typescript@${SUPPORTED_MAJOR}; see ${TYPESCRIPT_SUPPORT_URL}`,
    "unknown"
  );
}

assertSupportedTypeScript();
