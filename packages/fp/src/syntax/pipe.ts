/**
 * Pipe and Flow Utilities
 *
 * Provides functional composition utilities similar to fp-ts pipe/flow.
 * These enable point-free style programming and readable left-to-right composition.
 */

// ============================================================================
// Pipe - Value-first composition
// ============================================================================

/**
 * Pipe a value through a series of functions
 *
 * @example
 * ```typescript
 * const result = pipe(
 *   5,
 *   x => x * 2,
 *   x => x + 1,
 *   x => x.toString()
 * );
 * // result: "11"
 * ```
 */
export function pipe<A>(a: A): A;
export function pipe<A, B>(a: A, ab: (a: A) => B): B;
export function pipe<A, B, C>(a: A, ab: (a: A) => B, bc: (b: B) => C): C;
export function pipe<A, B, C, D>(a: A, ab: (a: A) => B, bc: (b: B) => C, cd: (c: C) => D): D;
export function pipe<A, B, C, D, E>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E
): E;
export function pipe<A, B, C, D, E, F>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F
): F;
export function pipe<A, B, C, D, E, F, G>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G
): G;
export function pipe<A, B, C, D, E, F, G, H>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H
): H;
export function pipe<A, B, C, D, E, F, G, H, I>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I
): I;
export function pipe<A, B, C, D, E, F, G, H, I, J>(
  a: A,
  ab: (a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J
): J;
export function pipe(a: unknown, ...fns: Array<(a: unknown) => unknown>): unknown {
  return fns.reduce((acc, fn) => fn(acc), a);
}

// ============================================================================
// Flow - Function composition
// ============================================================================

/**
 * Compose functions left-to-right
 *
 * @example
 * ```typescript
 * const transform = flow(
 *   (x: number) => x * 2,
 *   x => x + 1,
 *   x => x.toString()
 * );
 * transform(5); // "11"
 * ```
 */
export function flow<A extends readonly unknown[], B>(ab: (...a: A) => B): (...a: A) => B;
export function flow<A extends readonly unknown[], B, C>(
  ab: (...a: A) => B,
  bc: (b: B) => C
): (...a: A) => C;
export function flow<A extends readonly unknown[], B, C, D>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D
): (...a: A) => D;
export function flow<A extends readonly unknown[], B, C, D, E>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E
): (...a: A) => E;
export function flow<A extends readonly unknown[], B, C, D, E, F>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F
): (...a: A) => F;
export function flow<A extends readonly unknown[], B, C, D, E, F, G>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G
): (...a: A) => G;
export function flow<A extends readonly unknown[], B, C, D, E, F, G, H>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H
): (...a: A) => H;
export function flow<A extends readonly unknown[], B, C, D, E, F, G, H, I>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I
): (...a: A) => I;
export function flow<A extends readonly unknown[], B, C, D, E, F, G, H, I, J>(
  ab: (...a: A) => B,
  bc: (b: B) => C,
  cd: (c: C) => D,
  de: (d: D) => E,
  ef: (e: E) => F,
  fg: (f: F) => G,
  gh: (g: G) => H,
  hi: (h: H) => I,
  ij: (i: I) => J
): (...a: A) => J;
export function flow(
  ...fns: Array<(...args: unknown[]) => unknown>
): (...args: unknown[]) => unknown {
  return (...args: unknown[]) => {
    let result: unknown = fns[0](...args);
    for (let i = 1; i < fns.length; i++) {
      result = fns[i](result);
    }
    return result;
  };
}

// ============================================================================
// Compose - Right-to-left function composition
// ============================================================================

/**
 * Compose functions right-to-left (traditional mathematical composition)
 *
 * @example
 * ```typescript
 * const transform = compose(
 *   (x: number) => x.toString(),
 *   (x: number) => x + 1,
 *   (x: number) => x * 2
 * );
 * transform(5); // "11"
 * ```
 */
export function compose<A, B>(ab: (a: A) => B): (a: A) => B;
export function compose<A, B, C>(bc: (b: B) => C, ab: (a: A) => B): (a: A) => C;
export function compose<A, B, C, D>(cd: (c: C) => D, bc: (b: B) => C, ab: (a: A) => B): (a: A) => D;
export function compose<A, B, C, D, E>(
  de: (d: D) => E,
  cd: (c: C) => D,
  bc: (b: B) => C,
  ab: (a: A) => B
): (a: A) => E;
export function compose<A, B, C, D, E, F>(
  ef: (e: E) => F,
  de: (d: D) => E,
  cd: (c: C) => D,
  bc: (b: B) => C,
  ab: (a: A) => B
): (a: A) => F;
export function compose(...fns: Array<(a: unknown) => unknown>): (a: unknown) => unknown {
  return (a: unknown) => fns.reduceRight((acc, fn) => fn(acc), a);
}

// ============================================================================
// Identity and Constant
// ============================================================================

/**
 * Identity function - returns its argument unchanged
 */
export const identity = <A>(a: A): A => a;

/**
 * Constant function - a thunk that always returns the same value. Same
 * semantics as `@typesugar/std`'s `constant`. Where a unary callback is
 * expected (`map(fa, constant(x))`), a thunk works as is.
 */
export const constant =
  <A>(a: A) =>
  (): A =>
    a;

/**
 * Alias for constant
 */
export const always = constant;

/**
 * Thunk - a function that takes no arguments
 */
export type Thunk<A> = () => A;

/**
 * Create a thunk from a value
 */
export const thunk =
  <A>(a: A): Thunk<A> =>
  () =>
    a;

// ============================================================================
// Function Utilities
// ============================================================================

/**
 * Flip the arguments of a binary function
 */
export const flip =
  <A, B, C>(f: (a: A, b: B) => C) =>
  (b: B, a: A): C =>
    f(a, b);

/**
 * Curry a binary function
 */
export const curry =
  <A, B, C>(f: (a: A, b: B) => C) =>
  (a: A) =>
  (b: B): C =>
    f(a, b);

/**
 * Uncurry a curried binary function
 */
export const uncurry =
  <A, B, C>(f: (a: A) => (b: B) => C) =>
  (a: A, b: B): C =>
    f(a)(b);

/**
 * Curry a ternary function
 */
export const curry3 =
  <A, B, C, D>(f: (a: A, b: B, c: C) => D) =>
  (a: A) =>
  (b: B) =>
  (c: C): D =>
    f(a, b, c);

/**
 * Uncurry a curried ternary function
 */
export const uncurry3 =
  <A, B, C, D>(f: (a: A) => (b: B) => (c: C) => D) =>
  (a: A, b: B, c: C): D =>
    f(a)(b)(c);

/**
 * Apply a function to a value (reverse of function application)
 */
export const apply =
  <A>(a: A) =>
  <B>(f: (a: A) => B): B =>
    f(a);

/**
 * Alias for apply
 */
export const applyTo = apply;

/**
 * Tap - apply a function for its side effect, return the original value
 */
export const tap =
  <A>(f: (a: A) => void) =>
  (a: A): A => {
    f(a);
    return a;
  };

/**
 * TapIf - conditionally apply a function for its side effect
 */
export const tapIf =
  <A>(predicate: (a: A) => boolean, f: (a: A) => void) =>
  (a: A): A => {
    if (predicate(a)) {
      f(a);
    }
    return a;
  };

// ============================================================================
// Boolean Combinators
// ============================================================================

/**
 * Negate a predicate
 */
export const not =
  <A>(predicate: (a: A) => boolean) =>
  (a: A): boolean =>
    !predicate(a);

/**
 * Combine predicates with AND
 */
export const and =
  <A>(...predicates: Array<(a: A) => boolean>) =>
  (a: A): boolean =>
    predicates.every((p) => p(a));

/**
 * Combine predicates with OR
 */
export const or =
  <A>(...predicates: Array<(a: A) => boolean>) =>
  (a: A): boolean =>
    predicates.some((p) => p(a));

// ============================================================================
// Tuple Utilities
// ============================================================================

/**
 * Create a tuple
 */
export const tuple = <T extends unknown[]>(...args: T): T => args;

/**
 * Get the first element of a tuple
 */
export const fst = <A, B>([a, _]: [A, B]): A => a;

/**
 * Get the second element of a tuple
 */
export const snd = <A, B>([_, b]: [A, B]): B => b;

/**
 * Swap tuple elements
 */
export const swap = <A, B>([a, b]: [A, B]): [B, A] => [b, a];

/**
 * Map over the first element. Pair first, as in `@typesugar/std`'s `mapFst`.
 */
export const mapFst = <A, B, C>([a, b]: [A, B], f: (a: A) => C): [C, B] => [f(a), b];

/**
 * Map over the second element. Pair first, as in `@typesugar/std`'s `mapSnd`.
 */
export const mapSnd = <A, B, C>([a, b]: [A, B], f: (b: B) => C): [A, C] => [a, f(b)];

/**
 * Map over both elements. Pair first, as in `@typesugar/std`'s `bimap`.
 */
export const bimap = <A, B, C, D>([a, b]: [A, B], f: (a: A) => C, g: (b: B) => D): [C, D] => [
  f(a),
  g(b),
];

// ============================================================================
// Lazy Evaluation
// ============================================================================

/**
 * Lazy - a value that is computed only when needed. Not stack-safe: forcing a
 * chain of a few thousand unforced `map`s or `flatMap`s can overflow.
 */
export class Lazy<A> {
  private _value: A | undefined;
  private _computed = false;

  constructor(private readonly thunk: () => A) {}

  /**
   * Get the value, computing it if necessary
   */
  get value(): A {
    if (!this._computed) {
      this._value = this.thunk();
      this._computed = true;
    }
    return this._value as A;
  }

  /**
   * Force evaluation
   */
  force(): A {
    return this.value;
  }

  /**
   * Map over the lazy value
   */
  map<B>(f: (a: A) => B): Lazy<B> {
    return new Lazy(() => f(this.value));
  }

  /**
   * FlatMap over the lazy value
   */
  flatMap<B>(f: (a: A) => Lazy<B>): Lazy<B> {
    return new Lazy(() => f(this.value).value);
  }

  /**
   * Create a lazy value
   */
  static of<A>(thunk: () => A): Lazy<A> {
    return new Lazy(thunk);
  }

  /**
   * Create a lazy value from an already-computed value
   */
  static pure<A>(a: A): Lazy<A> {
    return new Lazy(() => a);
  }
}

/**
 * Create a lazy value
 */
export const lazy = <A>(thunk: () => A): Lazy<A> => Lazy.of(thunk);

// ============================================================================
// Memoization
// ============================================================================

const objectIds = new WeakMap<object, number>();
const symbolIds = new Map<symbol, number>();
let nextId = 0;

function idIn<K>(
  ids: { get(k: K): number | undefined; set(k: K, id: number): unknown },
  key: K
): number {
  let id = ids.get(key);
  if (id === undefined) ids.set(key, (id = nextId++));
  return id;
}

function leafKey(value: unknown): string {
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      return Object.is(value, -0) ? "-0" : String(value);
    case "bigint":
      return `${value}n`;
    case "symbol":
      return `symbol#${idIn(symbolIds, value)}`;
    case "function":
      return `function#${idIn(objectIds, value)}`;
    default:
      return String(value); // null, undefined and booleans
  }
}

const typedArray: unknown = Object.getPrototypeOf(Uint8Array.prototype);

/** `Object.prototype`, of this realm or another (an iframe, `node:vm`). */
const isObjectPrototype = (proto: object | null): boolean =>
  proto !== null &&
  Object.getPrototypeOf(proto) === null &&
  Object.prototype.hasOwnProperty.call(proto, "hasOwnProperty");

/** What, besides its enumerable fields, tells an object from others. */
function objectTag(value: object): string {
  const proto = Object.getPrototypeOf(value) as object | null;
  if (proto === null) return "null-prototype";
  if (isObjectPrototype(proto)) return "";
  const parent = Object.getPrototypeOf(proto) as object | null;
  // `Array.prototype` is itself an array.
  if (Array.isArray(value) && Array.isArray(proto) && isObjectPrototype(parent))
    return `array(${value.length})`;
  if (proto === Date.prototype) return `date(${(value as Date).getTime()})`;
  // Not every engine has URL and Buffer.
  if (proto === globalThis.URL?.prototype) return `url(${leafKey((value as URL).href)})`;
  if (parent === typedArray || proto === globalThis.Buffer?.prototype) {
    return `typed#${idIn(objectIds, proto)}`;
  }
  return `object#${idIn(objectIds, value)}`;
}

/**
 * Cache key for `memoize`: the same for equal plain objects, arrays, typed
 * arrays, Dates, URLs and primitives. Any other object is keyed by identity,
 * because its private state can't be read, and by content too, so that a
 * change in place gives a new key. A change to private or non-enumerable
 * state doesn't.
 *
 * A loop, not recursion: a `List` nests as deep as it is long.
 */
function memoKey(args: unknown[]): string {
  type Step = { text: string } | { nested: object } | { leave: object };
  let key = "";
  const depths = new Map<object, number>(); // the objects around the current one
  const steps: Step[] = [{ nested: args }];
  for (let step = steps.pop(); step !== undefined; step = steps.pop()) {
    if ("text" in step) {
      key += step.text;
      continue;
    }
    if ("leave" in step) {
      depths.delete(step.leave);
      continue;
    }
    const object = step.nested as Record<PropertyKey, unknown>;
    const cycle = depths.get(object);
    if (cycle !== undefined) {
      key += `^${cycle}`;
      continue;
    }
    depths.set(object, depths.size);

    const inside: Step[] = [];
    let text = objectTag(object) + "{";
    const append = (value: unknown): void => {
      if (typeof value !== "object" || value === null) {
        text += leafKey(value);
      } else {
        inside.push({ text }, { nested: value });
        text = "";
      }
    };
    if (object instanceof Map || object instanceof Set) append([...object]);
    for (const name of Object.keys(object)) {
      text += `,${JSON.stringify(name)}:`;
      append(object[name]);
    }
    for (const symbol of Object.getOwnPropertySymbols(object)) {
      if (!Object.prototype.propertyIsEnumerable.call(object, symbol)) continue;
      text += `,${leafKey(symbol)}:`;
      append(object[symbol]);
    }
    steps.push({ leave: object }, { text: text + "}" });
    for (let i = inside.length - 1; i >= 0; i--) steps.push(inside[i]);
  }
  return key;
}

/**
 * Memoize a function (cache results).
 *
 * Equal plain objects, arrays, typed arrays, Dates, URLs and primitives share a
 * result. Functions, Maps, class instances and other objects share one only
 * with themselves, so a new instance for each call is a new cache entry each
 * time: use `memoizeWith` to choose the key. The cache is unbounded unless
 * `options.maxSize` is given, in which case the oldest entry is evicted first.
 */
export function memoize<A extends unknown[], B>(
  f: (...args: A) => B,
  options: { readonly maxSize?: number } = {}
): (...args: A) => B {
  const cache = new Map<string, B>();
  const maxSize = options.maxSize ?? Infinity;
  return (...args: A): B => {
    const key = memoKey(args);
    if (cache.has(key)) {
      return cache.get(key)!;
    }
    const result = f(...args);
    if (cache.size >= maxSize) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    if (maxSize > 0) cache.set(key, result);
    return result;
  };
}

/**
 * Memoize a function with a custom key function
 */
export function memoizeWith<A extends unknown[], B, K>(
  keyFn: (...args: A) => K,
  f: (...args: A) => B
): (...args: A) => B {
  const cache = new Map<K, B>();
  return (...args: A): B => {
    const key = keyFn(...args);
    if (cache.has(key)) {
      return cache.get(key)!;
    }
    const result = f(...args);
    cache.set(key, result);
    return result;
  };
}

/**
 * Memoize a single-argument function
 */
export function memoize1<A, B>(f: (a: A) => B): (a: A) => B {
  const cache = new Map<A, B>();
  return (a: A): B => {
    if (cache.has(a)) {
      return cache.get(a)!;
    }
    const result = f(a);
    cache.set(a, result);
    return result;
  };
}

// ============================================================================
// Debugging Utilities
// ============================================================================

/**
 * Log and return a value (useful for debugging in pipes)
 */
export const trace =
  (label: string) =>
  <A>(a: A): A => {
    console.log(label, a);
    return a;
  };

/**
 * Time a function execution
 */
export const timed =
  (label: string) =>
  <A extends unknown[], B>(f: (...args: A) => B) =>
  (...args: A): B => {
    console.time(label);
    const result = f(...args);
    console.timeEnd(label);
    return result;
  };

/**
 * Assert a condition, throwing if false
 */
export const assert =
  (message: string) =>
  <A>(predicate: (a: A) => boolean) =>
  (a: A): A => {
    if (!predicate(a)) {
      throw new Error(message);
    }
    return a;
  };
