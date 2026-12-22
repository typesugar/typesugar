/**
 * @typesugar/sql — Query Builder DSL (runtime).
 *
 * Pure runtime helpers (no `typescript` import). Exported from the package's `.`
 * entry. The compile-time `sql$`/`@schema` macros live in `./macros` (PEP-050).
 *
 * Column/table names passed as strings are validated with
 * `assertSafeIdentifier` (they are spliced into SQL text — identifiers can't be
 * parameterised); pass a `Fragment.ident()` instead for unusual names. Conditions
 * are fragments (`sql`/`sql$`), so their values stay bound parameters. The
 * `on` condition of `join`/`leftJoin` may be a fragment or a raw SQL string —
 * a raw string is NOT validated, never build it from user input.
 */

import { Fragment, type Identifier, identifierFragment } from "./types.js";
import { type DialectLike, type FragmentLike, renderFragment } from "./dialect.js";

/**
 * Start building a SELECT query with type inference.
 *
 * ```typescript
 * const query = select<User>("id", "name")
 *   .from("users")
 *   .where(sql$`active = ${true}`);
 * ```
 */
export function select<R>(
  ...columns: ((keyof R & string) | FragmentLike)[] | ["*"]
): SelectBuilder<R> {
  return new SelectBuilder<R>(columns);
}

const ORDER_TERM = /^(.+?)(\s+(ASC|DESC))?(\s+NULLS\s+(FIRST|LAST))?$/i;

function asFragment(f: FragmentLike): Fragment {
  return new Fragment([...f.segments], [...(f.params as Fragment["params"])]);
}

export class SelectBuilder<R> {
  private _columns: Fragment[];
  private _from: Fragment | null = null;
  private _where: Fragment[] = [];
  private _joins: Fragment[] = [];
  private _orderBy: Fragment[] = [];
  private _limit: number | null = null;
  private _offset: number | null = null;

  constructor(columns: readonly Identifier[]) {
    this._columns = columns.map((c) =>
      c === "*" ? Fragment.raw(c) : identifierFragment(c, "column name")
    );
  }

  from(table: Identifier): this {
    this._from = identifierFragment(table, "table name");
    return this;
  }

  /** Add a WHERE condition (a `sql`/`sql$` fragment). Multiple calls are ANDed. */
  where(fragment: FragmentLike): this {
    this._where.push(asFragment(fragment));
    return this;
  }

  andWhere(fragment: FragmentLike): this {
    return this.where(fragment);
  }

  join(table: Identifier, on: string | FragmentLike): this {
    return this.addJoin("JOIN", table, on);
  }

  leftJoin(table: Identifier, on: string | FragmentLike): this {
    return this.addJoin("LEFT JOIN", table, on);
  }

  private addJoin(kind: string, table: Identifier, on: string | FragmentLike): this {
    const t = identifierFragment(table, "table name");
    const onFrag = typeof on === "string" ? Fragment.raw(on) : asFragment(on);
    this._joins.push(Fragment.raw(kind).append(t).append(Fragment.raw("ON")).append(onFrag));
    return this;
  }

  /** ORDER BY terms: `"col"`, `"col DESC"`, `"t.col ASC NULLS LAST"`, or a fragment. */
  orderBy(...columns: Identifier[]): this {
    for (const term of columns) {
      if (typeof term !== "string") {
        this._orderBy.push(identifierFragment(term, "ORDER BY column"));
        continue;
      }
      const m = ORDER_TERM.exec(term.trim());
      if (!m) throw new Error(`Invalid ORDER BY term: ${JSON.stringify(term)}`);
      identifierFragment(m[1], "ORDER BY column");
      this._orderBy.push(Fragment.raw(term.trim()));
    }
    return this;
  }

  limit(n: number): this {
    this._limit = assertNonNegativeInt(n, "LIMIT");
    return this;
  }

  offset(n: number): this {
    this._offset = assertNonNegativeInt(n, "OFFSET");
    return this;
  }

  /** The query as a Fragment (composable with `sql`). */
  toFragment(): Fragment {
    if (!this._from) throw new Error("select(...).from(table) is required before build()");
    let frag = Fragment.raw("SELECT")
      .append(Fragment.commas(this._columns))
      .append(Fragment.raw("FROM"))
      .append(this._from);
    for (const j of this._joins) frag = frag.append(j);
    if (this._where.length > 0) {
      // Parenthesise each condition when ANDing several, so an `a OR b`
      // condition can't change precedence.
      const conds = this._where.length > 1 ? this._where.map((w) => w.parens()) : this._where;
      frag = frag.append(Fragment.raw("WHERE ").appendNoSpace(Fragment.and(conds)));
    }
    if (this._orderBy.length > 0)
      frag = frag.append(Fragment.raw("ORDER BY")).append(Fragment.commas(this._orderBy));
    if (this._limit !== null) frag = frag.append(Fragment.raw(`LIMIT ${this._limit}`));
    if (this._offset !== null) frag = frag.append(Fragment.raw(`OFFSET ${this._offset}`));
    return frag;
  }

  /** Render for a dialect (default Postgres `$n`; `"mysql"`/`"sqlite"` → `?`). */
  build(dialect?: DialectLike): { sql: string; params: unknown[] } {
    const { text, params } = renderFragment(this.toFragment(), dialect);
    return { sql: text, params };
  }
}

function assertNonNegativeInt(n: number, what: string): number {
  if (!Number.isInteger(n) || n < 0) throw new Error(`${what} must be a non-negative integer`);
  return n;
}
