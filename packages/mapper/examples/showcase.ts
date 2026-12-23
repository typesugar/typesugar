/**
 * @typesugar/mapper showcase: a database row to an API response.
 *
 * Run: typesugar run examples/showcase.ts
 */

import "typesugar/required";
import { assert, typeAssert, type Equal } from "@typesugar/testing";
import { transformInto, transformArrayInto } from "../src/index.js";

// What the database returns.
interface OrderRow {
  order_id: number;
  customer_email: string;
  total_cents: number;
  password_hash: string;
  shipping: { city: string; zip: string };
  lines: { sku_code: string; qty: number; cost_cents: number }[];
}

// What the API promises. The password hash can't leak: it isn't listed here.
interface OrderResponse {
  id: number;
  email: string;
  total: string;
  currency: string;
  shipping: { location: string; zip: string };
  lines: { sku: string; qty: number }[];
}

const row: OrderRow = {
  order_id: 7,
  customer_email: "ada@example.com",
  total_cents: 4998,
  password_hash: "never send this",
  shipping: { city: "Oslo", zip: "0150" },
  lines: [{ sku_code: "W-1", qty: 2, cost_cents: 900 }],
};

// Only the differences are written down. `shipping.zip` and `lines[].qty` are copied by name.
// Drop a rule, and the build fails: "Cannot map field 'email': No matching field ..."
const response = transformInto<OrderRow, OrderResponse>(row, {
  rename: { id: "order_id", email: "customer_email" },
  compute: { total: (o) => (o.total_cents / 100).toFixed(2) },
  const: { currency: "USD" },
  nested: { shipping: { rename: { location: "city" } } },
  collections: { lines: { rename: { sku: "sku_code" } } },
});

typeAssert<Equal<typeof response, OrderResponse>>();
assert(!("password_hash" in response));
assert(!("cost_cents" in response.lines[0]));
console.log(JSON.stringify(response, null, 2));

// The same for a list, reading a nested field with a dotted path.
interface OrderSummary {
  id: number;
  city: string;
}

const summaries = transformArrayInto<OrderRow, OrderSummary>([row], {
  rename: { id: "order_id" },
  renamePaths: { city: "shipping.city" },
});

assert(summaries[0].city === "Oslo");
console.log(JSON.stringify(summaries));
