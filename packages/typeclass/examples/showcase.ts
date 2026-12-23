/**
 * @typesugar/typeclass showcase: exporting values to CSV
 *
 * `String(value)` writes "[object Object]" for an object, and giving `Date` a CSV
 * method would change a global prototype. A typeclass gives each type its own CSV
 * format, and a value whose type has none fails the build.
 *
 * Run: typesugar run examples/showcase.ts
 */

import "typesugar/required";
import { assert } from "@typesugar/testing";
import { summon, extend, implicit } from "@typesugar/typeclass";
import type { Eq } from "@typesugar/std";

// ============================================================================
// 1. A TYPECLASS AND ITS INSTANCES
// ============================================================================

/** @typeclass */
interface CsvCell<A> {
  toCell(value: A): string;
}

/** @impl CsvCell<string> */
const stringCell: CsvCell<string> = {
  toCell: (s) => `"${s.replaceAll('"', '""')}"`,
};

/** @impl CsvCell<number> */
const numberCell: CsvCell<number> = {
  toCell: (n) => String(n),
};

/** @impl CsvCell<Date> */
const dateCell: CsvCell<Date> = {
  toCell: (d) => d.toISOString().slice(0, 10),
};

// ============================================================================
// 2. IMPLICIT PARAMETERS: the compiler passes the instance
// ============================================================================

function csvColumn<A>(header: string, values: A[], cell: CsvCell<A> = implicit()): string {
  return [header, ...values.map((v) => cell.toCell(v))].join("\n");
}

const customers = csvColumn("customer", ['Ada "Countess" Lovelace', "Bob"]);
assert(customers === 'customer\n"Ada ""Countess"" Lovelace"\n"Bob"');

const dueDates = csvColumn("due", [new Date("2026-12-24")]);
assert(dueDates === "due\n2026-12-24");

// A new type needs one instance. Without it, the csvColumn call below is error TS9001.
interface Money {
  cents: number;
  currency: string;
}

/** @impl CsvCell<Money> */
const moneyCell: CsvCell<Money> = {
  toCell: (m) => `${(m.cents / 100).toFixed(2)} ${m.currency}`,
};

const invoices: Money[] = [{ cents: 1250, currency: "AUD" }];
const totals = csvColumn("total", invoices);
assert(totals === "total\n12.50 AUD");

// An argument replaces the instance the compiler would pass. It is written inline
// because a second const of type CsvCell<Money> would make the calls above ambiguous.
const inCents = csvColumn("cents", invoices, { toCell: (m) => String(m.cents) });
assert(inCents === "cents\n1250");

// Each implicit parameter gets the instance for its own type.
function csvRows<A, B>(
  names: A[],
  amounts: B[],
  nameCell: CsvCell<A> = implicit(),
  amountCell: CsvCell<B> = implicit()
): string {
  return names.map((n, i) => `${nameCell.toCell(n)},${amountCell.toCell(amounts[i])}`).join("\n");
}

const rows = csvRows(["Ada", "Bob"], [12, 30]);
assert(rows === '"Ada",12\n"Bob",30');

// A nested call that needs the same instance as the function around it receives it.
function csvReport<A>(title: string, values: A[], cell: CsvCell<A> = implicit()): string {
  return `# ${title}\n${csvColumn("value", values)}`;
}

const report = csvReport("Quantities", [3, 1]);
assert(report === "# Quantities\nvalue\n3\n1");

// ============================================================================
// 3. summon(), extend() AND METHOD SYNTAX
// ============================================================================

assert(summon<CsvCell<Date>>().toCell(new Date("2027-01-01")) === "2027-01-01");
assert(extend("a,b").toCell() === '"a,b"');

// In the file that declares a typeclass, its methods are callable on values.
const quantity: number = 7;
assert(quantity.toCell() === "7");

// ============================================================================
// 4. DERIVED INSTANCES
// ============================================================================

/** @derive(Eq) */
interface LineItem {
  sku: string;
  quantity: number;
}

const ordered: LineItem = { sku: "A-1", quantity: 2 };
const shipped: LineItem = { sku: "A-1", quantity: 2 };
const returned: LineItem = { sku: "A-1", quantity: 1 };

const eqItem = summon<Eq<LineItem>>();
assert(eqItem.equals(ordered, shipped) === true);
assert(eqItem.equals(ordered, returned) === false);
