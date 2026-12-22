// DerivedDeclarationReference: a derived constructor imported by name, from
// the file that derives it (derived-values.ts).
import { Point, Circle } from "./derived-values.js";

export const p = Point(1, 2);
export const c = Circle(3);
