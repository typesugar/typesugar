/**
 * Doobie-like Type-Safe SQL DSL
 *
 * Inspired by Scala's Doobie library, this module provides composable SQL
 * fragments with type-safe parameter binding. SQL statements are built from
 * fragments that can be combined, nested, and composed — parameters are
 * tracked and flattened automatically.
 *
 * Key concepts:
 * - Fragment: an SQL string paired with its bound parameters
 * - Fragments compose via concatenation, AND/OR combinators, IN lists, etc.
 * - The sql`` tagged template is the primary entry point
 * - Parameters render as Postgres placeholders ($1, $2, …) by default; pass a
 *   dialect to `render()` for `?` (MySQL/SQLite) — see dialect.ts
 *
 * @example
 * ```typescript
 * const name = "Alice";
 * const age = 30;
 *
 * const base = sql`SELECT * FROM users`;
 * const cond = sql`WHERE name = ${name} AND age > ${age}`;
 * const query = base.append(cond);
 *
 * query.text;   // "SELECT * FROM users WHERE name = $1 AND age > $2"
 * query.params; // ["Alice", 30]
 * ```
 */

import {
  type DialectLike,
  DialectText,
  type FragmentLike,
  FRAGMENT_BRAND,
  assertFragment,
  assertSafeIdentifier,
  isFragmentLike,
  quoteIdent,
  renderFragment,
  SegmentBuilder,
} from "./dialect.js";
import { hasReturning } from "./sql-text.js";

// ============================================================================
// Param Types
// ============================================================================

/** Values that can be bound as SQL parameters */
export type SqlParam = string | number | boolean | null | Date | Buffer | SqlParam[];

// ============================================================================
// Fragment — the core composable SQL building block
// ============================================================================

/**
 * An SQL fragment: a piece of SQL text with associated parameters.
 *
 * Fragments are the fundamental unit of composition. They track raw SQL
 * segments and parameter values separately, then render to a final
 * parameterised query string on demand.
 *
 * Immutable — every combinator returns a new Fragment.
 */
export class Fragment {
  declare readonly [FRAGMENT_BRAND]: true;

  /**
   * @param segments - Raw SQL text segments (one more than params)
   * @param params  - Bound parameter values, interleaved between segments. A
   *                  Fragment/TypedFragment param is inlined when rendered. Read
   *                  the bound values from `values`: a fragment made with
   *                  `Fragment.ident` keeps its name here.
   */
  constructor(
    readonly segments: readonly string[],
    readonly params: readonly SqlParam[]
  ) {}

  // --------------------------------------------------------------------------
  // Rendering
  // --------------------------------------------------------------------------

  /** Render to a parameterised query with Postgres placeholders ($1, $2, …) */
  get query(): { text: string; params: readonly SqlParam[] } {
    return this.render();
  }

  /**
   * Render for a specific dialect (default Postgres `$n`; `"mysql"` / `"sqlite"` use `?`).
   * Nested fragments are inlined and renumbered structurally (see dialect.ts).
   */
  render(dialect?: DialectLike): { text: string; params: SqlParam[] } {
    return renderFragment(this, dialect) as { text: string; params: SqlParam[] };
  }

  /** Shorthand: rendered SQL text */
  get text(): string {
    return this.query.text;
  }

  /** Shorthand: rendered parameter array */
  get values(): readonly SqlParam[] {
    return this.query.params;
  }

  // --------------------------------------------------------------------------
  // Composition
  // --------------------------------------------------------------------------

  /** Concatenate two fragments with a space separator */
  append(other: Fragment): Fragment {
    return Fragment.concat(this, other);
  }

  /** Prepend another fragment */
  prepend(other: Fragment): Fragment {
    return Fragment.concat(other, this);
  }

  /** Wrap with parentheses */
  parens(): Fragment {
    return Fragment.raw("(").appendNoSpace(this).appendNoSpace(Fragment.raw(")"));
  }

  /** Concatenate without adding a space */
  appendNoSpace(other: Fragment): Fragment {
    assertFragment(other, "The fragment to append");
    return built(new SegmentBuilder().fragment(this).fragment(other));
  }

  // --------------------------------------------------------------------------
  // SQL Combinators
  // --------------------------------------------------------------------------

  /**
   * Join conditions with AND, each in parentheses, so an `a OR b` keeps its
   * meaning. A single condition gets them too: more SQL may be appended to it.
   * Empty fragments are skipped.
   */
  static and(fragments: readonly FragmentLike[]): Fragment {
    const conditions = nonEmptyFragments(fragments);
    return Fragment.intercalate(
      Fragment.raw(" AND "),
      conditions.map((c) => c.parens())
    );
  }

  /**
   * Join conditions with OR, in parentheses. Empty fragments are skipped. Throws
   * if nothing is left: "any of no conditions" matches no row, but as an empty
   * fragment it would match every row.
   */
  static or(fragments: readonly FragmentLike[]): Fragment {
    const conditions = nonEmptyFragments(fragments);
    if (conditions.length === 0) {
      throw new Error("Fragment.or needs at least one non-empty condition");
    }
    return Fragment.intercalate(Fragment.raw(" OR "), conditions).parens();
  }

  /** Join fragments with a separator */
  static intercalate(sep: Fragment, fragments: Fragment[]): Fragment {
    assertFragment(sep, "The separator");
    for (const f of fragments) assertFragment(f, "Each fragment to join");
    if (fragments.length === 0) return Fragment.empty;
    const out = new SegmentBuilder();
    fragments.forEach((f, i) => {
      if (i > 0) out.fragment(sep);
      out.fragment(f);
    });
    return built(out);
  }

  /** Comma-separated list */
  static commas(fragments: Fragment[]): Fragment {
    return Fragment.intercalate(Fragment.raw(", "), fragments);
  }

  /** Concatenate two fragments with a space */
  static concat(a: Fragment, b: Fragment): Fragment {
    assertFragment(a, "The fragment to append to");
    assertFragment(b, "The fragment to append");
    return built(new SegmentBuilder().fragment(a).space().fragment(b));
  }

  // --------------------------------------------------------------------------
  // Constructors
  // --------------------------------------------------------------------------

  /** Empty fragment */
  static readonly empty = new Fragment([""], []);

  /** Raw SQL with no parameters */
  static raw(sql: string): Fragment {
    return new Fragment([sql], []);
  }

  /**
   * A quoted identifier (column/table name), quoted for the dialect that renders
   * it: `Fragment.ident("user")` is `"user"`, or `` `user` `` for MySQL.
   */
  static ident(name: string): Fragment {
    quoteIdent(name); // reject an empty name here, not when it is rendered
    const quoted = new DialectText((dialect) => quoteIdent(name, dialect));
    return new Fragment(["", ""], [quoted as never]);
  }

  /** A single parameter placeholder */
  static param(value: SqlParam): Fragment {
    return new Fragment(["", ""], [value]);
  }

  /**
   * IN-list: `column IN ($1, $2, $3)`
   *
   * Expands an array into a comma-separated parameter list.
   */
  static inList(column: Identifier, values: SqlParam[]): Fragment {
    const name = identifierFragment(column, "column name");
    if (values.length === 0) {
      return Fragment.raw("FALSE"); // empty IN is always false
    }
    const list = Fragment.commas(values.map((v) => Fragment.param(v)));
    return name.append(Fragment.raw("IN")).append(list.parens());
  }

  /**
   * VALUES clause for bulk inserts.
   *
   * @param rows - Array of row tuples; at least one
   */
  static values(rows: SqlParam[][]): Fragment {
    if (rows.length === 0) throw new Error("Fragment.values needs at least one row");
    const rowFragments = rows.map((row) => {
      const inner = Fragment.commas(row.map((v) => Fragment.param(v)));
      return inner.parens();
    });
    return Fragment.raw("VALUES ").appendNoSpace(
      Fragment.intercalate(Fragment.raw(", "), rowFragments)
    );
  }

  /**
   * SET clause for updates: `SET col1 = $1, col2 = $2`. An `undefined` value is
   * skipped, as in `setTyped`; use `null` to write NULL. Throws if none is left.
   * Pass `[name, value]` pairs for a name that needs quoting:
   * `Fragment.set([[Fragment.ident("order"), 1]])`.
   */
  static set(
    assignments:
      | Record<string, SqlParam | undefined>
      | readonly (readonly [Identifier, SqlParam | undefined])[]
  ): Fragment {
    const pairs: readonly (readonly [Identifier, SqlParam | undefined])[] = Array.isArray(
      assignments
    )
      ? assignments
      : Object.entries(assignments);
    const frags = pairs.flatMap(([col, val]) => {
      const name = identifierFragment(col, "column name");
      return val === undefined
        ? []
        : [name.append(Fragment.raw("= ")).appendNoSpace(Fragment.param(val))];
    });
    if (frags.length === 0) throw new Error("Fragment.set needs at least one defined value");
    return Fragment.raw("SET ").appendNoSpace(Fragment.commas(frags));
  }

  /**
   * Optional fragment — include only if the condition is true.
   * Useful for dynamic WHERE clauses.
   */
  static when(condition: boolean, fragment: () => Fragment): Fragment {
    return condition ? fragment() : Fragment.empty;
  }

  /**
   * Build a WHERE clause from optional conditions.
   * Only non-empty fragments are included, joined with AND.
   */
  static whereAnd(fragments: readonly FragmentLike[]): Fragment {
    const condition = Fragment.and(fragments);
    return isEmptyFragment(condition) ? condition : Fragment.raw("WHERE").append(condition);
  }

  // --------------------------------------------------------------------------
  // Conversion
  // --------------------------------------------------------------------------

  /** Convert this fragment to a Query whose rows have type R */
  toQuery<R>(): Query<R> {
    return new Query<R>(this);
  }

  /** Convert this fragment to an Update (INSERT/UPDATE/DELETE) */
  toUpdate(): Update {
    return new Update(this);
  }

  // --------------------------------------------------------------------------
  // Debugging
  // --------------------------------------------------------------------------

  /** String representation for debugging */
  toString(): string {
    const { text, params } = this.query;
    return `Fragment(${text}, [${params.map(showParam).join(", ")}])`;
  }
}

function showParam(p: unknown): string | undefined {
  return JSON.stringify(p, (_key, v: unknown) => (typeof v === "bigint" ? `${v}n` : v));
}

// ============================================================================
// Names
// ============================================================================

/**
 * A column or table name. A string must be a plain identifier and is used
 * unquoted; pass `Fragment.ident("Order Items")` for a name that needs quoting.
 */
export type Identifier = string | FragmentLike;

/** A copy of any fragment as a plain `Fragment`; throws if `f` is not a fragment. */
export function toFragment(f: FragmentLike, what: string): Fragment {
  assertFragment(f, what);
  return new Fragment([...f.segments], [...(f.params as SqlParam[])]);
}

function built(b: SegmentBuilder): Fragment {
  return new Fragment(b.segments, b.params as SqlParam[]);
}

/** True for a fragment that renders to nothing but whitespace. */
function isEmptyFragment(f: FragmentLike): boolean {
  return (
    f.segments.every((s) => s.trim() === "") &&
    f.params.every((p) => isFragmentLike(p) && isEmptyFragment(p))
  );
}

function nonEmptyFragments(fragments: readonly FragmentLike[]): Fragment[] {
  return fragments.map((f) => toFragment(f, "Each condition")).filter((f) => !isEmptyFragment(f));
}

/** The SQL for a name, or a TypeError/Error if it is neither a plain identifier nor a fragment. */
export function identifierFragment(name: Identifier, what: string): Fragment {
  if (typeof name === "string") return Fragment.raw(assertSafeIdentifier(name, what));
  return toFragment(name, `The ${what}`);
}

/** `statement` with `RETURNING <columns>` appended, unless it already has a RETURNING clause. */
export function withReturning(
  statement: FragmentLike,
  columns: readonly Identifier[]
): FragmentLike {
  const names = columns.map((c) => identifierFragment(c, "RETURNING column"));
  // On the rendered SQL, so that a RETURNING inside a nested fragment counts.
  if (hasReturning(renderFragment(statement).text)) return statement;
  return toFragment(statement, "The statement").append(
    Fragment.raw("RETURNING").append(Fragment.commas(names))
  );
}

// ============================================================================
// Query & Update — typed wrappers for read vs write operations
// ============================================================================

/**
 * Decodes one result row into an R; `null` means the row could not be
 * decoded (it is dropped from list results).
 */
export type RowDecoder<R> = (row: Record<string, unknown>) => R | null;

/**
 * How many rows a query must return, checked when it runs:
 * `"many"` (any number), `"unique"` (exactly one), `"option"` (zero or one).
 */
export type QueryCardinality = "many" | "unique" | "option";

/**
 * A SELECT query that returns rows of type R.
 *
 * This is a wrapper around Fragment that carries the expected result row
 * type and, after `map`, a row decoder that `ConnectionIO.query`/`queryMany`
 * apply when the query runs.
 */
export class Query<R> {
  readonly _tag = "Query" as const;
  /** Always "many" for an untyped Query (see TypedQuery.unique/option). */
  readonly cardinality: QueryCardinality = "many";

  /**
   * @param decoder - decodes each row; `undefined` returns rows as-is (or
   *   decodes them with the Read passed to `ConnectionIO.query`).
   */
  constructor(
    readonly fragment: Fragment,
    readonly decoder?: RowDecoder<R>
  ) {}

  get text(): string {
    return this.fragment.text;
  }

  get params(): readonly SqlParam[] {
    return this.fragment.values;
  }

  /** Decode one row with this query's decoder (the raw row if it has none). */
  decode(row: Record<string, unknown>): R | null {
    return this.decoder ? this.decoder(row) : (row as R);
  }

  /**
   * Transform each result row with `f` when the query runs (after any earlier
   * `map`). A row an earlier decoder rejected (`null`) stays `null`.
   */
  map<B>(f: (a: R) => B): Query<B> {
    return new Query<B>(this.fragment, (row) => {
      const a = this.decode(row);
      return a === null ? null : f(a);
    });
  }

  /** Append a fragment to this query (keeps its decoder) */
  append(other: Fragment): Query<R> {
    return new Query<R>(this.fragment.append(other), this.decoder);
  }

  toString(): string {
    return `Query(${this.fragment.text})`;
  }
}

/**
 * An INSERT/UPDATE/DELETE statement that affects rows.
 */
export class Update {
  readonly _tag = "Update" as const;

  constructor(readonly fragment: Fragment) {}

  get text(): string {
    return this.fragment.text;
  }

  get params(): readonly SqlParam[] {
    return this.fragment.values;
  }

  toString(): string {
    return `Update(${this.fragment.text})`;
  }
}

// Brand Fragment instances so the shared renderer can recognise nested fragments.
Object.defineProperty(Fragment.prototype, FRAGMENT_BRAND, { value: true });
