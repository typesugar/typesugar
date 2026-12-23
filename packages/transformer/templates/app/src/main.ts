/**
 * typesugar App Template
 *
 * This template demonstrates common typesugar features for applications.
 */

// Can't be resolved, on purpose: the typesugar transformer removes this import, so a
// file built without the transformer fails to bundle or load.
import "typesugar/required";
import { comptime, derive, Eq, Clone, Debug, Json } from "typesugar";
import { sql } from "@typesugar/sql";

// Derived methods are opt-in per file: each import makes one family of them available.
import "@typesugar/std/syntax/eq"; // .equals()
import "@typesugar/std/syntax/clone"; // .clone()
import "@typesugar/std/syntax/debug"; // .debug()
import "@typesugar/std/syntax/json"; // .toJson()

// Compile-time evaluation. Reading the environment needs permission.
const BUILD_INFO = comptime({ env: "read" }, () => ({
  version: "1.0.0",
  buildTime: new Date().toISOString(),
  environment: process.env.NODE_ENV ?? "development",
}));

console.log("Build info:", BUILD_INFO);

// Auto-derived implementations
/** @derive(Eq, Clone, Debug, Json) */
class User {
  constructor(
    public id: number,
    public name: string,
    public email: string
  ) {}
}

const user = new User(1, "Alice", "alice@example.com");
console.log("User:", user.debug());

// Clone and compare
const userCopy = user.clone();
console.log("Equal:", user.equals(userCopy));

// JSON serialization
const json = user.toJson();
console.log("JSON:", json);

const parsed = User.fromJson(json);
console.log("Parsed:", parsed.debug());

// Type-safe SQL
const userId = 42;
const status = "active";

const query = sql`
  SELECT * FROM users
  WHERE id = ${userId} AND status = ${status}
`;

console.log("Query:", query.text);
console.log("Params:", query.params);
