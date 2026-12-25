import "typesugar/required";
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import type { Point, Color, Alone, Sku } from "./x61/point.js";
interface Vec { x: number; y: number }
/** @impl Eq<Vec> */ export const eqVec: Eq<Vec> = { equals: () => true, notEquals: () => false };
/** @impl Eq<number> */ export const eqClose: Eq<number> = { equals: () => true, notEquals: () => false };
export const point = summon<Eq<Point>>();
export const color = summon<Eq<Color>>();
export const alone = summon<Eq<Alone>>();
export const inline = summon<Eq<{ x: number; y: number }>>();
