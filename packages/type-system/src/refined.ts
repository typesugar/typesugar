/**
 * Refinement Types Macro
 *
 * TypeScript cannot express "a number between 0 and 255" or "a non-empty string"
 * at the type level. Refinement types attach predicates to types, enforced at
 * compile time for known values and at runtime for dynamic values.
 *
 * Inspired by:
 * - Liquid Haskell's refinement types
 * - Scala 3's opaque types with smart constructors
 * - Rust's newtype + validation pattern
 * - io-ts / zod refinements
 *
 * ## How it works
 *
 * 1. Define a refinement with a predicate:
 *    `type Port = Refined<number, "Port", (n: number) => n >= 1 && n <= 65535>`
 *
 * 2. Create refined values:
 *    - `Port.refine(8080)`: checked at run time; throws if it is not a Port
 *    - `unsafeRefine<Port>(n)`: not checked (the explicit escape hatch)
 *
 *    A refinement of an object or array that must stay true is
 *    `frozen(refinement(...))`, which freezes the value.
 *
 * 3. Use refined values:
 *    - Refined<number, "Port"> is assignable to number (widening)
 *    - number is NOT assignable to Refined<number, "Port"> (narrowing requires validation)
 *
 * @example
 * ```typescript
 * // Define refined types:
 * type Byte = Refined<number, "Byte">;
 * const isByte = refinement<Byte>((n) => n >= 0 && n <= 255);
 *
 * type NonEmpty = Refined<string, "NonEmpty">;
 * const isNonEmpty = refinement<NonEmpty>((s) => s.length > 0);
 *
 * type Port = Refined<number, "Port">;
 * const isPort = refinement<Port>((n) => Number.isInteger(n) && n >= 1 && n <= 65535);
 *
 * // Create refined values:
 * const port = isPort.refine(8080);     // Port (validated)
 * const byte = isByte.refine(42);       // Byte (validated)
 * const name = isNonEmpty.refine("hi"); // NonEmpty (validated)
 *
 * // Compile-time errors:
 * const bad = isByte.refine(256);       // throws: 256 is not a valid Byte
 * const empty = isNonEmpty.refine("");  // throws: "" is not a valid NonEmpty
 *
 * // Use as the base type:
 * function listen(port: Port): void { ... }
 * listen(port);    // OK
 * listen(8080);    // Error: number is not Port
 * listen(isPort.refine(8080)); // OK
 * ```
 *
 * The `unsafeRefine` macro and the check on casts to refined types live in the
 * package's `./macros` entry (loaded by the transformer at build time). This
 * module is runtime-only and does NOT import `typescript`.
 */

// ============================================================================
// Type-Level API
// ============================================================================

/** Brand symbol for refinement types */
declare const __refined__: unique symbol;

/** Key of the marker that {@link Frozen} adds */
declare const __frozen__: unique symbol;

/**
 * A refined type — Base type with a brand that encodes the refinement.
 * At runtime, this is just the Base type. The brand exists only in the
 * type system to prevent unvalidated values from being used.
 */
export type Refined<Base, Brand extends string> = Base & {
  readonly [__refined__]: Brand;
};

/**
 * Says that a value was frozen when it was made. A class with a private member,
 * because TypeScript drops those from `{ ...value }` and from mapped types
 * (`Required<T>`, `Omit<T, K>`), whose values are not frozen, and because
 * another declaration of the same members is not assignable to it.
 */
declare class FrozenMark {
  private readonly [__frozen__]: true;
}

/**
 * An object or array that freezing fixes: not one that keeps its contents where
 * freezing doesn't reach (`Map`, `Set`, `Date`, a typed array). The bound of a
 * `Base` that gets a brand: with {@link Freezable}, which excludes brands, the
 * refined type would be `never`.
 */
type FixedByFreezing = object & {
  /** `Map`, `Set`, `Promise`, `ArrayBuffer`, `Uint8Array`, ... have one. */
  readonly [Symbol.toStringTag]?: never;
  /** `Date` has one. */
  readonly [Symbol.toPrimitive]?: never;
  /** A function has one. `Readonly` of it couldn't be called. */
  readonly [Symbol.hasInstance]?: never;
};

/**
 * What {@link freeze} and {@link frozen} take: an object or array, but not one
 * that keeps its contents where freezing doesn't reach (`Map`, `Set`, `Date`, a
 * typed array), and not a {@link Refined} one, which may have changed since it
 * was tested. The bound for a type parameter that is frozen:
 * `<T extends Freezable>(x: T): Frozen<T>`.
 */
export type Freezable = FixedByFreezing & {
  readonly [__refined__]?: never;
};

/**
 * An object or array that was frozen when it was made: `Readonly<T>`, and
 * nothing that is not frozen can be passed for it. Made by {@link freeze}, or
 * from a refinement by {@link frozen}.
 *
 * Only such a type lets the contracts prover rely on what an object or array
 * says of itself, or an array's type of its elements.
 *
 * Freezing fixes the value's own properties, not what they refer to.
 *
 * @example
 * ```typescript
 * type Interval = Frozen<Refined<{ lo: number; hi: number }, "Interval">>;
 * type Levels = Frozen<Positive[]>;
 * ```
 */
export type Frozen<T extends FixedByFreezing> = (T extends FrozenMark
  ? T
  : T extends { readonly [__refined__]: infer Brand extends string }
    ? // The base alone: `Readonly` of an array with a brand is not an array.
      T extends Refined<infer Base, Brand>
      ? Refined<Readonly<Base>, Brand>
      : never
    : Readonly<T>) &
  FrozenMark;

/**
 * Extract the base type from a Refined type.
 */
export type BaseOf<T> = T extends { readonly [__refined__]: infer Brand extends string }
  ? // Matched against the exact brand, so the brand member is removed from
    // the intersection and Base is what is left. Against `string`, the
    // literal brand did not match and Base was the whole refined type.
    T extends Refined<infer Base, Brand> & FrozenMark
    ? Base
    : T extends Refined<infer Base, Brand>
      ? Base
      : never
  : T;

/**
 * A refinement — a predicate paired with a brand.
 * Provides type-safe constructors for refined values.
 */
export interface Refinement<Base, Brand extends string> {
  /** Validate and refine a value. Throws if the predicate fails. */
  readonly refine: (value: Base) => Refined<Base, Brand>;

  /**
   * Check if a value satisfies the refinement without throwing.
   * @pure
   */
  readonly is: (value: Base) => value is Refined<Base, Brand>;

  /**
   * Refine a value, returning undefined if validation fails.
   * @pure
   */
  readonly from: (value: Base) => Refined<Base, Brand> | undefined;

  /** Refine a value, returning a Result-like object. */
  readonly safe: (
    value: Base
  ) => { ok: true; value: Refined<Base, Brand> } | { ok: false; error: string };

  /** The brand name for error messages. */
  readonly brand: Brand;

  /** Not a {@link FrozenRefinement}, whose `is` asks for more than its predicate. */
  readonly freezes?: never;
}

/** A refinement whose values are frozen. Made by {@link frozen}. */
export interface FrozenRefinement<Base extends FixedByFreezing, Brand extends string> {
  /** Test `value` and freeze it. Throws, and freezes nothing, if the predicate fails. */
  readonly refine: (value: Readonly<Base>) => Frozen<Refined<Base, Brand>>;

  /**
   * Is `value` frozen already, and does it satisfy the predicate? Freezes nothing.
   * @pure
   */
  readonly is: (
    value: Readonly<Base> | Frozen<Refined<Base, Brand>>
  ) => value is Frozen<Refined<Base, Brand>>;

  /** Test `value` and freeze it, or return undefined, and freeze nothing, if it fails. */
  readonly from: (value: Readonly<Base>) => Frozen<Refined<Base, Brand>> | undefined;

  /** Like `from`, returning a Result-like object. */
  readonly safe: (
    value: Readonly<Base>
  ) => { ok: true; value: Frozen<Refined<Base, Brand>> } | { ok: false; error: string };

  /** The brand name for error messages. */
  readonly brand: Brand;

  readonly freezes: true;
}

/**
 * Create a refinement from a predicate.
 *
 * @param predicate - The validation function
 * @param brand - The brand name (for error messages)
 * @returns A Refinement object with refine/is/from/safe methods
 *
 * @example
 * ```typescript
 * type Positive = Refined<number, "Positive">;
 * const Positive = refinement<number, "Positive">(
 *   (n) => n > 0,
 *   "Positive",
 * );
 *
 * const x = Positive.refine(42);  // Positive
 * const y = Positive.refine(-1);  // throws!
 * ```
 */
export function refinement<Base, Brand extends string>(
  predicate: (value: Base) => boolean,
  brand: Brand
): Refinement<Base, Brand> {
  return {
    brand,

    refine(value: Base): Refined<Base, Brand> {
      if (!predicate(value)) {
        throw new Error(`Refinement failed: ${JSON.stringify(value)} is not a valid ${brand}`);
      }
      return value as Refined<Base, Brand>;
    },

    is(value: Base): value is Refined<Base, Brand> {
      return predicate(value);
    },

    from(value: Base): Refined<Base, Brand> | undefined {
      return predicate(value) ? (value as Refined<Base, Brand>) : undefined;
    },

    safe(value: Base): { ok: true; value: Refined<Base, Brand> } | { ok: false; error: string } {
      if (predicate(value)) {
        return { ok: true, value: value as Refined<Base, Brand> };
      }
      return {
        ok: false,
        error: `${JSON.stringify(value)} is not a valid ${brand}`,
      };
    },
  };
}

/**
 * Make a refinement of an object or array freeze its values.
 *
 * `refine`, `from` and `safe` freeze the value they are given, and return it.
 * Give them a copy (`Interval.refine({ ...raw })`) to go on changing the original.
 *
 * @example
 * ```typescript
 * /** @refinement $.lo <= $.hi *\/
 * type Interval = Frozen<Refined<{ lo: number; hi: number }, "Interval">>;
 * const Interval = frozen(
 *   refinement<{ lo: number; hi: number }, "Interval">((i) => i.lo <= i.hi, "Interval")
 * );
 *
 * const i = Interval.refine({ lo: 0, hi: 10 });
 * i.hi = -5; // error: hi is read-only
 * ```
 */
export function frozen<Base extends Freezable, Brand extends string>(
  refinement: Refinement<Base, Brand>
): FrozenRefinement<Base, Brand> {
  const { brand, refine, is, from, safe } = refinement as unknown as Refinement<
    Readonly<Base>,
    Brand
  >;
  const freezeRefined = (value: object) => Object.freeze(value) as Frozen<Refined<Base, Brand>>;
  return {
    brand,
    freezes: true,
    refine: (value) => freezeRefined(refine(value)),
    is: (value): value is Frozen<Refined<Base, Brand>> =>
      Object.isFrozen(value) && is(value as Readonly<Base>),
    from(value) {
      const passed = from(value);
      return passed && freezeRefined(passed);
    },
    safe(value) {
      const result = safe(value);
      return result.ok ? { ok: true, value: freezeRefined(result.value) } : result;
    },
  };
}

/**
 * Freeze an object or array, which gives it the type {@link Frozen}. It freezes
 * `value` itself, as `Object.freeze` does: give it a copy (`freeze([...xs])`)
 * to go on changing the original.
 *
 * Not for a value that a refinement made, which may have changed since it was
 * tested: make the refinement {@link frozen} instead.
 *
 * @example
 * ```typescript
 * const levels = freeze([3, 5].map((n) => Positive.refine(n))); // Frozen<Positive[]>
 * levels.push(-1); // error: levels is read-only
 * ```
 */
export function freeze<T extends Freezable>(value: T): Frozen<T> {
  return Object.freeze(value) as Frozen<T>;
}

/** What {@link unsafeRefine} takes for a {@link Frozen} type: nothing. */
export interface UseUnsafeFrozenRefine {
  readonly [__frozen__]: never;
}

/**
 * Give `value` the refined type `T` without checking it.
 *
 * This is the one unchecked way to make a refined value; a cast (`x as
 * Positive`) is an error. The contracts prover removes checks that the type
 * implies, so use it only where you know that the value satisfies the type,
 * and `typesugar check --contracts-report` lists every use. For a
 * {@link Frozen} type, use {@link unsafeFrozenRefine}.
 *
 * Under the transformer it compiles to `value`.
 * @pure
 *
 * @example
 * ```typescript
 * const port = unsafeRefine<Port>(server.address().port); // the OS chose it
 * ```
 */
export function unsafeRefine<T extends Refined<unknown, string>>(
  value: T extends FrozenMark ? UseUnsafeFrozenRefine : BaseOf<T>
): T {
  return value as unknown as T;
}

/**
 * Freeze `value` and give it the {@link Frozen} refined type `T`, without
 * testing it. {@link unsafeRefine} for types that are frozen; the same report
 * lists it.
 *
 * @example
 * ```typescript
 * const week = unsafeFrozenRefine<Interval>({ lo: 0, hi: 6 }); // written here, so it holds
 * ```
 */
export function unsafeFrozenRefine<T extends Refined<object, string> & FrozenMark>(
  value: BaseOf<T>
): T {
  return Object.freeze(value) as unknown as T;
}

/**
 * Compose two refinements — the value must satisfy both predicates.
 *
 * Compose first, then freeze: `frozen(composeRefinements(A, B, "Both"))`.
 *
 * @example
 * ```typescript
 * type PositiveInt = Refined<number, "PositiveInt">;
 * const PositiveInt = composeRefinements(
 *   isPositive,
 *   isInteger,
 *   "PositiveInt",
 * );
 * ```
 */
export function composeRefinements<Base, B1 extends string, B2 extends string, B extends string>(
  r1: Refinement<Base, B1>,
  r2: Refinement<Base, B2>,
  brand: B
): Refinement<Base, B> {
  // TSP-15: the result is branded with the given `brand` literal. (It used to
  // be typed `B1 & B2 extends string ? ...`, which is `never` for two distinct
  // literal brands, so the composed type accepted anything.)
  return refinement<Base, B>((value: Base) => r1.is(value) && r2.is(value), brand);
}

// ============================================================================
// Subtyping Coercions (Coq-inspired)
// ============================================================================

/**
 * Widen a refined value to a supertype without runtime validation.
 * This is safe when the source type's declaration says it widens to the
 * target (`@widens`, see "Refinement facts" below).
 *
 * This is an identity function: it does not check the relationship. The
 * prover in `@typesugar/contracts` reads the same `@widens` facts.
 *
 * @example
 * ```typescript
 * const pos: Positive = Positive.refine(5);
 * const nonNeg: NonNegative = widen<NonNegative>(pos); // Safe, no runtime check
 * ```
 */
export function widen<Target extends Refined<any, string>>(
  value: Target extends FrozenMark
    ? Refined<BaseOf<Target>, string> & FrozenMark
    : Refined<BaseOf<Target>, string>
): Target {
  return value as unknown as Target;
}

/**
 * Type-safe widen that checks at the type level.
 * Use this when you want TypeScript to enforce the subtyping relationship.
 *
 * @example
 * ```typescript
 * // Works: Positive is a subtype of NonNegative
 * const nonNeg = widenTo(Positive.refine(5), NonNegative);
 *
 * // Error: Negative is not a subtype of Positive
 * const pos = widenTo(Negative.refine(-1), Positive);
 * ```
 */
export function widenTo<
  Base extends FixedByFreezing,
  FromBrand extends string,
  ToBrand extends string,
>(
  value: Refined<Readonly<Base>, FromBrand> & FrozenMark,
  target: FrozenRefinement<Base, ToBrand>
): Frozen<Refined<Base, ToBrand>>;
export function widenTo<FromBase, FromBrand extends string, ToBrand extends string>(
  value: Refined<FromBase, FromBrand>,
  target: Refinement<FromBase, ToBrand>
): Refined<FromBase, ToBrand>;
export function widenTo(value: unknown, _target: unknown): unknown {
  return value;
}

// ============================================================================
// Built-in Refinements
// ============================================================================

// Refinement facts
//
// Each refined type states its facts as JSDoc tags on its own declaration,
// where the prover in `@typesugar/contracts` reads them through the type
// checker (per program, keyed by declaration; no registration, no load order):
//
// - `@refinement <predicate>`: what a value of the type satisfies, as one
//   expression with the free identifier `$` for the value and `${N}` for the
//   alias's type parameter `N` (used when the argument is a literal, as in
//   `Vec<T, 3>`). Substituted on the syntax tree, so the `$` anchors of the
//   `Email`/`Uuid` regular expressions are left alone.
// - `@widens A, B`: the type is a subtype of the refined types `A` and `B`
//   (names resolved from this declaration's scope, each to a refined type).
//   Their facts hold too.
// - `@decidable <level> [strategy]`: how the predicate is decided.
//
// A refinement of an object or array gives the prover facts only if it is
// `Frozen`.
//
// A predicate may name only `$`, `${N}` and standard globals.
//
// The predicates are the prover's simplified forms; the runtime refinements
// below may check more (e.g. `Number.isInteger`).

// --- Number refinements ---

/**
 * Positive finite number (> 0).
 * @refinement $ > 0 && Number.isFinite($)
 * @widens NonNegative, NonZero, Finite, ValidDivisor
 * @decidable compile-time algebra
 */
export type Positive = Refined<number, "Positive">;
export const Positive = refinement<number, "Positive">(
  (n) => n > 0 && Number.isFinite(n),
  "Positive"
);

/**
 * Non-zero number (≠ 0).
 * @refinement $ !== 0
 * @decidable compile-time algebra
 */
export type NonZero = Refined<number, "NonZero">;
export const NonZero = refinement<number, "NonZero">((n) => n !== 0 && !Number.isNaN(n), "NonZero");

/**
 * A number that is valid as a divisor: non-zero and not NaN.
 *
 * Use this instead of NonZero when the value will be used for division,
 * since NaN !== 0 is true but dividing by NaN produces NaN.
 * @widens NonZero
 */
export type ValidDivisor = Refined<number, "ValidDivisor">;
export const ValidDivisor = refinement<number, "ValidDivisor">(
  (n) => n !== 0 && !Number.isNaN(n),
  "ValidDivisor"
);

/**
 * Non-negative finite number (>= 0).
 * @refinement $ >= 0 && Number.isFinite($)
 * @widens Finite
 * @decidable compile-time algebra
 */
export type NonNegative = Refined<number, "NonNegative">;
export const NonNegative = refinement<number, "NonNegative">(
  (n) => n >= 0 && Number.isFinite(n),
  "NonNegative"
);

/**
 * Negative finite number (< 0).
 * @refinement $ < 0 && Number.isFinite($)
 * @widens NonZero, Finite, ValidDivisor
 * @decidable compile-time algebra
 */
export type Negative = Refined<number, "Negative">;
export const Negative = refinement<number, "Negative">(
  (n) => n < 0 && Number.isFinite(n),
  "Negative"
);

/**
 * Integer.
 * @refinement Number.isInteger($)
 * @decidable decidable constant
 */
export type Int = Refined<number, "Int">;
export const Int = refinement<number, "Int">((n) => Number.isInteger(n), "Int");

/**
 * Byte (0-255).
 * @refinement $ >= 0 && $ <= 255
 * @widens NonNegative, Int
 * @decidable compile-time linear
 */
export type Byte = Refined<number, "Byte">;
export const Byte = refinement<number, "Byte">(
  (n) => Number.isInteger(n) && n >= 0 && n <= 255,
  "Byte"
);

/**
 * Port number (1-65535).
 * @refinement $ >= 1 && $ <= 65535
 * @widens Positive, NonNegative, Int, NonZero
 * @decidable compile-time linear
 */
export type Port = Refined<number, "Port">;
export const Port = refinement<number, "Port">(
  (n) => Number.isInteger(n) && n >= 1 && n <= 65535,
  "Port"
);

/**
 * Percentage (0-100).
 * @refinement $ >= 0 && $ <= 100
 * @widens NonNegative
 * @decidable compile-time linear
 */
export type Percentage = Refined<number, "Percentage">;
export const Percentage = refinement<number, "Percentage">((n) => n >= 0 && n <= 100, "Percentage");

/**
 * Finite number.
 * @refinement Number.isFinite($)
 * @decidable decidable constant
 */
export type Finite = Refined<number, "Finite">;
export const Finite = refinement<number, "Finite">((n) => Number.isFinite(n), "Finite");

// --- String refinements ---

/**
 * Non-empty string.
 * @refinement $.length > 0
 * @decidable compile-time constant
 */
export type NonEmpty = Refined<string, "NonEmpty">;
export const NonEmpty = refinement<string, "NonEmpty">((s) => s.length > 0, "NonEmpty");

/**
 * Trimmed string.
 * @refinement $ === $.trim()
 * @decidable runtime constant
 */
export type Trimmed = Refined<string, "Trimmed">;
export const Trimmed = refinement<string, "Trimmed">((s) => s === s.trim(), "Trimmed");

/**
 * Lowercase string.
 * @refinement $ === $.toLowerCase()
 * @decidable runtime constant
 */
export type Lowercase = Refined<string, "Lowercase">;
export const Lowercase = refinement<string, "Lowercase">((s) => s === s.toLowerCase(), "Lowercase");

/**
 * Uppercase string.
 * @refinement $ === $.toUpperCase()
 * @decidable runtime constant
 */
export type Uppercase = Refined<string, "Uppercase">;
export const Uppercase = refinement<string, "Uppercase">((s) => s === s.toUpperCase(), "Uppercase");

/**
 * Email address.
 * @refinement /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test($)
 * @decidable runtime constant
 */
export type Email = Refined<string, "Email">;
export const Email = refinement<string, "Email">(
  (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s),
  "Email"
);

/**
 * Valid URL.
 * @refinement (() => { try { new URL($); return true; } catch { return false; } })()
 * @decidable runtime constant
 */
export type Url = Refined<string, "Url">;
export const Url = refinement<string, "Url">((s) => {
  try {
    new URL(s);
    return true;
  } catch {
    return false;
  }
}, "Url");

/**
 * UUID v1-5.
 * @refinement /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test($)
 * @decidable runtime constant
 */
export type Uuid = Refined<string, "Uuid">;
export const Uuid = refinement<string, "Uuid">(
  (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s),
  "Uuid"
);

// --- Array refinements ---
//
// These stay mutable (`xs.pop()` is legal on a NonEmptyArray), so what was
// checked when the value was refined may no longer hold where it is used: the
// prover takes no facts from them and the length check runs. `Vec` is a
// `Frozen`, so its length is a fact.

/**
 * Non-empty array.
 * @refinement $.length > 0
 * @decidable runtime
 */
export type NonEmptyArray<T> = Refined<T[], "NonEmptyArray">;
export function NonEmptyArray<T>(): Refinement<T[], "NonEmptyArray"> {
  return refinement<T[], "NonEmptyArray">((arr) => arr.length > 0, "NonEmptyArray");
}

// TSP-15: the bound is part of the brand, so `MaxLength(5)` and
// `MaxLength(100)` are different types (both used to be `"MaxLength"`).
/**
 * Array of at most `N` elements.
 * @refinement $.length <= ${N}
 * @decidable runtime
 */
export type MaxLength<T, N extends number = number> = Refined<T[], `MaxLength<${N}>`>;
export function MaxLength<T, N extends number = number>(
  max: N
): Refinement<T[], `MaxLength<${N}>`> {
  return refinement<T[], `MaxLength<${N}>`>((arr) => arr.length <= max, `MaxLength<${max}>`);
}

/**
 * Array of at least `N` elements.
 * @refinement $.length >= ${N}
 * @decidable runtime
 */
export type MinLength<T, N extends number = number> = Refined<T[], `MinLength<${N}>`>;
export function MinLength<T, N extends number = number>(
  min: N
): Refinement<T[], `MinLength<${N}>`> {
  return refinement<T[], `MinLength<${N}>`>((arr) => arr.length >= min, `MinLength<${min}>`);
}

// ============================================================================
// Decidability vocabulary (the `@decidable` tag's values)
// ============================================================================

/**
 * Decidability level for a predicate (Coq-inspired).
 *
 * - "compile-time": Can always be proven at compile time (e.g., bounds on literals)
 * - "runtime": Can only be checked at runtime (e.g., network validation)
 * - "decidable": Decidable but may require SMT solver (e.g., complex arithmetic)
 * - "undecidable": Cannot be automatically decided (e.g., halting problem)
 */
export type Decidability = "compile-time" | "runtime" | "decidable" | "undecidable";

/**
 * Preferred proof strategy for a predicate.
 */
export type ProofStrategy =
  | "constant" // Compile-time constant evaluation
  | "type" // Type-based deduction
  | "algebra" // Algebraic rules
  | "linear"; // Linear arithmetic
