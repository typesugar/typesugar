// The first open question. An instance for another type can cover this one: a wider primitive, or a type with the same fields.
import type { Eq } from "@typesugar/std";
import type { Alone, Color, Point, Sku } from "./scope/own.js";
interface Vec { x: number; y: number }
interface Vec2 { x: number; y: number }
/** @impl Eq<Vec> */ declare const eqVec: Eq<Vec>;
/** @impl Eq<number> */ declare const eqClose: Eq<number>;
/** @impl Eq<string> */ declare const eqAnyCase: Eq<string>;
/** @impl Eq<"s" | "m"> */ declare const eqSize: Eq<"s" | "m">;
interface Left { n: Date }
interface Right { n: Date }
/** @impl Eq<Left> */ declare const eqLeft: Eq<Left>;
/** @impl Eq<Right> */ declare const eqRight: Eq<Right>;
interface Goals {
  a: Eq<Color>; // => eqClose // own first => eqColor
  b: Eq<Sku>; // => eqAnyCase // own first => eqSku
  c: Eq<Point>; // => eqVec // own first => eqPoint
  d: Eq<Left>; // => TS9052 eqLeft and eqRight both fit: Eq<Left> // own first => eqLeft
  e: Eq<Alone>; // => eqVec
  f: Eq<{ x: number; y: number }>; // => eqVec
  g: Eq<"s" | "m">; // => eqSize
  h: Eq<"a" | "b">; // => eqAnyCase
  i: Eq<Set<Sku>>; // => eqSet(eqAnyCase) | first use // own first => eqSet(eqSku) | first use
}
