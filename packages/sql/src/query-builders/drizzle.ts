/** Drizzle's compiled queries. @module */
import type { Query } from "drizzle-orm";
import type { Queryable } from "../queryable.js";

/**
 * For what `.toSQL()` gives, whatever the statement.
 *
 * @impl
 */
export const drizzleQuery: Queryable<Query> = { toSql: (query) => query };
