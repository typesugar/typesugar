/**
 * Doobie-Style SQL in typesugar
 *
 * This example demonstrates the full Doobie-like capabilities:
 *
 * 1. Meta/Get/Put typeclasses with @derive(Codec)
 * 2. Type-safe fragments with sql$
 * 3. Composable query building
 * 4. ConnectionIO for pure database operations
 * 5. Transaction handling
 * 6. Zero-cost specialization
 */

import {
  // Core types
  TypedFragment,
  TypedQuery,
  TypedUpdate,
  
  // Meta typeclasses
  Meta,
  Codec,
  Read,
  Write,
  SqlRow,
  
  // Fragment combinators
  andTyped,
  orTyped,
  commasTyped,
  inListTyped,
  valuesTyped,
  valuesManyTyped,
  setTyped,
  whenTyped,
  whereAndTyped,
  
  // ConnectionIO
  ConnectionIO,
  Transactor,
  sequence,
  traverse,
  when,
  
  // Query builder
  select,

  // Derivation from column configs
  deriveWrite,
  type SqlParam,
  type Connection,
  postgres,
} from "@typesugar/sql";

// ============================================================================
// 1. Define Schema Types with @derive(Codec)
// ============================================================================

/**
 * @derive(Codec)
 * User table schema
 */
interface User {
  id: number;
  name: string;
  email: string;
  /** @column("is_active") */
  isActive: boolean;
  /** @column("created_at") */
  createdAt: Date;
  /** @column("updated_at") */
  updatedAt: Date | null;
}

// @derive(Codec) writes `User.Codec`, a Read<User> and a Write<User>:
//
// Codec.fromReadWrite(
//   Read.make(
//     [
//       { field: "id", column: "id", get: Get.number, nullable: false },
//       { field: "isActive", column: "is_active", get: Get.boolean, nullable: false },
//       { field: "updatedAt", column: "updated_at", get: Get.nullable(Get.date), nullable: true },
//       ...
//     ],
//     (fields) => fields as unknown as User
//   ),
//   Write.make(
//     ["id", ..., "updated_at"],
//     [(value: User) => Put.number.put(value.id), ..., (value: User) => Put.nullable(Put.date).put(value.updatedAt)],
//     ["id", ..., "updatedAt"]
//   )
// )

/**
 * @derive(Codec)
 * Audit log for tracking changes
 */
interface AuditLog {
  id: number;
  userId: number;
  action: string;
  timestamp: Date;
}

// ============================================================================
// 2. Type-Safe Fragment Building with sql$
// ============================================================================

// In the actual implementation, sql$ is a macro that infers types.
// Here we show the intended usage pattern:

function sql$<R = void>(
  strings: TemplateStringsArray,
  ...values: unknown[]
): TypedFragment<unknown[], R> {
  const segments = [...strings];
  // The interpolated values are the query's parameters, as given.
  return new TypedFragment(segments, values as SqlParam[]);
}

// Basic query - result type inferred from SELECT
const selectAllUsers = sql$<User>`
  SELECT id, name, email, is_active, created_at, updated_at 
  FROM users
`;

// Parameterized fragment
const byId = (id: number) => sql$`WHERE id = ${id}`;
const byEmail = (email: string) => sql$`WHERE email = ${email}`;
const activeOnly = sql$`AND is_active = true`;

// ============================================================================
// 3. Composable Query Building (Doobie-style)
// ============================================================================

/**
 * Find user by ID - demonstrates fragment composition
 */
function findUserById(id: number): TypedQuery<unknown[], User> {
  const query = selectAllUsers.append(byId(id));
  return query.toQuery();
}

/**
 * Find users by multiple IDs - demonstrates IN clause
 */
function findUsersByIds(ids: number[]): TypedQuery<number[], User> {
  const inClause = inListTyped<number>("id", ids);
  const query = selectAllUsers.append(
    new TypedFragment(["WHERE "], []).append(inClause)
  );
  return query.toQuery() as TypedQuery<number[], User>;
}

/**
 * Dynamic query with optional filters - Doobie's powerful pattern
 */
function searchUsers(
  nameFilter?: string,
  emailFilter?: string,
  activeFilter?: boolean,
): TypedQuery<unknown[], User> {
  // Build WHERE clause from optional conditions
  const whereClause = whereAndTyped(
    nameFilter ? sql$`name ILIKE ${`%${nameFilter}%`}` : undefined,
    emailFilter ? sql$`email ILIKE ${`%${emailFilter}%`}` : undefined,
    activeFilter !== undefined ? sql$`is_active = ${activeFilter}` : undefined,
  );
  
  const query = selectAllUsers.append(whereClause);
  return query.toQuery() as TypedQuery<unknown[], User>;
}

/**
 * Complex query with joins
 */
const usersWithRecentActivity = sql$<User & { lastAction: string }>`
  SELECT u.*, a.action as last_action
  FROM users u
  LEFT JOIN audit_log a ON a.user_id = u.id
  WHERE a.timestamp > ${new Date(Date.now() - 86400000)}
  ORDER BY a.timestamp DESC
`;

// ============================================================================
// 4. Insert/Update Operations
// ============================================================================

/**
 * The columns an INSERT writes: every column but the generated id. (Writing
 * a user through User.Codec writes all six, id included.)
 */
const NewUserWrite = deriveWrite<Omit<User, "id">>({
  name: { meta: Meta.string },
  email: { meta: Meta.string },
  isActive: { meta: Meta.boolean },
  createdAt: { meta: Meta.date },
  updatedAt: { meta: Meta.nullable(Meta.date) },
});

/**
 * Insert a single user - type-safe with Meta
 */
function insertUser(user: Omit<User, "id">): TypedUpdate<unknown[]> {
  const columns = NewUserWrite.columns.join(", ");
  const values = valuesTyped(NewUserWrite, user);

  const fragment = new TypedFragment<unknown[], void>(
    [`INSERT INTO users (${columns}) VALUES `],
    [],
  ).append(values);

  return fragment.toUpdate();
}

/**
 * Batch insert - efficiently insert multiple rows
 */
function insertUsers(users: Omit<User, "id">[]): TypedUpdate<unknown[]> {
  const columns = NewUserWrite.columns.join(", ");
  const values = valuesManyTyped(NewUserWrite, users);

  const fragment = new TypedFragment<unknown[], void>(
    [`INSERT INTO users (${columns}) VALUES `],
    [],
  ).append(values);

  return fragment.toUpdate();
}

/**
 * Update user - partial updates with SET clause
 */
function updateUser(id: number, updates: Partial<User>): TypedUpdate<unknown[]> {
  const setClause = setTyped(User.Codec, updates);
  
  const fragment = new TypedFragment<unknown[], void>(
    ["UPDATE users SET "],
    [],
  ).append(setClause).append(sql$` WHERE id = ${id}`);
  
  return fragment.toUpdate();
}

// ============================================================================
// 5. ConnectionIO — Pure Database Operations
// ============================================================================

/**
 * Find user as ConnectionIO program
 */
function findUserIO(id: number): ConnectionIO<User | null> {
  return ConnectionIO.query(findUserById(id), User.Codec);
}

/** The columns an audit_log INSERT writes (user_id, action, timestamp). */
const NewAuditLogWrite = deriveWrite<Omit<AuditLog, "id">>({
  userId: { meta: Meta.number },
  action: { meta: Meta.string },
  timestamp: { meta: Meta.date },
});

/**
 * Log action as ConnectionIO
 */
function logAction(userId: number, action: string): ConnectionIO<void> {
  const log: Omit<AuditLog, "id"> = { userId, action, timestamp: new Date() }; // id is generated

  const fragment = new TypedFragment<unknown[], void>(
    [`INSERT INTO audit_log (${NewAuditLogWrite.columns.join(", ")}) VALUES `],
    [],
  ).append(valuesTyped(NewAuditLogWrite, log));
  
  return ConnectionIO.execute(fragment.toUpdate()).map(() => undefined);
}

/**
 * Complex transactional operation — Doobie's power!
 *
 * This demonstrates how ConnectionIO composes:
 * 1. Find the user
 * 2. If found, log the access
 * 3. Return the user
 *
 * All in a single transaction!
 */
function getUserWithAudit(userId: number): ConnectionIO<User | null> {
  return findUserIO(userId).flatMap((user) => {
    if (user === null) {
      return ConnectionIO.pure(null);
    }
    
    return logAction(userId, "USER_ACCESSED")
      .map(() => user);
  });
}

/**
 * Batch operation with error handling
 */
function createUsersWithRollback(
  users: Omit<User, 'id'>[],
): ConnectionIO<number[]> {
  // Insert each user and collect generated IDs
  return traverse(users, (user) =>
    ConnectionIO.executeWithKeys(insertUser(user), ["id"])
      .map((rows) => rows[0].id as number),
  );
}

/**
 * Conditional execution
 */
function maybeDeactivateUser(
  userId: number,
  shouldDeactivate: boolean,
): ConnectionIO<void> {
  return when(
    shouldDeactivate,
    ConnectionIO.execute(
      updateUser(userId, { isActive: false }),
    ).map(() => undefined),
  );
}

// ============================================================================
// 6. Zero-Cost Specialization
// ============================================================================

/**
 * Generic query execution with Meta
 *
 * This would be specialized at compile time to inline the Meta operations.
 */
async function queryOne<A>(
  meta: Read<A>,
  query: TypedQuery<unknown[], A>,
  transactor: Transactor,
): Promise<A | null> {
  const cio = ConnectionIO.query(query, meta);
  return transactor.run(cio);
}

// Auto-specialized (what queryOne(query, User.Codec, transactor) compiles to
// once User.Codec is a known instance — no annotation needed):
// async function queryUser(query, transactor) {
//   const { sql, params } = query.toSql();
//   const rows = await transactor.run(ConnectionIO.raw(sql, params));
//   if (rows.length === 0) return null;
//   const row = rows[0];
//   return {
//     id: row.id as number,
//     name: row.name as string,
//     email: row.email as string,
//     isActive: row.is_active as boolean,
//     createdAt: new Date(row.created_at as string),
//     updatedAt: row.updated_at ? new Date(row.updated_at as string) : null,
//   };
// }

// ============================================================================
// 7. Query Builder DSL
// ============================================================================

/**
 * Type-safe query builder (alternative to fragments)
 */
function buildUserQuery(filters: {
  name?: string;
  email?: string;
  active?: boolean;
  limit?: number;
}) {
  // select<R> takes R's keys as the column names: the table's (snake_case)
  // columns here, not User's field names.
  type UserColumns = "id" | "name" | "email" | "is_active" | "created_at" | "updated_at";
  let builder = select<Record<UserColumns, unknown>>(
    "id",
    "name",
    "email",
    "is_active",
    "created_at",
    "updated_at"
  )
    .from("users");
  
  if (filters.name) {
    builder = builder.where(sql$`name ILIKE ${`%${filters.name}%`}`);
  }
  
  if (filters.email) {
    builder = builder.andWhere(sql$`email ILIKE ${`%${filters.email}%`}`);
  }
  
  if (filters.active !== undefined) {
    builder = builder.andWhere(sql$`is_active = ${filters.active}`);
  }
  
  if (filters.limit) {
    builder = builder.limit(filters.limit);
  }
  
  return builder.build();
}

// ============================================================================
// Usage Example
// ============================================================================

async function main() {
  // Stands in for a driver: it prints each statement and answers with one row.
  // With a real one: Transactor.fromPool(new pg.Pool()), and import "@typesugar/sql/pg".
  const printed: Connection<typeof console> = {
    dialect: postgres,
    run: (out, text, params) => {
      out.log("SQL:", text, "Params:", params);
      const row = {
        id: 1,
        name: "Alice",
        email: "alice@example.com",
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: null,
      };
      return { rows: [row], rowCount: 1 };
    },
  };

  const transactor = Transactor.fromConnection(console, printed);

  // 1. Simple query
  console.log("\n--- Find User by ID ---");
  const user = await transactor.run(findUserIO(1));
  console.log("Found:", user);

  // 2. Transactional operation
  console.log("\n--- Get User with Audit ---");
  const auditedUser = await transactor.transact(getUserWithAudit(1));
  console.log("Audited:", auditedUser);

  // 3. Dynamic query building
  console.log("\n--- Search Users ---");
  const searchQuery = searchUsers("Ali", undefined, true);
  const { sql: searchSql, params: searchParams } = searchQuery.toSql();
  console.log("SQL:", searchSql);
  console.log("Params:", searchParams);

  // 4. Query builder DSL
  console.log("\n--- Query Builder ---");
  const built = buildUserQuery({ name: "Bob", active: true, limit: 10 });
  console.log("Built SQL:", built.sql);
  console.log("Built Params:", built.params);

  // 5. Batch insert
  console.log("\n--- Batch Insert ---");
  const newUsers = [
    { name: "Bob", email: "bob@example.com", isActive: true, createdAt: new Date(), updatedAt: null },
    { name: "Charlie", email: "charlie@example.com", isActive: true, createdAt: new Date(), updatedAt: null },
  ] as Omit<User, 'id'>[];
  
  const insertQuery = insertUsers(newUsers);
  console.log("Insert SQL:", insertQuery.toSql());
}

main().catch(console.error);
