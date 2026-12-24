import { laws } from "@typesugar/contracts";
import type { Monoid } from "@typesugar/std";
import { mock, testCases } from "@typesugar/testing";
import { verifyLaws } from "typesugar";

@mock
interface Users {
  name(id: number): string;
}

@testCases([
  { a: 1, b: 2 },
  { a: 2, b: 3 },
])
export function areDifferent(a: number, b: number): void {
  if (a === b) throw new Error("same");
}

mockUsers.name.mockReturnValue("Ada");
export const names = [mockUsers.name(1), mockUsers.name.calls.length];

/** Nothing writes the test file that this belongs in. */
@laws(() => [], {})
export const sum: Monoid<number> = { combine: (a, b) => a + b, empty: () => 0 };

/** Nor this one. */
@verifyLaws
export const product: Monoid<number> = { combine: (a, b) => a * b, empty: () => 1 };
