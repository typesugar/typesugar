/** Kysely's compiled queries. @module */
import type { CompiledQuery } from "kysely";
import type { Queryable } from "../queryable.js";

/**
 * For what `.compile()` gives, whatever the statement.
 *
 * @impl
 */
export function kyselyQuery<O>(): Queryable<CompiledQuery<O>> {
  return { toSql: ({ sql, parameters }) => ({ sql, params: parameters }) };
}
