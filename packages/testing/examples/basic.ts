/**
 * Testing a small module with @typesugar/testing and Vitest.
 *
 * To run it, copy it to a `*.test.ts` file in a project whose vitest.config.ts
 * has the typesugar plugin, then: npx vitest run
 */

import "typesugar/required";
import { describe, it } from "vitest";
import { assert, mock, staticAssert, typeAssert, type Equal } from "@typesugar/testing";

interface Item {
  sku: string;
  quantity: number;
}

interface Stock {
  available(sku: string): number;
  reserve(sku: string, quantity: number): boolean;
}

const LIMITS = { linesPerOrder: 3, unitsPerLine: 10 };

/** Reserves every line, or nothing when any line is too large. */
function placeOrder(items: readonly Item[], stock: Stock): boolean {
  if (items.length > LIMITS.linesPerOrder) return false;
  if (items.some((i) => i.quantity > stock.available(i.sku))) return false;
  return items.every((i) => stock.reserve(i.sku, i.quantity));
}

// Checked while the file compiles, not when the tests run.
staticAssert(LIMITS.linesPerOrder * LIMITS.unitsPerLine <= 100, "an order must fit on one pallet");
typeAssert<Equal<ReturnType<typeof placeOrder>, boolean>>();

describe("placeOrder", () => {
  it("reserves each line once", () => {
    const stock = mock<Stock>({ available: () => 5, reserve: () => true });
    const placed = placeOrder([{ sku: "tea", quantity: 2 }], stock);

    // If this fails, the message shows `placed` and the recorded calls.
    assert(placed && stock._calls.reserve.length === 1);
    assert(stock._calls.reserve[0][0] === "tea");
  });

  it("reserves nothing when one line is out of stock", () => {
    const stock = mock<Stock>({ available: (sku) => (sku === "tea" ? 5 : 0) });
    const items = [
      { sku: "tea", quantity: 2 },
      { sku: "milk", quantity: 1 },
    ];

    assert(!placeOrder(items, stock));
    assert(stock._calls.reserve.length === 0);
  });
});
