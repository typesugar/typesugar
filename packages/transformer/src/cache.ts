/**
 * What the pipeline keeps of a file's expansion: in memory for one process
 * ({@link TransformCache}), and on disk between runs ({@link DiskTransformCache}).
 */

import type * as ts from "typescript";
import type { ErasedReads, RawSourceMap } from "@typesugar/core";
import { shortHash, stillHolds, type CurrentState, type ResultRecord } from "./result-record.js";
import type { TransformResult } from "./pipeline.js";
import type { FileFacts } from "./project-files.js";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import xxhashInit, { type XXHashAPI } from "xxhash-wasm";

export { computeCacheConfigKey, getTypesugarVersion } from "./result-record.js";

/** xxhash API - initialized lazily */
let xxhashApi: XXHashAPI | null = null;
/** The function of the first hash: one of another function would make a text look changed. */
let hashText: ((content: string) => string) | undefined;
let xxhashInitPromise: Promise<XXHashAPI> | null = null;

/**
 * Initialize xxhash for fast content hashing.
 * Call this early in build startup for best performance.
 * hashContent() will use fallback, for the whole process, if not initialized by its first call.
 */
export async function initHasher(): Promise<void> {
  if (xxhashApi) return;
  if (!xxhashInitPromise) {
    xxhashInitPromise = xxhashInit();
  }
  xxhashApi = await xxhashInitPromise;
}

/**
 * Fast 64-bit content hash for cache invalidation.
 * Uses xxhash64 if initialized before its first call, falls back to DJB2 otherwise.
 *
 * @param content - String content to hash
 * @returns Hex string hash (16 chars for xxhash64, shorter for fallback)
 */
export function hashContent(content: string): string {
  hashText ??= xxhashApi?.h64ToString ?? djb2;
  return hashText(content);
}

/** 32-bit, so with a higher collision risk. */
function djb2(content: string): string {
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash;
  }
  return hash.toString(36);
}

/** A file's expansion, and what it rests on */
export interface TransformCacheEntry {
  result: TransformResult;
  record: ResultRecord;
}

/**
 * Dependency graph for tracking file relationships
 */
export class DependencyGraph {
  /** Map from file to its dependencies (files it imports) */
  private dependencies = new Map<string, Set<string>>();
  /** Map from file to its dependents (files that import it) */
  private dependents = new Map<string, Set<string>>();

  /**
   * Add dependencies for a file
   */
  setDependencies(fileName: string, deps: Set<string>): void {
    // Remove old dependency relationships
    const oldDeps = this.dependencies.get(fileName);
    if (oldDeps) {
      for (const dep of oldDeps) {
        this.dependents.get(dep)?.delete(fileName);
      }
    }

    // Add new dependency relationships
    this.dependencies.set(fileName, deps);
    for (const dep of deps) {
      let depSet = this.dependents.get(dep);
      if (!depSet) {
        depSet = new Set();
        this.dependents.set(dep, depSet);
      }
      depSet.add(fileName);
    }
  }

  /**
   * Get all files that depend on the given file
   */
  getDependents(fileName: string): Set<string> {
    return this.dependents.get(fileName) ?? new Set();
  }

  /**
   * Get all dependencies of the given file
   */
  getDependencies(fileName: string): Set<string> {
    return this.dependencies.get(fileName) ?? new Set();
  }

  /**
   * Get all transitive dependents (files that directly or indirectly depend on this file)
   */
  getTransitiveDependents(fileName: string): Set<string> {
    const visited = new Set<string>();
    const stack = [fileName];

    while (stack.length > 0) {
      const current = stack.pop()!;
      const deps = this.dependents.get(current);
      if (deps) {
        for (const dep of deps) {
          if (!visited.has(dep)) {
            visited.add(dep);
            stack.push(dep);
          }
        }
      }
    }

    return visited;
  }

  /**
   * Remove a file from the dependency graph
   */
  remove(fileName: string): void {
    // Remove from dependencies
    const deps = this.dependencies.get(fileName);
    if (deps) {
      for (const dep of deps) {
        this.dependents.get(dep)?.delete(fileName);
      }
    }
    this.dependencies.delete(fileName);

    // Remove from dependents
    const depSet = this.dependents.get(fileName);
    if (depSet) {
      for (const dep of depSet) {
        this.dependencies.get(dep)?.delete(fileName);
      }
    }
    this.dependents.delete(fileName);
  }

  /**
   * Clear the entire dependency graph
   */
  clear(): void {
    this.dependencies.clear();
    this.dependents.clear();
  }
}

/**
 * The expansions of one process, with what each of them depends on
 */
export class TransformCache {
  /** Transform results (keyed by file name) */
  private transformed = new Map<string, TransformCacheEntry>();

  /** Dependency graph for invalidation tracking */
  private depGraph = new DependencyGraph();

  /** Maximum cache size (LRU eviction) */
  private maxSize: number;

  /** Access order for LRU eviction */
  private accessOrder: string[] = [];

  constructor(options: { maxSize?: number } = {}) {
    this.maxSize = options.maxSize ?? 1000;
  }

  // ---------------------------------------------------------------------------
  // Transform results
  // ---------------------------------------------------------------------------

  /**
   * Get transform result from the cache
   */
  getTransformed(fileName: string): TransformCacheEntry | undefined {
    const entry = this.transformed.get(fileName);
    if (entry) {
      this.recordAccess(fileName);
    }
    return entry;
  }

  /**
   * Set transform result in the cache
   */
  setTransformed(fileName: string, entry: TransformCacheEntry): void {
    this.transformed.set(fileName, entry);
    this.depGraph.setDependencies(fileName, new Set(Object.keys(entry.record.dependencies)));
    this.recordAccess(fileName);
    this.evictIfNeeded();
  }

  /** Is everything that the file's expansion rests on as it was ({@link stillHolds})? */
  holds(fileName: string, contentHash: string, now: CurrentState): boolean {
    const entry = this.transformed.get(fileName);
    return !!entry && stillHolds(entry.record, contentHash, now);
  }

  // ---------------------------------------------------------------------------
  // Invalidation
  // ---------------------------------------------------------------------------

  /**
   * Invalidate cache for a single file
   */
  invalidate(fileName: string): void {
    this.transformed.delete(fileName);

    // Also invalidate dependents
    const dependents = this.depGraph.getTransitiveDependents(fileName);
    for (const dep of dependents) {
      this.transformed.delete(dep);
    }
  }

  /**
   * Invalidate cache for multiple files
   */
  invalidateMany(fileNames: Iterable<string>): void {
    for (const fileName of fileNames) {
      this.invalidate(fileName);
    }
  }

  /**
   * Clear all caches
   */
  clear(): void {
    this.transformed.clear();
    this.depGraph.clear();
    this.accessOrder = [];
  }

  // ---------------------------------------------------------------------------
  // Dependency tracking
  // ---------------------------------------------------------------------------

  /**
   * Get all files that depend on the given file
   */
  getDependents(fileName: string): Set<string> {
    return this.depGraph.getDependents(fileName);
  }

  /**
   * Get transitive dependents
   */
  getTransitiveDependents(fileName: string): Set<string> {
    return this.depGraph.getTransitiveDependents(fileName);
  }

  // ---------------------------------------------------------------------------
  // Stats & Debugging
  // ---------------------------------------------------------------------------

  /**
   * Get cache statistics
   */
  getStats(): {
    transformedCount: number;
    accessOrderLength: number;
  } {
    return {
      transformedCount: this.transformed.size,
      accessOrderLength: this.accessOrder.length,
    };
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private recordAccess(fileName: string): void {
    const index = this.accessOrder.indexOf(fileName);
    if (index !== -1) {
      this.accessOrder.splice(index, 1);
    }
    this.accessOrder.push(fileName);
  }

  private evictIfNeeded(): void {
    while (this.accessOrder.length > this.maxSize) {
      const oldest = this.accessOrder.shift();
      if (oldest) {
        this.transformed.delete(oldest);
        this.depGraph.remove(oldest);
      }
    }
  }
}

// =============================================================================
// Disk Transform Cache
// =============================================================================

/**
 * Entry stored on disk for transformed files
 */
export interface DiskCacheEntry {
  /** Transformed code */
  code: string;
  /** Source map (JSON string) */
  sourceMap: string | null;
  /** The text to type-check, when it isn't `code` (`CheckedText`, without its mapper). */
  checked?: { code: string; sourceMap: RawSourceMap | null; erasedReads: ErasedReads };
  /** What the expansion rests on */
  record: ResultRecord;
  /** Macro diagnostics reported when the entry was produced (replayed on a hit) */
  diagnostics?: unknown[];
  /** `TransformResult.expectedErrors` of that expansion */
  expectedErrors?: readonly number[];
  /** `TransformResult.unerasable` of that expansion */
  unerasable?: readonly ts.TextSpan[];
  /** Timestamp when entry was created */
  timestamp: number;
}

interface StoredFacts {
  key: string;
  files: Record<string, FileFacts>;
}

/** typesugar's own folder in a project. */
const OWN_FOLDER = ".typesugar-cache";

const DAY = 24 * 60 * 60 * 1000;
/** An entry that no run has used for so long goes: its source file may be gone, or renamed. */
const KEPT_UNUSED = 30 * DAY;
/** An entry, or what a run that was killed left of one. */
const ENTRY = /^([0-9a-f]{16}|files)\.entry(\.[0-9a-f-]+\.tmp)?$/;

/**
 * Keeps `folder`, which holds expanded code, out of git and npm: the code has what `comptime`
 * read, which can be a secret. It ignores all of `.typesugar-cache`, or a folder of another name
 * that has nothing but entries. With anything else in it the folder is the user's, who decides.
 */
export function keepOutOfGit(folder: string): void {
  const parts = folder.split(path.sep);
  const own = parts.lastIndexOf(OWN_FOLDER);
  const ignored = own < 0 ? folder : parts.slice(0, own + 1).join(path.sep);
  const ignore = path.join(ignored, ".gitignore");
  if (fs.existsSync(ignore)) return;
  if (own >= 0 || fs.readdirSync(folder).every((name) => ENTRY.test(name))) {
    fs.writeFileSync(ignore, "*\n", "utf-8");
  }
}

/** Removes the files in `folder` whose names match `ours` and that are unused for 30 days. */
export function removeUnusedFiles(folder: string, ours: RegExp): void {
  let names: string[];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return; // None, or unreadable.
  }
  for (const name of names) {
    if (!ours.test(name)) continue;
    const file = path.join(folder, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > KEPT_UNUSED) fs.rmSync(file, { force: true });
    } catch {
      // Another run removed it first, or it can't be removed.
    }
  }
}

/**
 * Expansions kept between runs, one file for each source file, in
 * `.typesugar-cache/transforms/<hash of its path>.entry`.
 *
 * Runs at the same time can share a folder: a file is put there whole, and there is no
 * index of them for one run to write over another's. Each starts with the hash of the rest, so
 * a damaged one counts as none.
 *
 * @example
 * ```typescript
 * const diskCache = new DiskTransformCache('.typesugar-cache/transforms');
 *
 * // Check cache
 * const entry = diskCache.get(fileName, contentHash, now);
 * if (entry) {
 *   return { code: entry.code, sourceMap: JSON.parse(entry.sourceMap) };
 * }
 *
 * // Transform and cache
 * const { code, sourceMap, record } = transform(fileName);
 * diskCache.set(fileName, { code, sourceMap: JSON.stringify(sourceMap), record });
 * ```
 */
export class DiskTransformCache {
  private cacheDir: string;
  private isKeptOutOfGit = false;

  /** Statistics for monitoring */
  public stats = {
    hits: 0,
    misses: 0,
    staleHits: 0,
    writes: 0,
  };

  constructor(cacheDir: string = ".typesugar-cache/transforms") {
    this.cacheDir = path.resolve(cacheDir);
    this.removeIndexed();
    try {
      // CI may have restored the entries without the `.gitignore`.
      if (fs.existsSync(this.cacheDir)) this.ignoreOnce();
    } catch {
      // Tried again before anything is written.
    }
  }

  /**
   * Get a cached transform result.
   *
   * @param fileName - The source file path
   * @param contentHash - Hash of the source file content
   * @param now - How things are now
   * @returns The cached entry if valid, undefined otherwise
   */
  get(fileName: string, contentHash: string, now: CurrentState): DiskCacheEntry | undefined {
    const entry = this.read(this.entryPath(fileName)) as DiskCacheEntry | undefined;
    if (!entry) {
      this.stats.misses++;
      return undefined;
    }
    if (!stillHolds(entry.record, contentHash, now)) {
      this.stats.staleHits++;
      return undefined;
    }
    this.stats.hits++;
    this.markUsed(this.entryPath(fileName));
    return entry;
  }

  /** The time of an entry's file says when it was last used, to the day. */
  private markUsed(file: string): void {
    try {
      const now = new Date();
      if (now.getTime() - fs.statSync(file).mtimeMs > DAY) fs.utimesSync(file, now, now);
    } catch {
      // A read-only folder: nothing is removed from it either.
    }
  }

  /** Removes the entries that no run has used for 30 days. Only after a write: else none is new. */
  removeUnused(): void {
    if (this.stats.writes > 0) removeUnusedFiles(this.cacheDir, ENTRY);
  }

  private ignoreOnce(): void {
    if (this.isKeptOutOfGit) return;
    keepOutOfGit(this.cacheDir);
    this.isKeptOutOfGit = true;
  }

  /**
   * Store a transform result in the cache, in place of the file's previous one.
   */
  set(fileName: string, made: Omit<DiskCacheEntry, "timestamp">): void {
    const entry: DiskCacheEntry = { ...made, timestamp: Date.now() };
    if (this.write(this.entryPath(fileName), entry)) this.stats.writes++;
  }

  /**
   * Invalidate cache for a file.
   */
  invalidate(fileName: string): void {
    try {
      fs.rmSync(this.entryPath(fileName), { force: true });
    } catch {
      // It can't be removed; its record still says that it is out of date.
    }
  }

  /**
   * remove-in 0.7.0: 0.5.0 had an index, `manifest.json`, and named entries by their content.
   * Nothing reads those now. The folder is the user's choice and may hold a `manifest.json` of
   * something else, so only a folder with that index is cleared, and only of such names.
   */
  private removeIndexed(): void {
    const index = path.join(this.cacheDir, "manifest.json");
    try {
      const listed = Object.values(
        JSON.parse(fs.readFileSync(index, "utf-8")) as Record<string, { cacheKey?: unknown }>
      ).map((entry) => entry.cacheKey);
      if (!listed.every((key) => typeof key === "string" && /^[0-9a-f]{16}$/.test(key))) return;
      if (listed.length === 0) return;
      for (const name of fs.readdirSync(this.cacheDir)) {
        const isOld = /^[0-9a-f]{16}\.json$/.test(name) || name === "manifest.json";
        if (isOld) fs.rmSync(path.join(this.cacheDir, name), { force: true });
      }
    } catch {
      // None, or not ours.
    }
  }

  private entryPath(fileName: string): string {
    return path.join(this.cacheDir, `${shortHash(fileName)}.entry`);
  }

  /** What {@link write} wrote; undefined if there is none, or it is damaged. */
  private read(file: string): unknown {
    try {
      const text = fs.readFileSync(file, "utf-8");
      const end = text.indexOf("\n");
      const json = text.slice(end + 1);
      return text.slice(0, end) === shortHash(json) ? JSON.parse(json) : undefined;
    } catch {
      return undefined;
    }
  }

  /** Did it work? A run goes on without: the folder may be read-only, or the disk full. */
  private write(file: string, value: unknown): boolean {
    const part = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      const json = JSON.stringify(value);
      fs.mkdirSync(this.cacheDir, { recursive: true });
      this.ignoreOnce();
      fs.writeFileSync(part, `${shortHash(json)}\n${json}`, "utf-8");
      fs.renameSync(part, file);
      return true;
    } catch {
      try {
        fs.rmSync(part, { force: true });
      } catch {
        // It can't be removed either.
      }
      return false;
    }
  }

  private get factsPath(): string {
    return path.join(this.cacheDir, "files.entry");
  }

  /**
   * What is known of the project's files from an earlier run with the same `key`
   * ({@link FileFacts}): a file is only parsed again when its text is another.
   */
  loadFacts(key: string): Map<string, FileFacts> {
    const stored = this.read(this.factsPath) as StoredFacts | undefined;
    return new Map(stored?.key === key ? Object.entries(stored.files) : []);
  }

  saveFacts(key: string, facts: ReadonlyMap<string, FileFacts>): void {
    const stored: StoredFacts = { key, files: Object.fromEntries(facts) };
    if (JSON.stringify(this.read(this.factsPath)) === JSON.stringify(stored)) return;
    this.write(this.factsPath, stored);
  }

  /**
   * Get statistics as a formatted string.
   */
  getStatsString(): string {
    const total = this.stats.hits + this.stats.misses + this.stats.staleHits;
    const hitRate = total > 0 ? ((this.stats.hits / total) * 100).toFixed(1) : "0.0";
    return (
      `DiskCache: ${this.stats.hits} hits, ${this.stats.misses} misses, ` +
      `${this.stats.staleHits} stale (${hitRate}% hit rate), ` +
      `${this.stats.writes} writes`
    );
  }

  /**
   * Clear all cached entries.
   */
  clear(): void {
    try {
      // Delete all cache files
      if (fs.existsSync(this.cacheDir)) {
        for (const file of fs.readdirSync(this.cacheDir)) {
          if (ENTRY.test(file)) {
            fs.unlinkSync(path.join(this.cacheDir, file));
          }
        }
      }
    } catch {
      // Ignore errors
    }
  }
}
