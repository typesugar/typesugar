// remove-in 0.7.0: `DbConnection` here
import type { DbConnection } from "./db-connection.js";

/**
 * Typeclass: `Q` is a query that another library has built, and this is its SQL.
 *
 * `ConnectionIO.fromQueryable` lifts such a query into a program, and the `Transactor` runs
 * it on its own connection, so an instance knows nothing about drivers. Those for Kysely and
 * Drizzle are in `@typesugar/sql/kysely` and `@typesugar/sql/drizzle`.
 */
export interface Queryable<Q> {
  /** The statement, with the placeholders of the database it is for, and their values. */
  toSql(query: Q): { readonly sql: string; readonly params: readonly unknown[] };
}

// remove-in 0.7.0: with `make`, and its use in connection-io.ts
/**
 * An instance that runs its queries itself, on the connection.
 *
 * @deprecated Give the SQL with `toSql`; the Transactor runs it.
 */
export interface SelfRunningQueryable<Q> extends Queryable<Q> {
  readonly _tag: "Queryable";
  readonly execute: (query: Q, conn: DbConnection) => Promise<unknown>;
}

// remove-in 0.7.0: the namespace, and its export as `QueryableCompanion`
export namespace Queryable {
  // remove-in 0.7.0: with the namespace
  /** @deprecated Write the instance as an object with `toSql`. */
  export function make<Q>(execute: SelfRunningQueryable<Q>["execute"]): SelfRunningQueryable<Q> {
    return {
      _tag: "Queryable",
      execute,
      toSql() {
        throw new Error("This Queryable runs its queries itself and has no SQL to give");
      },
    };
  }
}
