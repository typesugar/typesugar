/**
 * Lazy iterator pipeline with single-pass fusion
 *
 * Collects chained operations (.map, .filter, .flatMap, etc.) and
 * executes them in a single pass over the source when a terminal
 * operation is called. No intermediate arrays are allocated.
 */

import type { PipelineStep } from "./types.js";

/**
 * A lazy, fused iterator pipeline.
 *
 * Chain operations build up an IR of steps. Terminal operations
 * (`toArray`, `reduce`, `find`, etc.) fuse the steps and iterate
 * the source exactly once.
 *
 * @example
 * ```typescript
 * const result = new LazyPipeline([1, 2, 3, 4, 5])
 *   .filter(x => x % 2 === 0)
 *   .map(x => x * 10)
 *   .toArray(); // [20, 40] — single pass, no intermediate arrays
 * ```
 */
export class LazyPipeline<T> implements Iterable<T> {
  private readonly source: Iterable<unknown>;
  private readonly steps: PipelineStep[];

  constructor(source: Iterable<T>, steps?: PipelineStep[]) {
    this.source = source as Iterable<unknown>;
    this.steps = steps ?? [];
  }

  private chain(step: PipelineStep): LazyPipeline<any> {
    return new LazyPipeline<any>(this.source, [...this.steps, step]);
  }

  /** Transform each element */
  map<U>(f: (value: T) => U): LazyPipeline<U> {
    return this.chain({ type: "map", f });
  }

  /** Keep only elements that satisfy the predicate */
  filter(predicate: (value: T) => boolean): LazyPipeline<T> {
    return this.chain({ type: "filter", predicate });
  }

  /** Map each element to an iterable and flatten */
  flatMap<U>(f: (value: T) => Iterable<U>): LazyPipeline<U> {
    return this.chain({ type: "flatMap", f });
  }

  /** Take the first `count` elements */
  take(count: number): LazyPipeline<T> {
    return this.chain({ type: "take", count });
  }

  /** Skip the first `count` elements */
  drop(count: number): LazyPipeline<T> {
    return this.chain({ type: "drop", count });
  }

  /** Take elements while predicate holds, stop at first failure */
  takeWhile(predicate: (value: T) => boolean): LazyPipeline<T> {
    return this.chain({ type: "takeWhile", predicate });
  }

  /** Skip elements while predicate holds, emit once it fails */
  dropWhile(predicate: (value: T) => boolean): LazyPipeline<T> {
    return this.chain({ type: "dropWhile", predicate });
  }

  /** Zip with another iterable, yielding pairs [this[i], other[i]] */
  zip<U>(other: Iterable<U>): LazyPipeline<[T, U]> {
    return this.chain({ type: "zip", other }) as LazyPipeline<[T, U]>;
  }

  /** Emit running accumulations: f(init,x1), f(f(init,x1),x2), ... (`init` itself is not emitted) */
  scan<Acc>(f: (acc: Acc, value: T) => Acc, init: Acc): LazyPipeline<Acc> {
    return this.chain({ type: "scan", f, init }) as LazyPipeline<Acc>;
  }

  /** Emit only distinct elements (by value or by keyFn) */
  distinct(keyFn?: (value: T) => unknown): LazyPipeline<T> {
    return this.chain({ type: "distinct", keyFn });
  }

  /**
   * Run the pipeline one item at a time, for `for...of`, spread and anything
   * else that takes an iterable, another pipeline included.
   */
  [Symbol.iterator](): Iterator<T> {
    return pull(this.source, this.steps) as Iterator<T>;
  }

  // ---------------------------------------------------------------------------
  // Terminal operations — these drive the single-pass execution
  // ---------------------------------------------------------------------------

  /** Collect all results into an array */
  toArray(): T[] {
    const result: T[] = [];
    this.run((value) => {
      result.push(value as T);
      return false;
    });
    return result;
  }

  /** Fold elements left-to-right into a single value */
  reduce<Acc>(f: (acc: Acc, value: T) => Acc, init: Acc): Acc {
    let acc = init;
    this.run((value) => {
      acc = f(acc, value as T);
      return false;
    });
    return acc;
  }

  /** Find the first element matching the predicate */
  find(predicate: (value: T) => boolean): T | null {
    let result: T | null = null;
    this.run((value) => {
      if (!predicate(value as T)) return false;
      result = value as T;
      return true;
    });
    return result;
  }

  /** True if any element satisfies the predicate */
  some(predicate: (value: T) => boolean): boolean {
    let found = false;
    this.run((value) => (found = !!predicate(value as T)));
    return found;
  }

  /** True if all elements satisfy the predicate */
  every(predicate: (value: T) => boolean): boolean {
    let failed = false;
    this.run((value) => (failed = !predicate(value as T)));
    return !failed;
  }

  /** Count the number of elements */
  count(): number {
    let n = 0;
    this.run(() => {
      n++;
      return false;
    });
    return n;
  }

  /** Execute a side effect for each element */
  forEach(f: (value: T) => void): void {
    this.run((value) => {
      f(value as T);
      return false;
    });
  }

  /** First element, or null if empty */
  first(): T | null {
    let result: T | null = null;
    this.run((value) => {
      result = value as T;
      return true;
    });
    return result;
  }

  /** Last element, or null if empty */
  last(): T | null {
    let result: T | null = null;
    this.run((value) => {
      result = value as T;
      return false;
    });
    return result;
  }

  /** Collect into a Map using key/value extractors */
  toMap<K, V>(keyFn: (value: T) => K, valueFn: (value: T) => V): Map<K, V> {
    const map = new Map<K, V>();
    this.run((value) => {
      map.set(keyFn(value as T), valueFn(value as T));
      return false;
    });
    return map;
  }

  /** Group elements by a key function */
  groupBy<K>(keyFn: (value: T) => K): Map<K, T[]> {
    const groups = new Map<K, T[]>();
    this.run((value) => {
      const key = keyFn(value as T);
      const group = groups.get(key);
      if (group) group.push(value as T);
      else groups.set(key, [value as T]);
      return false;
    });
    return groups;
  }

  /** Partition elements into [pass, fail] based on predicate */
  partition(predicate: (value: T) => boolean): [T[], T[]] {
    const pass: T[] = [];
    const fail: T[] = [];
    this.run((value) => {
      (predicate(value as T) ? pass : fail).push(value as T);
      return false;
    });
    return [pass, fail];
  }

  /** Minimum element (uses optional comparator, defaults to < ) */
  min(compare?: (a: T, b: T) => number): T | null {
    const by = compare ?? defaultCompare;
    return this.best((value, best) => by(value, best) < 0);
  }

  /** Maximum element (uses optional comparator, defaults to > ) */
  max(compare?: (a: T, b: T) => number): T | null {
    const by = compare ?? defaultCompare;
    return this.best((value, best) => by(value, best) > 0);
  }

  private best(beats: (value: T, best: T) => boolean): T | null {
    let best: T | null = null;
    let first = true;
    this.run((value) => {
      if (first || beats(value as T, best as T)) best = value as T;
      first = false;
      return false;
    });
    return best;
  }

  /** Sum of numeric elements */
  sum(this: LazyPipeline<number>): number {
    let total = 0;
    this.run((value) => {
      total += value as number;
      return false;
    });
    return total;
  }

  /** Join string elements with a separator */
  join(this: LazyPipeline<string>, separator: string = ","): string {
    let result = "";
    let first = true;
    this.run((value) => {
      result = first ? (value as string) : result + separator + (value as string);
      first = false;
      return false;
    });
    return result;
  }

  /** Send every item that comes out of the steps to `sink`, until it says stop. */
  private run(sink: Sink): void {
    const zipped = new Set<Iterator<unknown>>();
    const first = stages(this.steps, sink, zipped);
    if (!first) return;
    let failed = false;
    try {
      for (const value of this.source) {
        if (first(value)) break;
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      closeAll(zipped, failed);
    }
  }
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/** Takes one item; true means "send no more", all the way back to the source. */
type Sink = (value: unknown) => boolean;

/**
 * The steps as one function from a source item to `sink`, with state of its
 * own, so that a pipeline can run any number of times. Undefined when a
 * `take` lets nothing through: then nothing may be read either. The iterators
 * `zip` opens are added to `zipped`, for the caller to close.
 */
function stages(
  steps: readonly PipelineStep[],
  sink: Sink,
  zipped: Set<Iterator<unknown>>
): Sink | undefined {
  let next = sink;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step.type === "take" && itemCount(step.count) <= 0) return undefined;
    next = stage(step, next, zipped);
  }
  return next;
}

/**
 * One step in front of `next`. A callback is taken out of its step before it
 * is called, so it gets no `this`.
 */
function stage(step: PipelineStep, next: Sink, zipped: Set<Iterator<unknown>>): Sink {
  switch (step.type) {
    case "map": {
      const { f } = step;
      return (value) => next(f(value));
    }
    case "filter": {
      const { predicate } = step;
      return (value) => (predicate(value) ? next(value) : false);
    }
    case "flatMap": {
      const { f } = step;
      return (value) => {
        for (const item of f(value)) {
          if (next(item)) return true;
        }
        return false;
      };
    }
    case "take": {
      let left = itemCount(step.count);
      // The last item goes all the way through (a flatMap may make many items
      // of it) before the source is told to stop.
      return (value) => {
        left--;
        return next(value) || left <= 0;
      };
    }
    case "drop": {
      let left = itemCount(step.count);
      return (value) => {
        if (left <= 0) return next(value);
        left--;
        return false;
      };
    }
    case "takeWhile": {
      const { predicate } = step;
      return (value) => (predicate(value) ? next(value) : true);
    }
    case "dropWhile": {
      const { predicate } = step;
      let dropping = true;
      return (value) => {
        if (dropping && predicate(value)) return false;
        dropping = false;
        return next(value);
      };
    }
    case "zip": {
      let other: Iterator<unknown> | undefined;
      return (value) => {
        other ??= step.other[Symbol.iterator]();
        // One that ends or throws has closed itself: it is only listed for
        // closing between two reads.
        zipped.delete(other);
        const item = other.next();
        if (item.done) return true;
        zipped.add(other);
        return next([value, item.value]);
      };
    }
    case "scan": {
      const { f } = step;
      let acc = step.init;
      return (value) => next((acc = f(acc, value)));
    }
    case "distinct": {
      const { keyFn } = step;
      const seen = new Set<unknown>();
      return (value) => {
        const key = keyFn ? keyFn(value) : value;
        if (seen.has(key)) return false;
        seen.add(key);
        return next(value);
      };
    }
  }
}

/**
 * The items that come out of the steps, computed as they are asked for. Every
 * step but flatMap gives at most one item for one it receives, so a run of
 * those needs no more than one item held back; a flatMap gives the run after
 * it a source of its own.
 */
function* pull(source: Iterable<unknown>, steps: readonly PipelineStep[]): Generator<unknown> {
  const at = steps.map((step) => step.type).lastIndexOf("flatMap");
  const last = steps[at];
  const items =
    last?.type === "flatMap" ? flatten(pull(source, steps.slice(0, at)), last.f) : source;

  let item: unknown;
  let arrived = false;
  const zipped = new Set<Iterator<unknown>>();
  const first = stages(
    steps.slice(at + 1),
    (value) => {
      item = value;
      arrived = true;
      return false;
    },
    zipped
  );
  if (!first) return;
  let failed = false;
  try {
    for (const value of items) {
      arrived = false;
      const stop = first(value);
      if (arrived) yield item;
      if (stop) break;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    closeAll(zipped, failed);
  }
}

function* flatten(
  source: Iterable<unknown>,
  f: (value: any) => Iterable<unknown>
): Generator<unknown> {
  for (const value of source) {
    // Not `yield*`: when the consumer stops, that carries on unless the inner
    // iterator's `return()` says it is done.
    for (const item of f(value)) yield item;
  }
}

/**
 * Close iterators as `for...of` does: when the run has `failed`, its own error
 * stands; otherwise an error from `return()` is the run's.
 */
function closeAll(iterators: Iterable<Iterator<unknown>>, failed: boolean): void {
  const errors: unknown[] = [];
  for (const iterator of iterators) {
    try {
      iterator.return?.();
    } catch (error) {
      errors.push(error);
    }
  }
  if (!failed && errors.length > 0) throw errors[0];
}

/**
 * How many items `take(n)` / `drop(n)` count, as `Array.prototype.slice` reads
 * its bounds: truncated toward zero, `NaN` as 0. `fused()` emits the same
 * conversion, so a chain gives the same result compiled or not.
 */
export function itemCount(n: number): number {
  return Math.trunc(n) || 0;
}

function defaultCompare(a: unknown, b: unknown): number {
  return (a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0;
}
