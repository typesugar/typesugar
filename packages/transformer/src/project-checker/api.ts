/**
 * The API of a project's own TypeScript (7.1 or later), and the process that
 * answers it. The types are 7.1's, from the development dependency; the code is
 * whatever version the project has.
 */

import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import type * as Ast from "typescript-7/ast";
import type * as Fs from "typescript-7/fs";
import type * as Sync from "typescript-7/sync";
import * as ts from "typescript";
import { config } from "@typesugar/core";
import type { RunnableTypeScript } from "../project-typescript.js";

export type { Ast, Sync };
export type Node7 = Ast.Node;
export type Type7 = Sync.Type;
export type Symbol7 = Sync.Symbol;
export type Signature7 = Sync.Signature;

export interface Api {
  readonly sync: typeof Sync;
  readonly ast: typeof Ast;
  readonly fs: typeof Fs;
  /** The connection to the process, one for each TypeScript and folder of a project. */
  readonly process: Sync.API;
  /** `7.1.2` */
  readonly version: string;
}

/** By the path of the manifest and the folder. */
const running = new Map<string, Api>();

/**
 * The API of `typescript`, with its process running; the reason in words if it can't be used.
 * `folder` is the tsconfig's: 7.1 looks for the packages of `types` from where its process runs.
 */
export function startApi(typescript: RunnableTypeScript, folder: string): Api | string {
  const { manifest, name, version, tsc } = typescript;
  const key = JSON.stringify([manifest, folder]);
  const known = running.get(key);
  if (known) return known;
  const [major, minor] = version.split(".").map(Number);
  if (major === 7 && minor < 1) return `TypeScript ${version}, which can't be asked about types`;
  const load = createRequire(manifest);
  let modules: Omit<Api, "process" | "version">;
  try {
    modules = {
      sync: load(`${name}/sync`) as typeof Sync,
      ast: load(`${name}/ast`) as typeof Ast,
      fs: load(`${name}/fs`) as typeof Fs,
    };
  } catch (error) {
    return `TypeScript ${version}, whose API can't be loaded (${messageOf(error)})`;
  }
  const other = differentFlag(modules.sync);
  if (other) return `TypeScript ${version}, whose ${other} isn't the one typesugar knows`;
  let process: Sync.API | undefined;
  try {
    fs.accessSync(tsc, fs.constants.X_OK);
    process = withSettings(() => new modules.sync.API({ tsserverPath: tsc, cwd: folder }));
    askNothing(process); // One that ends at once is only noticed here.
  } catch (error) {
    process?.close();
    return `TypeScript ${version}, which can't be started (${messageOf(error)})`;
  }
  const api = { ...modules, process, version };
  running.set(key, api);
  return api;
}

/** A message to the process, for whether an answer comes. */
const askNothing = (process: Sync.API): unknown => process.parseCommandLine([]);

/**
 * After a question that failed: has the process ended, or lost count of its answers? What the
 * API throws doesn't tell that from a fault that the process reports and lives on after.
 */
export function stopIfEnded(api: Api): boolean {
  try {
    askNothing(api.process);
    return false;
  } catch {
    stopApi(api);
    return true;
  }
}

/**
 * Ends the process of `api`: the next program gets another. Without a word to it, because an
 * answer may be left unread. `API.close` says which snapshots to let go, and on Windows both sides
 * would then wait for ever, each for the other to read.
 */
export function stopApi(api: Api): void {
  for (const [key, known] of running) if (known === api) running.delete(key);
  try {
    const { client } = api.process as unknown as { client?: { channel?: { close(): void } } };
    if (client?.channel) client.channel.close();
    else api.process.close();
  } catch {
    // It has ended already.
  }
}

/** Ends the processes. For tests: they end with this one. */
export function stopApis(): void {
  [...running.values()].forEach(stopApi);
}

/**
 * Settings of the Go runtime that the process is started with (PEP-072 D3).
 * - `GOGC`: it collects garbage half as often, which costs 27-48 MB and saves about 4% of the CPU
 *   of a whole check.
 * - `GOMAXPROCS`: a question keeps one thread busy, and a check four (its `--checkers`). With a
 *   thread for every core, waking the others took up to half of the process's CPU. Where macros
 *   don't ask, it saves nothing. They ask the process that the check started before.
 */
const settings = (): Record<string, string> => ({
  GOGC: "200",
  ...(config.get("checker") === "project" && os.availableParallelism() > 4 && { GOMAXPROCS: "4" }),
});

/** Calls `start` with {@link settings}, except what the user has set. The API passes the environment on. */
function withSettings<T>(start: () => T): T {
  const wanted = settings();
  const added = Object.keys(wanted).filter((name) => process.env[name] === undefined);
  for (const name of added) process.env[name] = wanted[name];
  try {
    return start();
  } finally {
    for (const name of added) delete process.env[name];
  }
}

/**
 * The flags that types and symbols carry are passed on as they are, so they have
 * to have the same numbers. (Object and check flags don't; `objects.ts` translates them.)
 */
function differentFlag(sync: typeof Sync): string | undefined {
  const pairs = {
    TypeFlags: [ts.TypeFlags, sync.TypeFlags],
    SymbolFlags: [ts.SymbolFlags, sync.SymbolFlags],
    TypeFormatFlags: [ts.TypeFormatFlags, sync.TypeFormatFlags],
    SymbolFormatFlags: [ts.SymbolFormatFlags, sync.SymbolFormatFlags],
    NodeBuilderFlags: [ts.NodeBuilderFlags, sync.NodeBuilderFlags],
    ElementFlags: [ts.ElementFlags, sync.ElementFlags],
    SignatureKind: [ts.SignatureKind, sync.SignatureKind],
    IndexKind: [ts.IndexKind, sync.IndexKind],
    TypePredicateKind: [ts.TypePredicateKind, sync.TypePredicateKind],
  } as unknown as Record<string, [Record<string, number>, Record<string, number>]>;
  for (const [name, [six, seven]] of Object.entries(pairs)) {
    if (!seven) return name;
    for (const [key, value] of Object.entries(six)) {
      // A single flag: what a combination covers can grow, or shrink to nothing.
      const isSingle = typeof value === "number" && value !== 0 && (value & (value - 1)) === 0;
      if (isSingle && key in seven && seven[key] !== value) return `${name}.${key}`;
    }
  }
  return undefined;
}

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
