// Values a derive declares (`@derive(Destructure)`'s constructors) are called
// by name in the file that derives them, and imported by name in another
// (derived-values-use.ts). A wrong argument to one is still an error. No rule is
// needed: both files are checked with the companions in the program.
// From packages/transformer/tests/derive-reexports.test.ts.
import type { Destructure } from "@typesugar/std";
import type { Eq } from "typesugar";

/** @derive(Eq, Destructure) */
export interface Point {
  x: number;
  y: number;
}

/** @derive(Destructure) */
export type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };

export const unit = Circle(1);
export const wrong = Circle(/*!TS2345*/"one");
