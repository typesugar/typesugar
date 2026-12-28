/**
 * @typesugar/validate showcase: one set of types, checked where data enters.
 *
 * Run: typesugar run examples/showcase.ts
 */
import "@typesugar/core/required";
import { assert } from "@typesugar/testing";
import { type List, isInvalid, isValid } from "@typesugar/fp";
import {
  type ValidationError,
  assertType,
  formatPath,
  is,
  parse,
  validate,
} from "@typesugar/validate";
import * as z from "zod";

interface Address {
  city: string;
  postcode: string;
}

type Payment = { method: "card"; last4: string } | { method: "invoice"; dueDays: number };

interface Order {
  id: string;
  lines: { sku: string; quantity: number }[];
  shipTo: Address;
  billTo?: Address;
  payment: Payment;
  notes: Record<string, string>;
}

const order = {
  id: "A-1",
  lines: [{ sku: "guitar", quantity: 1 }],
  shipTo: { city: "Brisbane", postcode: "4000" },
  payment: { method: "card", last4: "4242" },
  notes: { door: "ring twice" },
};

// 1. is<T>(value) narrows unknown data -------------------------------------

function describe(data: unknown): string {
  if (!is<Order>(data)) return "not an order";
  return `${data.id}: ${data.lines.length} line(s) to ${data.shipTo.city}`;
}
assert(describe(order) === "A-1: 1 line(s) to Brisbane");
assert(describe({ ...order, payment: { method: "card" } }) === "not an order");

// Without a value it is a guard, so it fits filter()
const cards = [order.payment, { method: "invoice", dueDays: 30 }, null].filter(
  is<Extract<Payment, { method: "card" }>>()
);
assert(cards.length === 1);
assert(cards[0].last4 === "4242");

// 2. validate<T>() reports every problem, with its path ----------------------

const checkOrder = validate<Order>();

function problems(data: unknown): string[] {
  const result = checkOrder(data);
  const out: string[] = [];
  if (isInvalid(result)) {
    for (let e: List<ValidationError> = result.error; e !== null; e = e.tail) {
      out.push(`${formatPath(e.head.path)}: ${e.head.message}`);
    }
  }
  return out;
}

assert(isValid(checkOrder(order)));
const found = problems({
  ...order,
  lines: [{ sku: "guitar", quantity: "1" }],
  shipTo: { city: "Brisbane" },
  notes: { door: 2 },
});
console.log(found.join("\n"));
assert(found.length === 3);
assert(found[0] === "$.lines[0].quantity: expected number");
assert(found[1] === "$.shipTo.postcode: expected string");
assert(found[2] === "$.notes.door: expected string");

// It is also a Standard Schema, so routers and form libraries take it
const checked = checkOrder["~standard"].validate(order);
assert(!(checked instanceof Promise) && !checked.issues && checked.value.id === "A-1");

// 3. assertType<T>() returns the typed value or throws -----------------------

const parsed = assertType<Order>(JSON.parse(JSON.stringify(order)));
assert(parsed.shipTo.postcode === "4000");

let message = "";
try {
  assertType<Address>({ city: "Brisbane" });
} catch (e) {
  message = String(e);
}
assert(message.includes("postcode"));

// 4. Recursive types ---------------------------------------------------------

interface Folder {
  name: string;
  folders: Folder[];
}
const isFolder = is<Folder>();
assert(isFolder({ name: "a", folders: [{ name: "b", folders: [] }] }));
assert(!isFolder({ name: "a", folders: [{ name: "b" }] }));

// 5. parse() takes a schema of any library, or a guard ------------------------

const Parcel = z.object({ sku: z.string(), grams: z.number() });
const parcel = parse(Parcel, { sku: "guitar", grams: 3200 });
assert(parcel.grams / 1000 === 3.2);
assert(parse(isFolder, { name: "a", folders: [] }).name === "a");

console.log("All checks passed");
