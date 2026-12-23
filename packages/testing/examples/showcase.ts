/**
 * @typesugar/testing Showcase
 *
 * Run: typesugar run examples/showcase.ts
 */

import "typesugar/required";
import {
  assert,
  forAll,
  mock,
  staticAssert,
  typeAssert,
  type Equal,
  type Extends,
  type Not,
} from "@typesugar/testing";

// ============================================================================
// assert(): a failure shows the value of every part of the condition
// ============================================================================

const cart = { items: [{ sku: "tea", quantity: 2 }], limit: 1 };

try {
  assert(cart.items.length > 0 && cart.items[0].quantity <= cart.limit, "over the limit");
} catch (e) {
  console.log((e as Error).message);
}
// Power Assert Failed: over the limit
//
//   assert(cart.items.length > 0 && cart.items[0].quantity <= cart.limit)
//          |    |     |      |   |  |    |    |   |        |  |    |
//          |    |     1      |   |  |    |    |   2        |  |    1
//          |    |            true|  |    |    |            false
//          |    |                false   |    {"sku":"tea","quantity":2}
//          |    [{"sku":"tea","quantity":2}]                  {"items":[{"sku":"tea","quantity":2}],"limit":1}
//          |                        |    [{"sku":"tea","quantity":2}]
//          {"items":[{"sku":"tea","quantity":2}],"limit":1}
//                                   {"items":[{"sku":"tea","quantity":2}],"limit":1}

// Each part is evaluated once, in order, and only if the condition reaches it.
let evaluations = 0;
const next = () => ++evaluations;
assert(next() === 1 && next() === 2);
assert(evaluations === 2);

// ============================================================================
// staticAssert() and typeAssert(): checked by the build, gone from the output
// ============================================================================

const RETRY = { attempts: 4, delayMs: 250 };
staticAssert(RETRY.attempts * RETRY.delayMs <= 5000, "retries must finish within the timeout");

interface User {
  id: number;
  name: string;
}
const byId = (users: readonly User[]) => new Map(users.map((u) => [u.id, u]));

typeAssert<Equal<ReturnType<typeof byId>, Map<number, User>>>();
typeAssert<Extends<User, { id: number }>>();
typeAssert<Not<Extends<{ id: number }, User>>>();

// ============================================================================
// forAll(): a property over many generated values
// ============================================================================

const encode = (parts: readonly string[]) => parts.map(encodeURIComponent).join("/");
const decode = (path: string) => path.split("/").map(decodeURIComponent);

/** Paths built from characters that need escaping. */
const arbitraryPath = (seed: number) =>
  Array.from({ length: 1 + (seed % 4) }, (_, i) => "a/ %é"[(seed * 7 + i) % 5]);

forAll(arbitraryPath, (parts) => {
  assert(decode(encode(parts)).join("|") === parts.join("|"));
});

// ============================================================================
// mock<T>(): every method of an interface, recorded and stubbable
// ============================================================================

interface Mailer {
  send(to: string, subject: string): boolean;
  close?(): void;
}

const mailer = mock<Mailer>({ send: () => true });
assert(mailer.send("ada@example.com", "Welcome"));
assert(mailer._calls.send[0][0] === "ada@example.com");

mailer.send.mockReturnValueOnce(false);
assert(!mailer.send("bob@example.com", "Welcome"));

console.log("all checks passed");
