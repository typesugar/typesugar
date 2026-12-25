/**
 * What the pipeline keeps of a file's expansion: in memory for one process
 * ({@link TransformCache}), and on disk between runs ({@link DiskTransformCache}).
 */

import type * as ts from "typescript";
import type { ErasedReads, RawSourceMap } from "@typesugar/core";
import { shortHash, stillHolds, type CurrentState, type ResultRecord } from "./result-record.js";
import type { TransformResult } from "./pipeline.js";
import type { FileFacts } from "./project-files.js";
import * as fs from "fs";
import * as path from "path";
import xxhashInit, { type XXHashAPI } from "xxhash-wasm";

export { computeCacheConfigKey, getTypesugarVersion, installedPackages } from "./result-record.js";

/** xxhash API - initialized lazily */
let xxhashApi: XXHashAPI | null = null;
let xxhashInitPromise: Promise<XXHashAPI> | null = null;

/**
 * Initialize xxhash for fast content hashing.
 * Call this early in build startup for best performance.
 * hashContent() will use fallback if not initialized.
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
 * Uses xxhash64 if initialized, falls back to DJB2 otherwise.
 *
 * @param content - String content to hash
 * @returns Hex string hash (16 chars for xxhash64, shorter for fallback)
 */
export function hashContent(content: string): string {
  if (xxhashApi) {
    // xxhash64 returns bigint, convert to hex string
    return xxhashApi.h64ToString(content);
  }

  // Fallback: DJB2 hash (32-bit, higher collision risk)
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

/**
 * Manifest entry for quick cache lookups
 */
interface ManifestEntry {
  /** Content hash of the source file */
  contentHash: string;
  /** Cache key (hash used for the cache file name) */
  cacheKey: string;
  /** Last access timestamp */
  lastAccess: number;
}

/**
 * DiskTransformCache - Content-addressable disk cache for transform results
 *
 * Stores transformed files in `.typesugar-cache/transforms/<hash>.json`.
 * A manifest file maps file names to cache keys for fast startup.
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
  private manifestPath: string;
  private manifest = new Map<string, ManifestEntry>();
  private dirty = false;

  /** Statistics for monitoring */
  public stats = {
    hits: 0,
    misses: 0,
    staleHits: 0,
    writes: 0,
  };

  constructor(cacheDir: string = ".typesugar-cache/transforms") {
    this.cacheDir = path.resolve(cacheDir);
    this.manifestPath = path.join(this.cacheDir, "manifest.json");
    this.loadManifest();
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
    const manifestEntry = this.manifest.get(fileName);
    if (!manifestEntry) {
      this.stats.misses++;
      return undefined;
    }

    // Content hash changed — stale
    if (manifestEntry.contentHash !== contentHash) {
      this.stats.staleHits++;
      return undefined;
    }

    // Load from disk
    const cacheFile = path.join(this.cacheDir, `${manifestEntry.cacheKey}.json`);
    try {
      if (!fs.existsSync(cacheFile)) {
        this.stats.misses++;
        return undefined;
      }

      const entry = JSON.parse(fs.readFileSync(cacheFile, "utf-8")) as DiskCacheEntry;

      // An entry of another format has no such record.
      if (!entry.record || !stillHolds(entry.record, contentHash, now)) {
        this.stats.staleHits++;
        return undefined;
      }

      // Update last access
      manifestEntry.lastAccess = Date.now();
      this.dirty = true;

      this.stats.hits++;
      return entry;
    } catch {
      this.stats.misses++;
      return undefined;
    }
  }

  /**
   * Store a transform result in the cache.
   */
  set(fileName: string, made: Omit<DiskCacheEntry, "timestamp">): void {
    const { contentHash } = made.record;
    const cacheKey = shortHash(`${fileName}\0${JSON.stringify(made.record)}`);
    const entry: DiskCacheEntry = { ...made, timestamp: Date.now() };
    const previousKey = this.manifest.get(fileName)?.cacheKey;

    // Write to disk
    try {
      if (!fs.existsSync(this.cacheDir)) {
        fs.mkdirSync(this.cacheDir, { recursive: true });
      }

      const cacheFile = path.join(this.cacheDir, `${cacheKey}.json`);
      fs.writeFileSync(cacheFile, JSON.stringify(entry), "utf-8");

      // The file's previous entry is superseded: delete it rather than
      // leaving an orphan behind on every edit.
      if (previousKey && previousKey !== cacheKey) {
        try {
          fs.unlinkSync(path.join(this.cacheDir, `${previousKey}.json`));
        } catch {
          // already gone
        }
      }

      // Update manifest
      this.manifest.set(fileName, {
        contentHash,
        cacheKey,
        lastAccess: Date.now(),
      });
      this.dirty = true;
      this.stats.writes++;
    } catch {
      // Cache write failure is non-fatal
    }
  }

  /**
   * Invalidate cache for a file.
   */
  invalidate(fileName: string): void {
    const manifestEntry = this.manifest.get(fileName);
    if (manifestEntry) {
      // Optionally delete the cache file
      const cacheFile = path.join(this.cacheDir, `${manifestEntry.cacheKey}.json`);
      try {
        fs.unlinkSync(cacheFile);
      } catch {
        // Ignore errors
      }
      this.manifest.delete(fileName);
      this.dirty = true;
    }
  }

  /**
   * Save the manifest to disk.
   * Call this at build end.
   */
  save(): void {
    if (!this.dirty) return;

    try {
      if (!fs.existsSync(this.cacheDir)) {
        fs.mkdirSync(this.cacheDir, { recursive: true });
      }

      const data: Record<string, ManifestEntry> = {};
      for (const [key, entry] of this.manifest) {
        data[key] = entry;
      }

      fs.writeFileSync(this.manifestPath, JSON.stringify(data, null, 2), "utf-8");
      this.dirty = false;
    } catch {
      // Manifest write failure is non-fatal
    }
  }

  private get factsPath(): string {
    return path.join(this.cacheDir, "files.json");
  }

  /**
   * What is known of the project's files from an earlier run with the same `key`
   * ({@link FileFacts}): a file is only parsed again when its text is another.
   */
  loadFacts(key: string): Map<string, FileFacts> {
    try {
      const stored = JSON.parse(fs.readFileSync(this.factsPath, "utf-8")) as {
        key: string;
        files: Record<string, FileFacts>;
      };
      if (stored.key === key) return new Map(Object.entries(stored.files));
    } catch {
      // None yet, or unreadable: they are found again.
    }
    return new Map();
  }

  saveFacts(key: string, facts: ReadonlyMap<string, FileFacts>): void {
    const text = JSON.stringify({ key, files: Object.fromEntries(facts) });
    try {
      if (fs.existsSync(this.factsPath) && fs.readFileSync(this.factsPath, "utf-8") === text) {
        return;
      }
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(this.factsPath, text, "utf-8");
    } catch {
      // As for the manifest: the next run finds them again.
    }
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
      `${this.stats.writes} writes, ${this.manifest.size} entries`
    );
  }

  /**
   * Get the number of entries in the manifest.
   */
  get size(): number {
    return this.manifest.size;
  }

  /**
   * Clear all cached entries.
   */
  clear(): void {
    try {
      // Delete all cache files
      if (fs.existsSync(this.cacheDir)) {
        for (const file of fs.readdirSync(this.cacheDir)) {
          if (file.endsWith(".json")) {
            fs.unlinkSync(path.join(this.cacheDir, file));
          }
        }
      }
    } catch {
      // Ignore errors
    }
    this.manifest.clear();
    this.dirty = true;
  }

  private loadManifest(): void {
    try {
      if (fs.existsSync(this.manifestPath)) {
        const data = JSON.parse(fs.readFileSync(this.manifestPath, "utf-8")) as Record<
          string,
          ManifestEntry
        >;
        for (const [key, entry] of Object.entries(data)) {
          this.manifest.set(key, entry);
        }
      }
    } catch {
      // Manifest load failure — start fresh
      this.manifest.clear();
    }
  }
}
