/**
 * SQL Typeclasses with Auto-Derivation
 *
 * This example demonstrates the Doobie-style typeclasses with:
 *
 * 1. Get/Put/Meta — Single-column type mapping
 * 2. Read/Write/Codec — Row-level type mapping
 * 3. @derive(Read, Write) — Auto-derivation from type structure
 * 4. Compositional combinators — nullable, optional, array, imap, contramap
 * 5. Zero-cost specialization — Inline operations at compile time
 */

import { summon } from "typesugar";
import {
  // Core typeclasses
  Get,
  Put,
  Meta,
  Read,
  Write,
  Codec,
  SqlRow,

  // Derivation helpers
  deriveRead,
  deriveWrite,
  deriveCodec,
  toSnakeCase,

  // ConnectionIO
  ConnectionIO,
  Transactor,

  // Fragment system
  TypedFragment,
  TypedQuery,
} from "@typesugar/sql";

// ============================================================================
// 1. Primitive Instances
// ============================================================================

// Get, Put, and Meta come with pre-defined instances for primitives:
//
// Get.string, Get.number, Get.boolean, Get.bigint, Get.date, Get.uuid, etc.
// Put.string, Put.number, Put.boolean, Put.bigint, Put.date, Put.uuid, etc.
// Meta.string, Meta.number, Meta.boolean, Meta.bigint, Meta.date, Meta.uuid, etc.

console.log("=== Primitive Instances ===");

// Read a string from a SQL value
const strValue = Get.string.get("hello");
console.log("Get.string:", strValue); // "hello"

// Read a number
const numValue = Get.number.get(42);
console.log("Get.number:", numValue); // 42

// Read a boolean (handles various SQL representations)
console.log("Get.boolean('t'):", Get.boolean.get("t")); // true
console.log("Get.boolean(1):", Get.boolean.get(1)); // true
console.log("Get.boolean(false):", Get.boolean.get(false)); // false

// Read a Date
const dateValue = Get.date.get("2024-01-15T10:30:00Z");
console.log("Get.date:", dateValue); // Date object

// Write values back
console.log("Put.string:", Put.string.put("hello")); // "hello"
console.log("Put.date:", Put.date.put(new Date())); // ISO string

// ============================================================================
// 2. Nullable and Optional
// ============================================================================

console.log("\n=== Nullable and Optional ===");

// Nullable — handle SQL NULL
const nullableString = Get.nullable(Get.string);
console.log("nullable null:", nullableString.get(null)); // null
console.log("nullable value:", nullableString.get("hello")); // "hello"

// Optional — map NULL to undefined
const optionalNumber = Get.optional(Get.number);
console.log("optional null:", optionalNumber.get(null)); // undefined
console.log("optional value:", optionalNumber.get(42)); // 42

// Arrays
const arrayOfStrings = Get.array(Get.string);
console.log("array:", arrayOfStrings.get(["a", "b", "c"])); // ["a", "b", "c"]

// ============================================================================
// 3. Newtype Derivation with imap/contramap
// ============================================================================

console.log("\n=== Newtype Derivation ===");

// Define a branded/newtype for UserId
type UserId = string & { readonly __brand: "UserId" };
const UserId = (s: string): UserId => s as UserId;

// Derive Get instance via map (functor)
const getUserId: Get<UserId> = Get.map(Get.string, UserId);
console.log("getUserId:", getUserId.get("user_123")); // "user_123" as UserId

// Derive Put instance via contramap (contravariant functor)
const putUserId: Put<UserId> = Put.contramap(Put.string, (id: UserId) => id);
console.log("putUserId:", putUserId.put(UserId("user_123"))); // "user_123"

// Derive Meta instance via imap (invariant functor)
const userIdMeta: Meta<UserId> = Meta.imap(
  Meta.string,
  UserId, // string -> UserId
  (id: UserId) => id, // UserId -> string
);
console.log("userIdMeta.get:", userIdMeta.get("user_456")); // UserId
console.log("userIdMeta.put:", userIdMeta.put(UserId("user_456"))); // "user_456"

// ============================================================================
// 4. Manual Row-Level Derivation
// ============================================================================

console.log("\n=== Manual Row Derivation ===");

// Define a User type
interface User {
  id: number;
  name: string;
  email: string;
  createdAt: Date;
  updatedAt: Date | null;
}

// Manually derive Read using the helper. The @impl tag makes it THE
// Read<User> instance: summon<Read<User>>() resolves to it (section 10).
/** @impl Read<User> */
const ReadUser = deriveRead<User>({
  id: { meta: Meta.number },
  name: { meta: Meta.string },
  email: { meta: Meta.string },
  createdAt: { meta: Meta.date, column: "created_at" },
  updatedAt: {
    meta: Meta.nullable(Meta.date),
    column: "updated_at",
    nullable: true,
  },
});

// Test reading a row
const row: SqlRow = {
  id: 1,
  name: "Alice",
  email: "alice@example.com",
  created_at: "2024-01-15T10:30:00Z",
  updated_at: null,
};

const user = ReadUser.read(row);
console.log("ReadUser.read:", user);
// { id: 1, name: "Alice", email: "alice@example.com", createdAt: Date, updatedAt: null }

console.log("ReadUser.columns:", ReadUser.columns);
// ["id", "name", "email", "created_at", "updated_at"]

// Manually derive Write
/** @impl Write<User> */
const WriteUser = deriveWrite<User>({
  id: { meta: Meta.number },
  name: { meta: Meta.string },
  email: { meta: Meta.string },
  createdAt: { meta: Meta.date, column: "created_at" },
  updatedAt: { meta: Meta.nullable(Meta.date), column: "updated_at" },
});

const params = WriteUser.write(user!);
console.log("WriteUser.write:", params);
// [1, "Alice", "alice@example.com", "2024-01-15T...", null]

// ============================================================================
// 5. Auto-Derivation with @derive (Compile-Time)
// ============================================================================

/*
 * With the macro transformer, you can derive them instead:
 *
 * ```typescript
 * /** @derive(Read, Write) *\/
 * interface Post {
 *   id: number;
 *   title: string;
 *   content: string;
 *   authorId: number;
 *   publishedAt: Date | null;
 * }
 *
 * // This generates:
 * // export const ReadPost: Read<Post> = Read.make([...], (fields) => fields as Post);
 * // export const WritePost: Write<Post> = Write.make([...], [...]);
 *
 * // With column mappings:
 * // - authorId -> author_id
 * // - publishedAt -> published_at
 * ```
 */

// Written out by hand here (what the derive generates):
interface Post {
  id: number;
  title: string;
  content: string;
  /** @column("author_id") */
  authorId: number;
  /** @column("published_at") */
  publishedAt: Date | null;
}

const ReadPost = deriveRead<Post>({
  id: { meta: Meta.number },
  title: { meta: Meta.string },
  content: { meta: Meta.string },
  authorId: { meta: Meta.number, column: "author_id" },
  publishedAt: {
    meta: Meta.nullable(Meta.date),
    column: "published_at",
    nullable: true,
  },
});

const WritePost = deriveWrite<Post>({
  id: { meta: Meta.number },
  title: { meta: Meta.string },
  content: { meta: Meta.string },
  authorId: { meta: Meta.number, column: "author_id" },
  publishedAt: { meta: Meta.nullable(Meta.date), column: "published_at" },
});

console.log("\n=== Auto-Derived Post ===");
console.log("ReadPost.columns:", ReadPost.columns);

// ============================================================================
// 6. Codec — Bidirectional Row Mapping
// ============================================================================

console.log("\n=== Codec (Read + Write) ===");

// Derive both Read and Write in one call
const CodecUser = deriveCodec<User>({
  id: { meta: Meta.number },
  name: { meta: Meta.string },
  email: { meta: Meta.string },
  createdAt: { meta: Meta.date, column: "created_at" },
  updatedAt: {
    meta: Meta.nullable(Meta.date),
    column: "updated_at",
    nullable: true,
  },
});

// Use both directions
const readUser2 = CodecUser.read(row);
const writeParams = CodecUser.write(readUser2!);
console.log("CodecUser.read:", readUser2);
console.log("CodecUser.write:", writeParams);

// ============================================================================
// 7. Compositional Read/Write
// ============================================================================

console.log("\n=== Compositional Read/Write ===");

// Read a single column
const readId = Read.column("id", Get.number);
const readName = Read.column("name", Get.string);

// Combine with product
const readIdAndName = Read.product(readId, readName);
const [id, name] = readIdAndName.unsafeRead({ id: 1, name: "Bob" });
console.log("product:", { id, name }); // { id: 1, name: "Bob" }

// Combine multiple with tuple
const readTuple = Read.tuple(
  Read.column("a", Get.number),
  Read.column("b", Get.string),
  Read.column("c", Get.boolean),
);
const tuple = readTuple.unsafeRead({ a: 1, b: "hello", c: true });
console.log("tuple:", tuple); // [1, "hello", true]

// Map over Read
const readUserName = Read.map(readName, (n) => n.toUpperCase());
console.log("mapped:", readUserName.unsafeRead({ name: "alice" })); // "ALICE"

// ============================================================================
// 8. Integration with ConnectionIO
// ============================================================================

console.log("\n=== ConnectionIO Integration ===");

// Define a typed query
function findUserById(id: number): ConnectionIO<User | null> {
  const query = {
    _tag: "Query" as const,
    columns: ReadUser.columns,
    toSql: () => ({
      sql: `SELECT ${ReadUser.columns.join(", ")} FROM users WHERE id = $1`,
      params: [id],
    }),
  } as unknown as TypedQuery<[number], User>;

  return ConnectionIO.query(query, ReadUser);
}

// Compose pure database operations
const program = findUserById(1);
console.log("ConnectionIO program created");

// ============================================================================
// 9. Zero-Cost Specialization
// ============================================================================

/**
 * Read/Write operations auto-specialize — no annotation needed:
 *
 * ```typescript
 * // Generic code:
 * const readUser = <A>(read: Read<A>, row: SqlRow) => read.read(row);
 *
 * // Calling it with a known instance auto-specializes the call:
 * readUser(ReadUser, someRow);
 *
 * // Compiles to (no dictionary lookups!):
 * const readUserSpecialized = (row: SqlRow) => ({
 *   id: row.id as number,
 *   name: row.name as string,
 *   email: row.email as string,
 *   createdAt: new Date(row.created_at as string),
 *   updatedAt: row.updated_at ? new Date(row.updated_at as string) : null,
 * });
 * ```
 *
 * This is the "zero-cost" part — typeclass abstraction with no runtime overhead.
 */

// ============================================================================
// 10. Implicit Resolution with summon
// ============================================================================

console.log("\n=== Implicit Resolution ===");

// The transformer replaces `summon<Read<User>>()` with the instance that is in
// scope: `ReadUser` of section 4, which has an `@impl` tag. If there is none, it
// is a compile error. What `@derive(Read)` writes for `Post` has no tag: use
// `ReadPost` by its name.
const summonedReader = summon<Read<User>>();
console.log("Summoned Read<User>:", summonedReader ? "Found!" : "Not found");
console.log("Summoned Read<User>.columns:", summonedReader?.columns);

const summonedWriter = summon<Write<User>>();
console.log("Summoned Write<User>:", summonedWriter ? "Found!" : "Not found");
console.log("Summoned Write<User>.columns:", summonedWriter?.columns);

// ============================================================================
// Summary
// ============================================================================

console.log("\n=== Summary ===");
console.log(`
SQL Typeclasses provide:

1. Get<A> — Read single column values
   - Primitive instances: Get.string, Get.number, Get.boolean, Get.date, etc.
   - Combinators: Get.nullable, Get.optional, Get.array, Get.map
   - Compile-time resolution: summon<Get<A>>()

2. Put<A> — Write single column values  
   - Primitive instances: Put.string, Put.number, Put.boolean, Put.date, etc.
   - Combinators: Put.nullable, Put.optional, Put.array, Put.contramap
   - Compile-time resolution: summon<Put<A>>()

3. Meta<A> — Bidirectional single-column (Get + Put)
   - Invariant functor: Meta.imap for newtype derivation
   - Compile-time resolution: summon<Meta<A>>()

4. Read<A> — Read entire rows
   - deriveRead() for manual derivation
   - @derive(Read) for explicit derivation
   - Combinators: Read.product, Read.tuple, Read.map

5. Write<A> — Write as multiple parameters
   - deriveWrite() for manual derivation
   - @derive(Write) for explicit derivation
   - Combinators: Write.product, Write.tuple, Write.contramap

6. Codec<A> — Bidirectional row-level (Read + Write)
   - deriveCodec() for manual derivation
   - @derive(Codec) for explicit derivation

Key features:
- Zero-cost: specialize() inlines all typeclass operations at compile time
- Compile error on failure: summon never silently falls back to runtime
`);
