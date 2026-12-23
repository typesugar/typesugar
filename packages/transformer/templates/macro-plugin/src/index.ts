/**
 * The runtime entry: the placeholders users import. The transformer replaces each call
 * with the code its macro (src/macros/index.ts) builds.
 *
 * Don't import `typescript` or `@typesugar/*` here: they would end up in your users' apps.
 */

function notExpanded(name: string): never {
  throw new Error(`${name}() was not expanded. Is the typesugar transformer configured?`);
}

/**
 * Logs each call of `fn` with its arguments, then its result.
 *
 * @example
 * const add = logged((a: number, b: number) => a + b);
 * add(1, 2); // logs "Call: 1 2", then "Result: 3"
 */
export function logged<F extends (...args: any[]) => unknown>(_fn: F): F {
  return notExpanded("logged");
}

/**
 * Remembers the results of a pure function, by its arguments as JSON.
 *
 * @example
 * const fib = memo((n: number): number => (n <= 1 ? n : fib(n - 1) + fib(n - 2)));
 */
export function memo<F extends (...args: any[]) => unknown>(_fn: F): F {
  return notExpanded("memo");
}

/**
 * `@derive(Validation)` on `User` generates `validateUser(value)`, which returns what is
 * wrong with `value`: an empty array when nothing is.
 */
export const Validation = "Validation";
