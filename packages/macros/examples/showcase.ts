/**
 * @typesugar/macros Showcase
 *
 * This package holds the built-in macros; import them from `typesugar`. Three
 * things they do that a library without a compiler step can't.
 *
 * Run: typesugar run examples/showcase.ts
 */

import "typesugar/required";
import { comptime, forward, staticAssert, typeInfo } from "typesugar";
import { assert } from "@typesugar/testing";

// ============================================================================
// 1. Work done by the build
// ============================================================================

// The table is computed once, by the build, and ships as an array literal.
const HEX = comptime(() => Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0")));
const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => HEX[b]).join("");
assert(hex(new Uint8Array([0, 171, 255])) === "00abff");

// A wrong limit fails the build.
const LIMITS = { batch: 100, page: 500 } as const;
staticAssert(LIMITS.batch <= LIMITS.page, "a batch must fit on one page");

// ============================================================================
// 2. Retries around a service, with no Proxy
// ============================================================================

interface Orders {
  find(id: string): Promise<{ id: string; total: number }>;
  place(total: number): Promise<string>;
  readonly region: string;
}

let connectionResets = 1;
const db: Orders = {
  region: "au",
  find: async (id) => {
    if (connectionResets-- > 0) throw new Error("connection reset");
    return { id, total: 42 };
  },
  place: async (total) => `order for ${total}`,
};

const retried: string[] = [];
const orders = forward<Orders>(db, {
  // `method` and `args` are typed per method.
  around: async (method, args, next) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await next();
      } catch (e) {
        if (attempt === 3) throw e;
        retried.push(`${method}(${args.join(", ")})`);
      }
    }
  },
  only: ["find"], // `place` is not safe to repeat; renaming `find` breaks the build
});

assert((await orders.find("o-1")).total === 42);
assert(retried.join() === "find(o-1)");
assert((await orders.place(9)) === "order for 9");
assert(orders.region === "au");

// ============================================================================
// 3. One declaration, one column list
// ============================================================================

interface OrderRow {
  id: string;
  total: number;
  note?: string;
}

const columns = typeInfo<OrderRow>().fields!.map(
  (f) => `${f.name} ${f.type === "number" ? "numeric" : "text"}${f.optional ? "" : " not null"}`
);
assert(columns.join(", ") === "id text not null, total numeric not null, note text");

console.log(`create table orders (${columns.join(", ")})`);
