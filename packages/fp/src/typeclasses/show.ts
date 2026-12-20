/**
 * Show Typeclass
 *
 * A type class for converting values to their string representation.
 * Unlike toString(), Show is intended to produce a "programmer-friendly"
 * representation, often valid code that could recreate the value.
 *
 * `Show` is `@typesugar/std`'s own typeclass, re-exported, as are its
 * primitive instances, `showArray` and `makeShow`: one declaration and one
 * instance per type, whichever package a file imports them from. `show(a)` is
 * a method. The combinators below are fp's.
 */

import type { Show } from "@typesugar/std/typeclasses";

export type { Show };

export {
  showString,
  showNumber,
  showBoolean,
  showBigInt,
  showUndefined,
  showNull,
  showDate,
  showSymbol,
  showArray,
  makeShow,
} from "@typesugar/std/typeclasses";

// ============================================================================
// Combinators
// ============================================================================

/**
 * Show for tuples (2 elements)
 */
export function showTuple<A, B>(SA: Show<A>, SB: Show<B>): Show<[A, B]> {
  return {
    show: ([a, b]) => `(${SA.show(a)}, ${SB.show(b)})`,
  };
}

/**
 * Show for tuples (3 elements)
 */
export function showTuple3<A, B, C>(SA: Show<A>, SB: Show<B>, SC: Show<C>): Show<[A, B, C]> {
  return {
    show: ([a, b, c]) => `(${SA.show(a)}, ${SB.show(b)}, ${SC.show(c)})`,
  };
}

/**
 * Show by mapping to a different type
 */
export function contramap<A, B>(S: Show<B>, f: (a: A) => B): Show<A> {
  return {
    show: (a) => S.show(f(a)),
  };
}

/**
 * Show that uses toString
 */
export function showViaToString<A extends { toString(): string }>(): Show<A> {
  return {
    show: (a) => a.toString(),
  };
}

/**
 * Show for records
 */
export function showRecord<K extends string, V>(S: Show<V>): Show<Record<K, V>> {
  return {
    show: (record) => {
      const entries = Object.entries(record)
        .map(([k, v]) => `${k}: ${S.show(v as V)}`)
        .join(", ");
      return `{ ${entries} }`;
    },
  };
}

/**
 * Show for readonly arrays
 */
export function showReadonlyArray<A>(S: Show<A>): Show<readonly A[]> {
  return {
    show: (arr) => `[${arr.map((a) => S.show(a)).join(", ")}]`,
  };
}

/**
 * Show for Set
 */
export function showSet<A>(S: Show<A>): Show<Set<A>> {
  return {
    show: (set) => `Set(${[...set].map((a) => S.show(a)).join(", ")})`,
  };
}

/**
 * Show for Map
 */
export function showMap<K, V>(SK: Show<K>, SV: Show<V>): Show<Map<K, V>> {
  return {
    show: (map) => {
      const entries = [...map.entries()]
        .map(([k, v]) => `${SK.show(k)} -> ${SV.show(v)}`)
        .join(", ");
      return `Map(${entries})`;
    },
  };
}

/**
 * Create a struct Show from Shows for each field
 */
export function showStruct<A extends Record<string, unknown>>(shows: {
  [K in keyof A]: Show<A[K]>;
}): Show<A> {
  return {
    show: (a) => {
      const entries = Object.entries(shows)
        .map(([key, show]) => `${key}: ${(show as Show<unknown>).show(a[key])}`)
        .join(", ");
      return `{ ${entries} }`;
    },
  };
}

// ============================================================================
// Interpolation Helper
// ============================================================================

/**
 * Interpolate values into a string template
 */
export function interpolate<A>(S: Show<A>, strings: TemplateStringsArray, ...values: A[]): string {
  return strings.reduce((acc, str, i) => {
    const value = values[i];
    return acc + str + (value !== undefined ? S.show(value) : "");
  }, "");
}

// ============================================================================
// Pretty Printing
// ============================================================================

/**
 * Options for pretty printing
 */
export interface PrettyOptions {
  readonly indent: number;
  readonly maxWidth: number;
}

/**
 * Default pretty printing options
 */
export const defaultPrettyOptions: PrettyOptions = {
  indent: 2,
  maxWidth: 80,
};

/**
 * Show with pretty printing for nested structures
 */
export function showPretty<A>(S: Show<A>, options: Partial<PrettyOptions> = {}): Show<A> {
  const opts = { ...defaultPrettyOptions, ...options };
  return {
    show: (a) => {
      const simple = S.show(a);
      if (simple.length <= opts.maxWidth) {
        return simple;
      }
      // Try to add newlines and indentation for readability
      return simple
        .replace(/\{/g, "{\n" + " ".repeat(opts.indent))
        .replace(/\}/g, "\n}")
        .replace(/\[/g, "[\n" + " ".repeat(opts.indent))
        .replace(/\]/g, "\n]")
        .replace(/, /g, ",\n" + " ".repeat(opts.indent));
    },
  };
}
