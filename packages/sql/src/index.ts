/**
 * @typesugar/sql — Doobie-like Type-Safe SQL DSL
 *
 * A comprehensive SQL library for TypeScript with:
 *
 * ## Fragment System
 * - Composable SQL fragments with typed parameters
 * - Zero-cost abstractions via compile-time specialization
 * - AND/OR combinators, IN lists, VALUES clauses, conditional fragments
 *
 * ## Type Inference
 * - `sql$` macro for compile-time type derivation from SQL
 * - `@derive(Meta)` for automatic encoder/decoder generation
 *
 * ## Pure Database Operations
 * - `ConnectionIO` free monad for composable, pure database code
 * - Transaction support with automatic rollback
 * - `Transactor` runs on the driver's own client or pool, through a `Connection` instance
 * - Error handling combinators
 *
 * ## Meta/Get/Put Typeclasses
 * - Type-safe SQL ↔ TypeScript mapping
 * - Primitive instances (string, number, boolean, Date, etc.)
 * - Composite constructors (nullable, optional, array)
 *
 * @example
 * ```typescript
 * import { sql$, ConnectionIO, Transactor } from "@typesugar/sql";
 *
 * // Type-safe query with inferred parameter types and an explicit row type
 * const findUser = sql$<User>`
 *   SELECT id, name, email FROM users WHERE id = ${userId}
 * `;
 *
 * // Pure database program
 * const program = ConnectionIO.query(findUser.toQuery(), ReadUser)
 *   .flatMap(user => user
 *     ? ConnectionIO.pure(user)
 *     : ConnectionIO.execute(insertDefaultUser).map(() => null));
 *
 * // Execute with transaction
 * const transactor = Transactor.fromPool(new pg.Pool(), pgPool); // pgPool: "@typesugar/sql/pg"
 * const result = await transactor.transact(program);
 * ```
 *
 * @module
 */

// ============================================================================
// Core Types (Basic Fragment System)
// ============================================================================

export type { SqlParam } from "./types.js";
export { Fragment, Query, Update } from "./types.js";

// Dialects: placeholder style + identifier quoting (see dialect.ts for the decision)
export type { SqlDialect, DialectLike, FragmentLike } from "./dialect.js";
export {
  dialects,
  postgres,
  mysql,
  sqlite,
  defaultDialect,
  quoteIdent,
  isSafeIdentifier,
  assertSafeIdentifier,
  renderFragment,
} from "./dialect.js";

// Legacy ConnectionIO/Transactor (simple, lightweight)
export { ConnectionIO as SimpleConnectionIO, Transactor as SimpleTransactor } from "./types.js";
export type { DbConnection as SimpleDbConnection } from "./types.js";

// ============================================================================
// SQL Typeclasses — Doobie-style type mapping with auto-derivation
// ============================================================================

// Typeclass interfaces, companions, instances and combinators
// Note: Get, Put, Meta, Read, Write, Codec are both interfaces and companion objects
export {
  Get,
  Put,
  Meta,
  Read,
  Write,
  Codec,
  toSnakeCase,
  deriveRead,
  deriveWrite,
  deriveCodec,
} from "./typeclasses.js";

// Additional type-only exports
export type {
  SqlRow,
  SqlTypeName,
  GetType,
  PutType,
  MetaType,
  ReadType,
  WriteType,
  CodecType,
  ColumnMapping,
  DeriveColumn,
} from "./typeclasses.js";

// Use @derive(Read), @derive(Write), @derive(Codec), @derive(Meta) to generate
// instances. The macro *definitions* import `typescript` and live in the
// `./macros` entry (PEP-050), not in this runtime `.` entry.

// Legacy Meta exports (deprecated - use typeclasses.ts)
// remove-in 1.0.0: the Legacy* types
export type {
  Get as LegacyGet,
  Put as LegacyPut,
  Meta as LegacyMeta,
  Read as LegacyRead,
  Write as LegacyWrite,
  SqlRow as LegacySqlRow,
  SqlTypeName as LegacySqlTypeName,
} from "./meta.js";

export {
  makeGet,
  makePut,
  makeMeta,
  stringMeta,
  numberMeta,
  intMeta,
  bigintMeta,
  booleanMeta,
  dateMeta,
  dateOnlyMeta,
  uuidMeta,
  jsonMeta,
  bufferMeta,
  nullable,
  optional,
  arrayMeta,
} from "./meta.js";

// ============================================================================
// Typed Fragments — Type-tracked SQL composition
// ============================================================================

export type { Concat, Empty, Unit } from "./typed-fragment.js";

export {
  TypedFragment,
  TypedQuery,
  TypedUpdate,
  emptyTyped,
  intercalateTyped,
  andTyped,
  orTyped,
  commasTyped,
  inListTyped,
  valuesTyped,
  valuesManyTyped,
  setTyped,
  whenTyped,
  whereAndTyped,
} from "./typed-fragment.js";

// ============================================================================
// ConnectionIO — Enhanced Pure Database Operations (Free Monad)
// ============================================================================

export type { ConnectionOp, Either, AnyQuery, AnyUpdate, RowReader } from "./connection-io.js";

export {
  ConnectionIO,
  Transactor,
  Left,
  Right,
  sequence,
  traverse,
  when,
  whenA,
  unfold,
} from "./connection-io.js";

// The typeclasses that a driver's client or pool is an instance of. The instances are in
// one entry per driver: ./pg, ./mysql2, ./better-sqlite3, ./node-sqlite, ./pglite.
export type { Connection, ConnectionPool, LentConnection, StatementResult } from "./connection.js";
export type { Savepoint } from "./session.js";
// remove-in 0.7.0: DbConnection, DbConnectionPool and TransactorOptions
export type { DbConnection, DbConnectionPool, TransactorOptions } from "./db-connection.js";

export { flatMapConnectionIO } from "./do-instances.js";

// ============================================================================
// Query Builder DSL (runtime)
// ============================================================================
// The compile-time SQL macros (`sql`, `sql$`, `@derive(Meta|Read|
// Write|Codec)`) and `validateSqlSyntax` import `typescript`
// and live in the `./macros` entry (PEP-050) — NOT in this runtime `.` entry.

export { select, SelectBuilder } from "./query-builder.js";

// ============================================================================
// Typeclasses for ORM Integration
// ============================================================================

export type { Queryable } from "./queryable.js";
// remove-in 0.7.0: both. The type is here so that a declaration file can name what `make` gives.
export { Queryable as QueryableCompanion } from "./queryable.js";
export type { SelfRunningQueryable } from "./queryable.js";

// ============================================================================
// Runtime Helper (used by the sql macro)
// ============================================================================

import { Fragment, SqlParam } from "./types.js";
import { SegmentBuilder, isFragmentLike } from "./dialect.js";
import { TypedFragment } from "./typed-fragment.js";
import type { SqlRow as _SqlRow } from "./meta.js";

/** Splice segments + interpolations, inlining Fragment/TypedFragment interpolations. */
function buildSegments(
  segments: readonly string[],
  interpolations: readonly unknown[]
): { segments: string[]; params: SqlParam[] } {
  const out = new SegmentBuilder().text(segments[0] ?? "");
  for (let i = 1; i < segments.length; i++) {
    const interp = interpolations[i - 1];
    if (isFragmentLike(interp)) out.fragment(interp);
    else out.param(interp);
    out.text(segments[i]);
  }
  return { segments: out.segments, params: out.params as SqlParam[] };
}

/**
 * Runtime helper for sql`` macro.
 *
 * Handles both Fragment/TypedFragment interpolations (which get inlined) and
 * plain values (which become bound parameters).
 */
export function __sql_build(segments: string[], interpolations: unknown[]): Fragment {
  const r = buildSegments(segments, interpolations);
  return new Fragment(r.segments, r.params);
}

/**
 * Runtime helper for the sql$`` macro: like {@link __sql_build}, but returns a
 * TypedFragment. The macro supplies the inferred `<P, R>` type arguments.
 * Interpolated values are bound as plain parameters (no wrapper objects);
 * fragment interpolations are inlined.
 */
export function __typed_sql_build<P extends readonly unknown[] = unknown[], R = _SqlRow>(
  segments: readonly string[],
  interpolations: readonly unknown[]
): TypedFragment<P, R> {
  const r = buildSegments(segments, interpolations);
  return new TypedFragment<P, R>(r.segments, r.params);
}

// ============================================================================
// Fallback sql function for non-macro usage
// ============================================================================

/**
 * Tagged template function for SQL - fallback when macro transform isn't applied.
 *
 * This allows the same code to work even without the macro transformer,
 * though you lose compile-time validation.
 */
export function sql(strings: TemplateStringsArray, ...values: unknown[]): Fragment {
  return __sql_build([...strings], values);
}

/**
 * Typed SQL tagged template — fallback when the macro transform isn't applied.
 *
 * With the transformer, `sql$` is expanded at compile time and the parameter
 * tuple type is inferred from the interpolations; without it, this runtime
 * version builds the same TypedFragment (with `unknown[]` params).
 *
 * ```typescript
 * const q = sql$<User>`SELECT id, name FROM users WHERE id = ${id}`;
 * ```
 */
export function sql$<R = _SqlRow>(
  strings: TemplateStringsArray,
  ...values: unknown[]
): TypedFragment<unknown[], R> {
  return __typed_sql_build<unknown[], R>([...strings], values);
}
