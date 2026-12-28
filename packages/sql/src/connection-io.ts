/**
 * ConnectionIO<A> — Pure Database Operations (Doobie-Style)
 *
 * ConnectionIO is a free monad describing database operations. It separates
 * the description of what to do from the execution, enabling:
 *
 * - Pure functional database code (referentially transparent)
 * - Composable transactions
 * - Testability (mock interpreters)
 * - Resource safety (connection handling)
 *
 * ## Do-notation
 *
 * With `import "@typesugar/std/syntax/do"`, a `seq:` block chains programs with
 * `flatMap` (see do-instances.ts):
 *
 * ```typescript
 * const program =
 *   seq: {
 *     user << findUser(userId);
 *     _ << auditLog("Fetched user", userId);
 *   }
 *   yield: { user }
 * ```
 *
 * ## Operations
 *
 * The algebra of database operations:
 * - `pure(a)` — Lift a value into ConnectionIO
 * - `query(q)` — Execute a query returning rows
 * - `execute(u)` — Execute an update returning affected count
 * - `executeWithKeys(u, cols)` — Execute returning generated keys
 * - `raw(sql, params)` — Raw SQL execution
 * - `transact(cio)` — Run in a transaction
 *
 * ## Monad Operations
 *
 * - `map(f)` — Transform the result
 * - `flatMap(f)` — Chain operations
 * - `ap(fab)` — Applicative apply
 * - `zip(other)` — Combine two operations
 *
 * @module
 */

// Type-only: typed-fragment.ts imports ConnectionIO (TypedUpdate.run), so a
// value import here would be a runtime import cycle.
import type { TypedQuery, TypedUpdate } from "./typed-fragment.js";
import type { SqlRow } from "./row.js";
import type { Read } from "./typeclasses.js";
import type { Implicit } from "@typesugar/macros/runtime";
import type { Queryable, SelfRunningQueryable } from "./queryable.js";
import {
  type Identifier,
  Query,
  Update,
  type SqlParam,
  identifierFragment,
  withReturning,
} from "./types.js";
import { type DialectLike, type FragmentLike, renderFragment } from "./dialect.js";
import { lendInTurn, type Connection, type ConnectionPool } from "./connection.js";
import { sessionOn, type Session } from "./session.js";
import {
  dbConnectionSessions,
  type DbConnection,
  type DbConnectionPool,
  type TransactorOptions,
} from "./db-connection.js";

/**
 * A query accepted by `ConnectionIO.query`/`queryMany`: a typed query
 * (`sql$`...`.toQuery()`) or an untyped one (`sql`...`.toQuery()`).
 */
export type AnyQuery<A> = TypedQuery<readonly unknown[], A> | Query<A>;

/**
 * Anything that can decode a row: a `Read<A>`, a `Codec<A>`, or a
 * `@derive(Meta)`-generated instance.
 */
export type RowReader<A> = Pick<Read<A>, "read">;

/** An update accepted by `ConnectionIO.execute`/`executeWithKeys`. */
export type AnyUpdate = TypedUpdate<readonly unknown[]> | Update;

/**
 * The reader a Query/QueryMany op decodes with: the Read passed explicitly,
 * else the query's own decoder (`to`/`map`), else the raw row. Both at once
 * is ambiguous (which one wins?), so it is rejected instead of silently
 * ignoring one of them.
 */
function resolveReader<A>(
  method: string,
  query: AnyQuery<A>,
  read: RowReader<A> | undefined
): RowReader<A> {
  if (read && query.decoder) {
    throw new TypeError(
      `ConnectionIO.${method}: this query already decodes its rows (.to()/.map() was ` +
        `applied); call ConnectionIO.${method}(query) without a Read`
    );
  }
  return read ?? { read: (row) => query.decode(row) as A | null };
}

/** Enforce a query's `unique()`/`option()` cardinality on the returned rows. */
function checkCardinality(query: AnyQuery<unknown>, count: number): void {
  if (query.cardinality === "unique" && count !== 1) {
    throw new Error(`unique(): expected exactly one row, got ${count}`);
  }
  if (query.cardinality === "option" && count > 1) {
    throw new Error(`option(): expected at most one row, got ${count}`);
  }
}

/** Render a query/update for a dialect through the single shared renderer. */
function renderStatement(
  q: AnyQuery<unknown> | AnyUpdate,
  dialect: DialectLike | undefined
): { sql: string; params: readonly SqlParam[] } {
  const { text, params } = renderFragment(q.fragment, dialect);
  return { sql: text, params: params as SqlParam[] };
}

// ============================================================================
// ConnectionIO Algebra (Operations)
// ============================================================================

/**
 * The algebra of database operations.
 * Each operation is a node in the free monad's AST.
 */
export type ConnectionOp<A> =
  | { readonly _tag: "Pure"; readonly value: A }
  | {
      readonly _tag: "Query";
      readonly query: AnyQuery<A>;
      readonly read: RowReader<A>;
    }
  | {
      readonly _tag: "QueryMany";
      readonly query: AnyQuery<A>;
      readonly read: RowReader<A>;
    }
  | { readonly _tag: "Execute"; readonly update: AnyUpdate }
  | {
      readonly _tag: "ExecuteWithKeys";
      readonly update: AnyUpdate;
      readonly columns: readonly Identifier[];
    }
  | { readonly _tag: "Raw"; readonly sql: string; readonly params: unknown[] }
  | { readonly _tag: "Delay"; readonly thunk: () => A }
  | { readonly _tag: "Attempt"; readonly cio: ConnectionIO<A> }
  | {
      readonly _tag: "HandleError";
      readonly cio: ConnectionIO<A>;
      readonly handler: (e: Error) => ConnectionIO<A>;
    }
  | {
      readonly _tag: "ExecuteQueryable";
      readonly query: unknown;
      readonly queryable: Queryable<unknown> | SelfRunningQueryable<unknown>;
    }
  | { readonly _tag: "Transact"; readonly cio: ConnectionIO<A> }
  | {
      readonly _tag: "FlatMap";
      readonly source: ConnectionIO<unknown>;
      readonly f: (a: unknown) => ConnectionIO<A>;
    };

// ============================================================================
// ConnectionIO Class
// ============================================================================

/**
 * ConnectionIO<A> — A pure description of a database operation returning A.
 *
 * This is a free monad over ConnectionOp, allowing composition of database
 * operations without executing them.
 *
 * @typeParam A - The type of value this operation produces
 */
export class ConnectionIO<A> {
  constructor(readonly op: ConnectionOp<A>) {}

  // --------------------------------------------------------------------------
  // Functor
  // --------------------------------------------------------------------------

  /**
   * Transform the result with a pure function.
   */
  map<B>(f: (a: A) => B): ConnectionIO<B> {
    return this.flatMap((a) => ConnectionIO.pure(f(a)));
  }

  // --------------------------------------------------------------------------
  // Applicative
  // --------------------------------------------------------------------------

  /**
   * Apply a wrapped function to this value.
   */
  ap<B>(fab: ConnectionIO<(a: A) => B>): ConnectionIO<B> {
    return fab.flatMap((f) => this.map(f));
  }

  /**
   * Combine with another ConnectionIO, keeping both results.
   */
  zip<B>(other: ConnectionIO<B>): ConnectionIO<[A, B]> {
    return this.flatMap((a) => other.map((b) => [a, b] as [A, B]));
  }

  /**
   * Combine with another ConnectionIO, keeping left result.
   */
  zipLeft<B>(other: ConnectionIO<B>): ConnectionIO<A> {
    return this.flatMap((a) => other.map(() => a));
  }

  /**
   * Combine with another ConnectionIO, keeping right result.
   */
  zipRight<B>(other: ConnectionIO<B>): ConnectionIO<B> {
    return this.flatMap(() => other);
  }

  // --------------------------------------------------------------------------
  // Monad
  // --------------------------------------------------------------------------

  /**
   * Chain this operation with another that depends on the result.
   */
  flatMap<B>(f: (a: A) => ConnectionIO<B>): ConnectionIO<B> {
    return new ConnectionIO<B>({
      _tag: "FlatMap",
      source: this as ConnectionIO<unknown>,
      f: f as (a: unknown) => ConnectionIO<B>,
    });
  }

  /**
   * Alias for flatMap.
   */
  chain<B>(f: (a: A) => ConnectionIO<B>): ConnectionIO<B> {
    return this.flatMap(f);
  }

  /**
   * Sequence two operations, ignoring the first result.
   */
  andThen<B>(next: ConnectionIO<B>): ConnectionIO<B> {
    return this.flatMap(() => next);
  }

  // --------------------------------------------------------------------------
  // Error Handling
  // --------------------------------------------------------------------------

  /**
   * Attempt this operation, catching errors as Left.
   */
  attempt(): ConnectionIO<Either<Error, A>> {
    return new ConnectionIO({ _tag: "Attempt", cio: this }) as ConnectionIO<Either<Error, A>>;
  }

  /**
   * Handle errors with a recovery function.
   */
  handleError(handler: (e: Error) => ConnectionIO<A>): ConnectionIO<A> {
    return new ConnectionIO({ _tag: "HandleError", cio: this, handler });
  }

  /**
   * Provide a fallback value on error.
   */
  orElse(fallback: ConnectionIO<A>): ConnectionIO<A> {
    return this.handleError(() => fallback);
  }

  // --------------------------------------------------------------------------
  // Transaction Control
  // --------------------------------------------------------------------------

  /**
   * Run this operation in a transaction: if any part of it fails, all of it is
   * rolled back. Inside another transaction it is a nested one: it commits only
   * when the outer one does, and it fails on its own only if the connection has
   * savepoints, which every `Connection` has.
   */
  transact(): ConnectionIO<A> {
    return new ConnectionIO({ _tag: "Transact", cio: this });
  }

  // --------------------------------------------------------------------------
  // Static Constructors
  // --------------------------------------------------------------------------

  // remove-in 0.7.0: this overload, for what `QueryableCompanion.make` gives
  /** @deprecated Give the instance `toSql` instead of `execute`. */
  static fromQueryable<Q, A = unknown>(
    query: Q,
    queryable: SelfRunningQueryable<Q>
  ): ConnectionIO<A>;
  /**
   * Lift a query that another library has built into a program. The Transactor runs it like
   * any other, in the same transaction.
   *
   * ```typescript
   * import "@typesugar/sql/kysely";
   *
   * ConnectionIO.fromQueryable(db.selectFrom("users").selectAll().compile());
   * ```
   *
   * The transformer passes the instance. Without the transformer, pass it as the second
   * argument: `kyselyQuery()`.
   */
  static fromQueryable<Q, A = SqlRow[]>(
    query: Q,
    queryable?: Implicit<Queryable<Q>>
  ): ConnectionIO<A>;
  static fromQueryable<Q, A>(query: Q, queryable?: Queryable<Q>): ConnectionIO<A> {
    if (!queryable) {
      throw missingInstance(
        "ConnectionIO.fromQueryable",
        "Queryable",
        'kyselyQuery() from "@typesugar/sql/kysely"'
      );
    }
    return new ConnectionIO({
      _tag: "ExecuteQueryable",
      query,
      queryable: queryable as Queryable<unknown>,
    }) as ConnectionIO<A>;
  }

  /**
   * Lift a pure value into ConnectionIO.
   */
  static pure<A>(value: A): ConnectionIO<A> {
    return new ConnectionIO({ _tag: "Pure", value });
  }

  /**
   * Unit value.
   */
  static unit: ConnectionIO<void> = ConnectionIO.pure(undefined);

  /**
   * Delay a computation.
   */
  static delay<A>(thunk: () => A): ConnectionIO<A> {
    return new ConnectionIO({ _tag: "Delay", thunk });
  }

  /**
   * Lift a promise-returning function.
   */
  static async<A>(f: () => Promise<A>): ConnectionIO<A> {
    return new ConnectionIO({ _tag: "Delay", thunk: f as unknown as () => A });
  }

  /**
   * Execute a query returning its first result (`null` if there are no rows).
   *
   * Rows are decoded with `read` if given, else with the query's own decoder
   * (`TypedQuery.to`/`map`, `Query.map`), else returned as-is; passing `read`
   * for a query that already has a decoder throws. A `unique()`/`option()`
   * query fails when the row count does not match.
   */
  static query<A>(query: AnyQuery<A>, read?: RowReader<A>): ConnectionIO<A | null> {
    return new ConnectionIO({
      _tag: "Query",
      query,
      read: resolveReader("query", query, read),
    }) as ConnectionIO<A | null>;
  }

  /**
   * Execute a query returning all results (rows that decode to `null` are
   * dropped). Decoding and cardinality work as for `query`.
   */
  static queryMany<A>(query: AnyQuery<A>, read?: RowReader<A>): ConnectionIO<A[]> {
    return new ConnectionIO({
      _tag: "QueryMany",
      query,
      read: resolveReader("queryMany", query, read),
    }) as ConnectionIO<A[]>;
  }

  /**
   * Execute an update statement.
   */
  static execute(update: AnyUpdate): ConnectionIO<number> {
    return new ConnectionIO({
      _tag: "Execute",
      update,
    }) as ConnectionIO<number>;
  }

  /**
   * Execute an update returning generated keys. A column is a plain identifier
   * or a `Fragment.ident(...)`.
   */
  static executeWithKeys<K extends string>(
    update: AnyUpdate,
    columns: readonly (K | FragmentLike)[]
  ): ConnectionIO<Record<K, unknown>[]> {
    for (const c of columns) identifierFragment(c, "RETURNING column");
    return new ConnectionIO({
      _tag: "ExecuteWithKeys",
      update,
      columns,
    }) as ConnectionIO<Record<K, unknown>[]>;
  }

  /**
   * Execute raw SQL.
   */
  static raw(sql: string, params: unknown[] = []): ConnectionIO<SqlRow[]> {
    return new ConnectionIO({ _tag: "Raw", sql, params }) as ConnectionIO<SqlRow[]>;
  }
}

// ============================================================================
// Either Type (for error handling)
// ============================================================================

export type Either<E, A> =
  | { readonly _tag: "Left"; readonly left: E }
  | { readonly _tag: "Right"; readonly right: A };

export const Left = <E, A>(left: E): Either<E, A> => ({ _tag: "Left", left });
export const Right = <E, A>(right: A): Either<E, A> => ({
  _tag: "Right",
  right,
});

// ============================================================================
// Transactor — Interprets ConnectionIO
// ============================================================================

/** The transaction a program is running in, shared by every `transact()` nested in it. */
interface OpenTransaction {
  savepoints: number;
  /** Set when a nested failure could not be undone on its own: COMMIT would keep half of it. */
  failed?: { readonly error: unknown };
}

/**
 * Run `body`, then `keep`; if either fails, run `undo` and rethrow. The caller
 * always gets the error that caused the undo; if `undo` fails too, its error is
 * attached to that one as `rollbackError`, and `onUndoFailed` is called.
 */
async function keepOrUndo<A>(
  body: () => Promise<A>,
  keep: () => Promise<void>,
  undo: () => Promise<void>,
  onUndoFailed?: (error: unknown) => void
): Promise<A> {
  try {
    const result = await body();
    await keep();
    return result;
  } catch (error) {
    try {
      await undo();
    } catch (rollbackError) {
      if (error instanceof Error && Object.isExtensible(error)) {
        Object.assign(error, { rollbackError });
      }
      onUndoFailed?.(error);
    }
    throw error;
  }
}

/**
 * Run `body` in a transaction: BEGIN and COMMIT when none is open, else a
 * savepoint in the open one, else (no savepoints) as part of the open one.
 */
async function inTransaction<A>(
  session: Session,
  outer: OpenTransaction | undefined,
  body: (tx: OpenTransaction) => Promise<A>
): Promise<A> {
  if (!outer) {
    const tx: OpenTransaction = { savepoints: 0 };
    await session.begin();
    return keepOrUndo(
      () => body(tx),
      async () => {
        if (tx.failed) {
          throw new Error(
            "A nested transact() failed and could not be undone on its own, so the whole " +
              "transaction was rolled back; pass the driver's own client and its Connection " +
              "instance, which has savepoints, to undo only the nested part",
            { cause: tx.failed.error }
          );
        }
        await session.commit();
      },
      () => session.rollback()
    );
  }

  const fail = (error: unknown): void => {
    outer.failed ??= { error };
  };
  // remove-in 0.7.0: this branch, with DbConnection
  if (!session.savepoint) {
    try {
      return await body(outer);
    } catch (error) {
      fail(error);
      throw error;
    }
  }
  const savepoint = await session.savepoint(`typesugar_${++outer.savepoints}`);
  return keepOrUndo(
    () => body(outer),
    () => savepoint.release(),
    () => savepoint.rollback(),
    fail
  );
}

// remove-in 0.7.0: pass the function itself. The class tells it from DbConnection's constructor.
/** Where a Transactor gets its connections. */
class Sessions {
  constructor(readonly acquire: () => Promise<Session>) {}
}

/** For a call that the transformer didn't fill in. `example` names an instance and its entry. */
function missingInstance(call: string, typeclass: string, example: string): TypeError {
  return new TypeError(
    `${call}: no ${typeclass} instance for this value. The typesugar transformer passes it; ` +
      `without the transformer, pass it as the second argument, such as ${example}`
  );
}

// remove-in 0.7.0: with DbConnection
/** `T & NotAny<T>` takes what `T` does, except a value of type `any`. */
type NotAny<T> = 0 extends 1 & T ? never : unknown;

/**
 * Transactor — runs ConnectionIO programs on a database.
 *
 * It takes one connection for each program, and gives it back when the program is done.
 */
export class Transactor {
  private readonly acquire: () => Promise<Session>;

  /** @internal */
  constructor(sessions: Sessions);
  // remove-in 0.7.0: with DbConnection
  /**
   * @deprecated Use `Transactor.fromPool` with the driver's own pool, or
   * `Transactor.fromConnection` with its client, and import the driver's entry.
   */
  constructor(
    getConnection: () => Promise<DbConnection>,
    releaseConnection: (conn: DbConnection) => Promise<void>,
    options?: TransactorOptions
  );
  constructor(
    source: Sessions | (() => Promise<DbConnection>),
    releaseConnection?: (conn: DbConnection) => Promise<void>,
    options?: TransactorOptions
  ) {
    if (source instanceof Sessions) {
      this.acquire = source.acquire;
      return;
    }
    if (typeof source !== "function" || typeof releaseConnection !== "function") {
      throw new TypeError(
        "new Transactor(getConnection, releaseConnection) takes two functions; " +
          "use Transactor.fromConnection(client, instance) or Transactor.fromPool(pool, instance)"
      );
    }
    this.acquire = dbConnectionSessions(source, releaseConnection, options);
  }

  // remove-in 0.7.0: with DbConnection. It is first because the next one takes any value, and
  // generic because TypeScript prefers the next one for a value that isn't exactly a parameter's
  // type, such as an adapter without `savepoint`, or methods that return `any`.
  /** @deprecated Pass the driver's own pool, and import its entry. */
  static fromPool<
    Connect extends DbConnectionPool["connect"],
    Release extends DbConnectionPool["release"],
  >(pool: { connect: Connect; release: Release }, options?: TransactorOptions): Transactor;
  /**
   * Run programs on the connections of a driver's pool. Each program has one to itself
   * from its first statement to its last.
   *
   * ```typescript
   * import "@typesugar/sql/pg";
   *
   * const xa = Transactor.fromPool(new pg.Pool());
   * ```
   *
   * The transformer passes the instance. Without the transformer, pass it as the second
   * argument: `pgPool()`.
   */
  static fromPool<P>(pool: P, instance?: Implicit<ConnectionPool<P>>): Transactor;
  static fromPool(
    pool: unknown,
    instance?: ConnectionPool<unknown> | TransactorOptions
  ): Transactor {
    if (instance && "acquire" in instance) {
      return new Transactor(new Sessions(async () => sessionOn(await instance.acquire(pool))));
    }
    const old = pool as DbConnectionPool;
    if (typeof old?.connect !== "function" || typeof old.release !== "function") {
      throw missingInstance(
        "Transactor.fromPool",
        "ConnectionPool",
        'pgPool() from "@typesugar/sql/pg"'
      );
    }
    return new Transactor(
      () => old.connect(),
      (conn) => old.release(conn),
      instance
    );
  }

  // remove-in 0.7.0: with DbConnection. First and generic for the reasons at `fromPool`.
  /** @deprecated Pass the driver's own client, and import its entry. */
  static fromConnection<C extends DbConnection>(
    connection: C & NotAny<C>,
    options?: TransactorOptions
  ): Transactor;
  /**
   * Run programs on one connection of a driver. They run one after the other, however
   * many are started at once, because statements on one connection share its transaction.
   * So a program must not wait for another one on the same connection: use `flatMap`, not
   * `ConnectionIO.async(() => xa.run(other))`.
   *
   * ```typescript
   * import "@typesugar/sql/better-sqlite3";
   *
   * const xa = Transactor.fromConnection(new Database("app.db"));
   * ```
   *
   * The transformer passes the instance. Without the transformer, pass it as the second
   * argument: `betterSqlite3()`.
   */
  static fromConnection<C>(connection: C, instance?: Implicit<Connection<C>>): Transactor;
  static fromConnection(
    connection: unknown,
    instance?: Connection<unknown> | TransactorOptions
  ): Transactor {
    if (instance && "run" in instance) {
      return new Transactor(
        new Sessions(async () => sessionOn(await lendInTurn(connection, instance)))
      );
    }
    const old = connection as DbConnection;
    if (typeof old?.query !== "function" || typeof old.begin !== "function") {
      throw missingInstance(
        "Transactor.fromConnection",
        "Connection",
        'pgClient() from "@typesugar/sql/pg"'
      );
    }
    return new Transactor(
      new Sessions(
        dbConnectionSessions(
          async () => old,
          async () => {},
          instance,
          false
        )
      )
    );
  }

  /**
   * Run a ConnectionIO program.
   */
  async run<A>(cio: ConnectionIO<A>): Promise<A> {
    const session = await this.acquire();
    try {
      return await this.interpret(cio, session);
    } finally {
      await session.release();
    }
  }

  /**
   * Run a ConnectionIO program in a transaction. If it fails, the transaction
   * is rolled back and the program's own error is thrown; if the rollback fails
   * as well, that second error is attached to it as `rollbackError`.
   */
  async transact<A>(cio: ConnectionIO<A>): Promise<A> {
    return this.run(cio.transact());
  }

  /**
   * Interpret a ConnectionIO program.
   *
   * Stack-safe: `FlatMap` nodes are handled by an explicit continuation stack
   * in a loop rather than by recursion, so arbitrarily long chains built by
   * `sequence`/`traverse`/`unfold` (left- or right-nested) run in constant JS
   * stack. Only the scoped operations (`Attempt`, `HandleError`, `Transact`)
   * recurse, once per nesting level of those scopes.
   */
  private async interpret<A>(
    program: ConnectionIO<A>,
    session: Session,
    tx?: OpenTransaction
  ): Promise<A> {
    const conts: Array<(a: unknown) => ConnectionIO<unknown>> = [];
    let current: ConnectionIO<unknown> = program as ConnectionIO<unknown>;

    for (;;) {
      const op = current.op;
      if (op._tag === "FlatMap") {
        conts.push(op.f);
        current = op.source;
        continue;
      }
      const value = await this.step(op, session, tx);
      const k = conts.pop();
      if (!k) return value as A;
      current = k(value);
    }
  }

  /** Execute one non-FlatMap operation. */
  private async step(
    op: ConnectionOp<unknown>,
    session: Session,
    tx: OpenTransaction | undefined
  ): Promise<unknown> {
    switch (op._tag) {
      case "Pure":
        return op.value;

      case "Delay":
        return op.thunk();

      case "Query": {
        const { sql, params } = renderStatement(op.query, session.dialect);
        const rows = await session.query(sql, params);
        checkCardinality(op.query, rows.length);
        if (rows.length === 0) return null;
        return op.read.read(rows[0]);
      }

      case "QueryMany": {
        const { sql, params } = renderStatement(op.query, session.dialect);
        const rows = await session.query(sql, params);
        checkCardinality(op.query, rows.length);
        return rows.map((row) => op.read.read(row)).filter((r) => r !== null);
      }

      case "Execute": {
        const { sql, params } = renderStatement(op.update, session.dialect);
        return await session.execute(sql, params);
      }

      case "ExecuteWithKeys": {
        const { text, params } = renderFragment(
          withReturning(op.update.fragment, op.columns),
          session.dialect
        );
        return await session.query(text, params);
      }

      case "Raw":
        return await session.query(op.sql, op.params);

      case "Attempt": {
        try {
          const result = await this.interpret(op.cio, session, tx);
          return Right(result);
        } catch (error) {
          return Left(error instanceof Error ? error : new Error(String(error)));
        }
      }

      case "HandleError": {
        try {
          return await this.interpret(op.cio, session, tx);
        } catch (error) {
          const e = error instanceof Error ? error : new Error(String(error));
          return await this.interpret(op.handler(e), session, tx);
        }
      }

      case "ExecuteQueryable": {
        // remove-in 0.7.0: `execute`, and `own` in session.ts
        if ("execute" in op.queryable) {
          return await op.queryable.execute(op.query, session.own ?? session);
        }
        const { sql, params } = op.queryable.toSql(op.query);
        return await session.query(sql, params);
      }

      case "Transact":
        return await inTransaction(session, tx, (inner) => this.interpret(op.cio, session, inner));

      case "FlatMap":
        // Handled by interpret()'s loop; unreachable here.
        return this.interpret(op as unknown as ConnectionIO<unknown>, session, tx);
    }
  }
}

// ============================================================================
// ConnectionIO Combinators
// ============================================================================

/**
 * Sequence multiple ConnectionIO operations, collecting results.
 */
export function sequence<A>(cios: readonly ConnectionIO<A>[]): ConnectionIO<A[]> {
  // Right-nested chain that pushes into one accumulator: O(n), and stack-safe
  // because the Transactor interprets FlatMap with an explicit loop.
  // The accumulator is created per run (inside the outer flatMap), so running
  // the same program twice — or concurrently — never shares state.
  const go = (i: number, acc: A[]): ConnectionIO<A[]> =>
    i >= cios.length
      ? ConnectionIO.pure(acc)
      : cios[i].flatMap((a) => {
          acc.push(a);
          return go(i + 1, acc);
        });
  return ConnectionIO.unit.flatMap(() => go(0, []));
}

/**
 * Traverse a list with a ConnectionIO-producing function.
 */
export function traverse<A, B>(as: readonly A[], f: (a: A) => ConnectionIO<B>): ConnectionIO<B[]> {
  return sequence(as.map(f));
}

/**
 * Conditionally execute a ConnectionIO.
 */
export function when(condition: boolean, cio: ConnectionIO<void>): ConnectionIO<void> {
  return condition ? cio : ConnectionIO.unit;
}

/**
 * Conditionally execute with a result.
 */
export function whenA<A>(condition: boolean, cio: ConnectionIO<A>): ConnectionIO<A | null> {
  return condition ? cio : ConnectionIO.pure(null);
}

/**
 * Loop with an accumulator.
 */
export function unfold<A, B>(
  initial: A,
  f: (a: A) => ConnectionIO<[A, B] | null>
): ConnectionIO<B[]> {
  const go = (acc: A, results: B[]): ConnectionIO<B[]> =>
    f(acc).flatMap((next) => {
      if (next === null) return ConnectionIO.pure(results);
      results.push(next[1]);
      return go(next[0], results);
    });
  return ConnectionIO.unit.flatMap(() => go(initial, []));
}
