/**
 * Runtime fallback for `match()` (PEP-050 Case-1).
 *
 * This entry is **runtime-only** and does NOT import `typescript`. It holds the
 * runtime `match(value, handlers)` dispatch used when the value is matched
 * imperatively (no fluent chain). The fluent `.case().then().else()` chain is a
 * compile-time macro and lives in `match.ts` (loaded by the transformer via the
 * `./macros` entry).
 */

// Common discriminant property names, ordered by frequency
const DISCRIMINANT_NAMES = [
  "kind",
  "_tag",
  "type",
  "ok",
  "status",
  "tag",
  "variant",
  "action",
  "event",
  "case",
  "state",
  "name",
  "nodeType",
] as const;
type DiscriminantName = (typeof DISCRIMINANT_NAMES)[number];

const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

function inferDiscriminant(
  value: Record<string, unknown>,
  handlers: Record<string, any>
): string | undefined {
  for (const name of DISCRIMINANT_NAMES) {
    // Every function has a `name`, which is not a tag.
    if (name === "name" && typeof value === "function") continue;
    if (name in value) {
      const tag = value[name];
      if (["string", "number", "boolean", "bigint"].includes(typeof tag)) {
        if (findHandler(handlers, String(tag))) return name;
      }
    }
  }
  // Fallback: check boolean "true"/"false" handler keys
  const keys = Object.keys(handlers).filter((k) => k !== "_");
  if (keys.length === 2 && keys.includes("true") && keys.includes("false")) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "boolean") return k;
    }
  }
  return undefined;
}

/**
 * Find the handler for a tag: an exact own key, then an `"a|b"` OR key, then
 * `_`. Own properties only — `match("toString", { _: ... })` must not pick up
 * `Object.prototype.toString` (deep review #17).
 */
function findHandler(
  handlers: Record<string, any>,
  tag: string
): ((v: unknown) => unknown) | undefined {
  if (tag !== "_" && hasOwn(handlers, tag)) return handlers[tag];
  for (const handlerKey of Object.keys(handlers)) {
    if (handlerKey === "_" || !handlerKey.includes("|")) continue;
    if (handlerKey.split("|").filter(Boolean).includes(tag)) return handlers[handlerKey];
  }
  return hasOwn(handlers, "_") ? handlers._ : undefined;
}

// ============================================================================
// Types of the fluent chain for tools that check UNEXPANDED source
// ============================================================================
//
// The transformer replaces a whole `match(x).case(...).then(...)` chain, so
// none of these types exist in the expanded program. They are what plain
// `tsc`, tsup's own `.d.ts` step, typescript-eslint, typedoc and anything
// else that type-checks the source as written see (Turf case study, F20).
// The chain used to be typed `never`, so every fluent match failed there
// with "Property 'case' does not exist on type 'never'".
//
// What they give: literal and `.else()` arms type-check, and the chain's
// value is the union of its arm results. What they can't give:
// - Names bound by a pattern (`.case({ kind: "circle", radius: r })`) are
//   undeclared identifiers to plain tsc (TS2304), whatever these types say.
// - Exhaustiveness. TypeScript can't tell which `.then()` is the last, so the
//   chain's value after every `.then()` is also the chain (`R & FluentMatch`).
//   For the same reason `null`/`undefined` results are kept out of that
//   intersection (it would collapse to `never`) and unioned beside it. A
//   chain that goes on after an arm whose result may be `null`/`undefined`
//   is therefore "possibly null" (TS2531/TS18047) to plain tsc: put that arm
//   last or end the chain with `.else()`. typesugar's own checks suppress it.

/**
 * The fluent `match(x)` chain, as tools that type-check unexpanded source
 * see it. `R` is the union of the arm results so far.
 */
export interface FluentMatch<T, R = never> {
  /** Start an arm. The pattern is checked by the macro, not by these types. */
  case(pattern: unknown): FluentMatchCase<T, R>;
  /** The value for every case the arms above don't cover. Ends the chain. */
  else<V>(value: V): R | V;
}

/** An arm between `.case()` and `.then()`. */
export interface FluentMatchCase<T, R> {
  /** Another pattern for the same arm. */
  or(pattern: unknown): FluentMatchCase<T, R>;
  /** Bind the whole matched value. */
  as(binding: unknown): FluentMatchCase<T, R>;
  /** A guard: the arm matches only when it is truthy. */
  if(guard: unknown): FluentMatchCase<T, R>;
  /** The arm's result. */
  then<V>(value: V): FluentMatchArms<T, R | V>;
}

/**
 * The value of a chain that ends in `.then()`: the arm results so far, which
 * can also be continued with `.case()` / `.else()`. Nullish results sit
 * outside the intersection, which would otherwise collapse to `never`.
 */
export type FluentMatchArms<T, R> = [R] extends [never]
  ? FluentMatch<T, never>
  : (NonNullable<R> & FluentMatch<T, R>) | Extract<R, null | undefined>;

// ============================================================================
// Types of the handler form
// ============================================================================

type Primitive = string | number | boolean | bigint | null | undefined;
type KeyOfUnion<T> = T extends unknown ? keyof T : never;
type OrKey = `${string}|${string}`;

/** `String(value)`. `${number}` leaves out the three that aren't numerals. */
type KeyOfValue<V extends Primitive> =
  | `${V}`
  | (number extends V ? "NaN" | "Infinity" | "-Infinity" : never);

/** The keys of a tag's literal values. `string` when it has others, so that any key is accepted. */
type KeyOfTag<Tag> = unknown extends Tag
  ? string
  : Tag extends string | number | boolean | bigint
    ? KeyOfValue<Tag>
    : never;
type LiteralKeyOfTag<Tag> = string extends KeyOfTag<Tag> ? never : KeyOfTag<Tag>;

type ListedIn<V> = DiscriminantName & keyof V;
type ListedLiteralKey<V> = { [N in ListedIn<V>]-?: LiteralKeyOfTag<V[N]> }[ListedIn<V>];
type ListedKey<V> = { [N in ListedIn<V>]-?: KeyOfTag<V[N]> }[ListedIn<V>];

/** `true` and `false`, from the values of `V`'s boolean properties. */
type BooleanKey<V> = {
  [N in keyof V & string]: V[N] extends boolean ? `${V[N]}` : never;
}[keyof V & string];

/**
 * The handler keys for the object type `V` in a call that names no property:
 * the literal values of the ones `match` looks for. Any key when those are
 * plain strings. With none, also `Booleans`, for a boolean property of any name.
 */
type InferredKey<V, Booleans> = [ListedLiteralKey<V>] extends [never]
  ? ListedKey<V> | Booleans
  : ListedLiteralKey<V>;

/**
 * The handler key for a value of type `V` tagged by `D`, spelled as
 * `String(tag)`. `D` is every listed name when the call names no property.
 *
 * `true` and `false` are always accepted where no listed property has literal
 * values. In a generic function TypeScript can't say whether a property of
 * type `T` is a boolean, and would accept no key at all.
 */
type HandlerKey<V, D, Booleans = "true" | "false"> = V extends Primitive
  ? KeyOfValue<V>
  : [DiscriminantName] extends [D]
    ? InferredKey<V, Booleans>
    : D extends keyof V
      ? V[D] extends infer Tag
        ? Tag extends Primitive
          ? KeyOfValue<Tag>
          : never
        : never
      : "undefined";

/** The members of `V` that the handler `K` gets. */
type HandledBy<V, D, K> = V extends unknown
  ? [HandlerKey<V, D, BooleanKey<V>>] extends [never]
    ? never
    : K extends HandlerKey<V, D, BooleanKey<V>>
      ? V
      : HandlerKey<V, D, BooleanKey<V>> extends K
        ? V
        : never
  : never;

/** Method syntax: a tag that itself contains `|` has a narrower handler than `T`. */
type OrHandler<T, R> = { handler(value: T): R }["handler"];

type Handlers<T, D, K extends PropertyKey, R> = {
  [P in K]?: (value: HandledBy<T, D, P>) => R;
} & { [P in OrKey]?: OrHandler<T, R> } & { _?: (value: T) => R };

/** `Handlers`, with a result type per handler. */
type HandlersWithResults<T, D, Results> = {
  [P in keyof Results]: P extends "_"
    ? (value: T) => Results[P]
    : P extends HandlerKey<T, D>
      ? (value: HandledBy<T, D, P>) => Results[P]
      : P extends OrKey
        ? OrHandler<T, Results[P]>
        : never;
};

// Overload: handlers by variant or literal. `K` is there to infer `R` from every handler.
// `string &` is what lets TypeScript type the handlers' parameters while `D` is still open.
/** @deprecated Write the chain, `match(value).case(pattern).then(result)`: `typesugar fix` rewrites it (TS9232). */
export function match<
  T,
  R,
  D extends PropertyKey = DiscriminantName,
  K extends string & HandlerKey<T, D> = string & HandlerKey<T, D>,
>(value: T, handlers: Handlers<T, D, K, R>, discriminant?: D & KeyOfUnion<T>): R;
// Overload: the same, with handlers that return different types: the result is their union
/** @deprecated Write the chain, `match(value).case(pattern).then(result)`: `typesugar fix` rewrites it (TS9232). */
export function match<T, Results, D extends PropertyKey = DiscriminantName>(
  value: T,
  handlers: HandlersWithResults<T, D, Results>,
  discriminant?: D & KeyOfUnion<T>
): Results[keyof Results];
// Overload: explicit discriminant, handlers of the whole union (any keys)
/** @deprecated Write the chain, `match(value).case(pattern).then(result)`: `typesugar fix` rewrites it (TS9232). */
export function match<T extends object, K extends keyof T & string, R>(
  value: T,
  handlers: Record<string, (value: T) => R>,
  discriminant: K
): R;
// Overload: fluent chain (macro-only; typed for tools that read unexpanded source)
/**
 * Pattern matching.
 *
 * `match(value).case(...).then(...).else(...)` is a chain of arms, checked for
 * exhaustiveness. It needs the transformer. Extractor patterns
 * (`.case(Some(v))`) resolve a `Destructure` instance by the constructor's symbol.
 *
 * `match(value, handlers)` is its retired form (TS9232).
 *
 * For arms that need statements (`return`, `break`, loops), the statement form
 * is a `match:` label on a `switch`, activated by
 * `import "@typesugar/std/syntax/match"`.
 *
 * @see https://typesugar.org/guides/pattern-matching
 */
export function match<T>(value: T): FluentMatch<T>;
// Implementation
export function match(value: any, handlers?: Record<string, any>, discriminant?: string): any {
  if (handlers === undefined) {
    throw new Error(
      "match() fluent API requires the typesugar transformer. " +
        "The .case().then().else() chain is expanded at compile time. " +
        "Ensure your build pipeline includes @typesugar/transformer."
    );
  }

  // Object value, or a function that carries a tag: discriminated union matching
  if ((typeof value === "object" && value !== null) || typeof value === "function") {
    const key = discriminant ?? inferDiscriminant(value, handlers);
    if (key === undefined) {
      if (hasOwn(handlers, "_")) return handlers._(value);
      throw new Error("Non-exhaustive match: cannot infer discriminant property");
    }
    const tag = String(value[key]);
    const handler = findHandler(handlers, tag);
    if (handler) return handler(value);
    throw new Error(`Non-exhaustive match: no handler for '${tag}'`);
  }

  // Primitive value: literal dispatch
  const handler = findHandler(handlers, String(value));
  if (!handler) throw new Error(`Non-exhaustive match: no handler for '${String(value)}'`);
  return handler(value);
}
