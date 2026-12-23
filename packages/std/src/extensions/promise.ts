"use extension";
/**
 * Promise & Async Extension Methods
 *
 * The functions that take a `Promise` first can be called as methods:
 * `p.timeout(1000)`, `p.recover(f)`. The others (`retry`, `delay`,
 * `mapConcurrent`, ...) are plain functions.
 *
 * Inspired by:
 * - Bluebird (tap, timeout, delay, retry, map, filter, reduce, props, settle)
 * - p-* ecosystem (p-retry, p-timeout, p-map, p-limit, p-settle, p-queue)
 * - Scala Future (recover, recoverWith, fallbackTo, andThen, transform)
 * - Kotlin coroutines (withTimeout, withTimeoutOrNull, async, supervisorScope)
 * - Most-requested JS/TS: retry, timeout, delay, tap, allSettled helpers, debounce async
 */

import { setOwn } from "./own-property";

// ============================================================================
// Timing
// ============================================================================

/** The longest delay setTimeout takes. It runs a longer one at once. */
const MAX_TIMEOUT = 2 ** 31 - 1;

/** setTimeout for any delay. With Infinity it never fires, and doesn't keep the process alive. */
function startTimer(ms: number, fire: () => void): { cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (left: number): void => {
    timer = setTimeout(
      () => (left > MAX_TIMEOUT ? wait(left - MAX_TIMEOUT) : fire()),
      Math.min(left, MAX_TIMEOUT)
    );
  };
  if (ms !== Infinity) wait(ms);
  return { cancel: () => clearTimeout(timer) };
}

const toError = (e: unknown): Error =>
  e instanceof Error ? e : new Error(String(e), { cause: e });

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => void startTimer(ms, resolve));
}

/**
 * Reject with a timeout error if `promise` hasn't settled within `ms`. The
 * timer is cleared as soon as the race settles, so it never keeps the process
 * alive or fires late. `Infinity` means no limit.
 */
export function timeout<T>(promise: Promise<T>, ms: number, message?: string): Promise<T> {
  const expiry = createDeferred<never>();
  const timer = startTimer(ms, () =>
    expiry.reject(new Error(message ?? `Promise timed out after ${ms}ms`))
  );
  return Promise.race([promise, expiry.promise]).finally(timer.cancel);
}

/** Resolve with `fallback` if `promise` hasn't settled within `ms`; the timer is always cleared. */
export function timeoutOr<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  const expiry = createDeferred<T>();
  const timer = startTimer(ms, () => expiry.resolve(fallback));
  return Promise.race([promise, expiry.promise]).finally(timer.cancel);
}

// ============================================================================
// Retry (p-retry pattern)
// ============================================================================

export interface RetryOptions {
  retries: number;
  delay?: number;
  backoff?: "linear" | "exponential";
  maxDelay?: number;
  onRetry?: (error: Error, attempt: number) => void;
  shouldRetry?: (error: Error) => boolean;
}

/**
 * Call `fn` until it succeeds: once, then up to `retries` more times. Throws the
 * last error. A thrown value that isn't an Error becomes the `cause` of one.
 */
export async function retry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions
): Promise<T> {
  const {
    retries,
    delay: baseDelay = 0,
    backoff = "linear",
    maxDelay = 30_000,
    onRetry,
    shouldRetry,
  } = options;

  if (!(retries >= 0)) throw new RangeError("retry: retries must be 0 or more");

  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = toError(err);
      if (shouldRetry && !shouldRetry(lastError)) throw lastError;
      if (attempt < retries) {
        onRetry?.(lastError, attempt + 1);
        if (baseDelay > 0) {
          const d =
            backoff === "exponential"
              ? Math.min(baseDelay * 2 ** attempt, maxDelay)
              : Math.min(baseDelay * (attempt + 1), maxDelay);
          await delay(d);
        }
      }
    }
  }
  throw lastError;
}

// ============================================================================
// Tap & Transform (Bluebird tap, Scala Future andThen/transform)
// ============================================================================

export async function tap<T>(
  promise: Promise<T>,
  fn: (value: T) => void | Promise<void>
): Promise<T> {
  const value = await promise;
  await fn(value);
  return value;
}

export async function tapError<T>(
  promise: Promise<T>,
  fn: (error: Error) => void | Promise<void>
): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    await fn(toError(err));
    throw err;
  }
}

export async function recover<T>(
  promise: Promise<T>,
  fn: (error: Error) => T | Promise<T>
): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    return fn(toError(err));
  }
}

export async function fallbackTo<T>(promise: Promise<T>, fallback: Promise<T>): Promise<T> {
  // Mark the fallback as handled up front: if `promise` succeeds, nobody awaits
  // `fallback`, and its rejection would otherwise be reported as unhandled.
  // (When `promise` fails, the returned `fallback` still rejects normally.)
  fallback.catch(() => {});
  try {
    return await promise;
  } catch {
    return fallback;
  }
}

// ============================================================================
// Concurrency Control (p-map, p-limit patterns)
// ============================================================================

/**
 * Map with at most `concurrency` calls in flight, keeping the order. Rejects with
 * the first error, and starts no more calls after it.
 */
export async function mapConcurrent<A, B>(
  items: readonly A[],
  fn: (item: A, index: number) => Promise<B>,
  concurrency: number = Infinity
): Promise<B[]> {
  if (!(concurrency >= 1)) throw new RangeError("mapConcurrent: concurrency must be 1 or more");
  if (concurrency === Infinity) {
    return Promise.all(items.map(fn));
  }

  const results: B[] = new Array(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const i = nextIndex++;
      try {
        results[i] = await fn(items[i], i);
      } catch (e) {
        nextIndex = items.length;
        throw e;
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function filterConcurrent<A>(
  items: readonly A[],
  pred: (item: A, index: number) => Promise<boolean>,
  concurrency: number = Infinity
): Promise<A[]> {
  const results = await mapConcurrent(items, pred, concurrency);
  return items.filter((_, i) => results[i]);
}

// ============================================================================
// Settlement (allSettled helpers)
// ============================================================================

export interface SettledResult<T> {
  status: "fulfilled" | "rejected";
  value?: T;
  reason?: Error;
}

export async function settle<T>(promises: readonly Promise<T>[]): Promise<SettledResult<T>[]> {
  return Promise.all(
    promises.map((p) =>
      p
        .then((value): SettledResult<T> => ({ status: "fulfilled", value }))
        .catch(
          (reason): SettledResult<T> => ({
            status: "rejected",
            reason: toError(reason),
          })
        )
    )
  );
}

export async function allFulfilled<T>(promises: readonly Promise<T>[]): Promise<T[]> {
  const results = await settle(promises);
  return results
    .filter(
      (r): r is SettledResult<T> & { status: "fulfilled"; value: T } => r.status === "fulfilled"
    )
    .map((r) => r.value);
}

export async function props<T extends Record<string, Promise<unknown>>>(
  obj: T
): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  const keys = Object.keys(obj) as (keyof T)[];
  const values = await Promise.all(keys.map((k) => obj[k]));
  const result = {} as { [K in keyof T]: Awaited<T[K]> };
  keys.forEach((k, i) => {
    setOwn(result, k, values[i] as Awaited<T[typeof k]>);
  });
  return result;
}

// ============================================================================
// Utilities
// ============================================================================

export function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function sleep(ms: number): Promise<void> {
  return delay(ms);
}

/** Call `fn` on first use and share its result. After a rejection the next call tries again. */
export function lazy<T>(fn: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | undefined;
  return () =>
    (cached ??= fn().catch((e) => {
      cached = undefined;
      throw e;
    }));
}

/** `lazy` for each argument. */
export function memo<A extends string | number, T>(
  fn: (arg: A) => Promise<T>
): (arg: A) => Promise<T> {
  const cache = new Map<A, () => Promise<T>>();
  return (arg: A) => {
    if (!cache.has(arg))
      cache.set(
        arg,
        lazy(() => fn(arg))
      );
    return cache.get(arg)!();
  };
}

// ============================================================================
// Aggregate
// ============================================================================

export const PromiseExt = {
  delay,
  timeout,
  timeoutOr,
  retry,
  tap,
  tapError,
  recover,
  fallbackTo,
  mapConcurrent,
  filterConcurrent,
  settle,
  allFulfilled,
  props,
  createDeferred,
  sleep,
  lazy,
  memo,
} as const;
