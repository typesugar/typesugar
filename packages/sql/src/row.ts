/**
 * A module of its own, so that the declarations of a driver's entry bring in no typeclasses
 * but `Connection` and `ConnectionPool`.
 *
 * @module
 */

/** A row from a SQL result set */
export type SqlRow = Record<string, unknown>;
