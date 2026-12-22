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
  separatorAfter,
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
    // Merge the last segment of `this` with the first segment of `other`
    const newSegments = [
      ...this.segments.slice(0, -1),
      this.segments[this.segments.length - 1] + separatorAfter(this, "") + other.segments[0],
      ...other.segments.slice(1),
    ];
    return new Fragment(newSegments, [...this.params, ...other.params]);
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
    for (const f of fragments) assertFragment(f, "Each fragment to join");
    if (fragments.length === 0) return Fragment.empty;
    let result = fragments[0];
    for (let i = 1; i < fragments.length; i++) {
      result = result.appendNoSpace(sep).appendNoSpace(fragments[i]);
    }
    return result;
  }

  /** Comma-separated list */
  static commas(fragments: Fragment[]): Fragment {
    return Fragment.intercalate(Fragment.raw(", "), fragments);
  }

  /** Concatenate two fragments with a space */
  static concat(a: Fragment, b: Fragment): Fragment {
    assertFragment(a, "The fragment to append to");
    assertFragment(b, "The fragment to append");
    // Join with a space between the last segment of a and first segment of b
    const newSegments = [
      ...a.segments.slice(0, -1),
      a.segments[a.segments.length - 1] + separatorAfter(a, " ") + b.segments[0],
      ...b.segments.slice(1),
    ];
    return new Fragment(newSegments, [...a.params, ...b.params]);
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

// ============================================================================
// ConnectionIO — a description of a database operation (pure, composable)
// ============================================================================

/**
 * A description of a database operation, inspired by Doobie's ConnectionIO.
 *
 * ConnectionIO values are pure descriptions — they don't execute anything
 * until interpreted by a Transactor. This allows composition, sequencing,
 * and transactional grouping.
 */
export type ConnectionIO<A> =
  | { _tag: "Pure"; value: A }
  | {
      _tag: "QueryIO";
      query: Query<A>;
      decoder: (row: Record<string, unknown>) => A;
    }
  | { _tag: "UpdateIO"; update: Update }
  | {
      _tag: "FlatMap";
      source: ConnectionIO<unknown>;
      f: (a: unknown) => ConnectionIO<A>;
    }
  | { _tag: "Sequence"; operations: ConnectionIO<unknown>[] };

export const ConnectionIO = {
  /** Lift a pure value */
  pure<A>(value: A): ConnectionIO<A> {
    return { _tag: "Pure", value };
  },

  /**
   * Create a query operation. `decoder` decodes each row; omit it to use the
   * query's own decoder (from `Query.map`) or get the raw rows. Passing one
   * for a query that already has a decoder throws, rather than silently
   * ignoring either.
   */
  query<A>(q: Query<A>, decoder?: (row: Record<string, unknown>) => A): ConnectionIO<A[]> {
    if (decoder && q.decoder) {
      throw new TypeError(
        "SimpleConnectionIO.query: this query already decodes its rows (Query.map was " +
          "applied); call SimpleConnectionIO.query(query) without a decoder"
      );
    }
    const d = decoder ?? ((row: Record<string, unknown>) => q.decode(row) as A);
    return {
      _tag: "QueryIO",
      query: q as unknown as Query<A[]>,
      decoder: d as unknown as (row: Record<string, unknown>) => A[],
    };
  },

  /** Create an update operation */
  update(u: Update): ConnectionIO<number> {
    return { _tag: "UpdateIO", update: u } as unknown as ConnectionIO<number>;
  },

  /** Sequence: run one operation, then use its result to decide the next */
  flatMap<A, B>(source: ConnectionIO<A>, f: (a: A) => ConnectionIO<B>): ConnectionIO<B> {
    return {
      _tag: "FlatMap",
      source: source as ConnectionIO<unknown>,
      f: f as (a: unknown) => ConnectionIO<B>,
    };
  },

  /** Map over the result */
  map<A, B>(source: ConnectionIO<A>, f: (a: A) => B): ConnectionIO<B> {
    return ConnectionIO.flatMap(source, (a) => ConnectionIO.pure(f(a)));
  },
};

// ============================================================================
// Transactor — interprets ConnectionIO against a real database connection
// ============================================================================

/**
 * Minimal database connection interface.
 * Compatible with node-postgres (pg), mysql2, better-sqlite3, etc.
 */
export interface DbConnection {
  query(
    text: string,
    params: readonly SqlParam[]
  ): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}

/**
 * Interprets ConnectionIO programs against a database connection.
 */
export class Transactor {
  private readonly dialect: DialectLike | undefined;

  /**
   * @param conn - the driver connection
   * @param options.dialect - placeholder style for rendering (default Postgres `$n`)
   */
  constructor(
    private readonly conn: DbConnection,
    options: { dialect?: DialectLike } = {}
  ) {
    this.dialect = options.dialect;
  }

  async run<A>(program: ConnectionIO<A>): Promise<A> {
    switch (program._tag) {
      case "Pure":
        return program.value;

      case "QueryIO": {
        const { text, params } = program.query.fragment.render(this.dialect);
        const result = await this.conn.query(text, params);
        return result.rows.map(program.decoder) as unknown as A;
      }

      case "UpdateIO": {
        const { text, params } = program.update.fragment.render(this.dialect);
        const result = await this.conn.query(text, params);
        // Affected-row count: drivers report it as rowCount (pg) — rows is
        // empty for UPDATE/DELETE without RETURNING (SQL-15).
        return (result.rowCount ?? result.rows.length) as unknown as A;
      }

      case "FlatMap": {
        const a = await this.run(program.source);
        return this.run(program.f(a));
      }

      case "Sequence": {
        let last: unknown;
        for (const op of program.operations) {
          last = await this.run(op);
        }
        return last as A;
      }
    }
  }
}

// Brand Fragment instances so the shared renderer can recognise nested fragments.
Object.defineProperty(Fragment.prototype, FRAGMENT_BRAND, { value: true });
