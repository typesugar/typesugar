/** Drizzle's compiled queries. @module */
import { fillPlaceholders, type Query } from "drizzle-orm";
import type { Queryable } from "../queryable.js";

/**
 * For what `.toSQL()` gives, whatever the statement. A `sql.placeholder` that has no value yet
 * is an error: a driver would send the placeholder object itself.
 *
 * @impl
 */
export const drizzleQuery: Queryable<Query> = {
  toSql: ({ sql, params }) => ({ sql, params: fillPlaceholders(params, Object.create(null)) }),
};
