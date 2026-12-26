// DerivedDeclarationReference: a derived constructor imported by name, from
// the file that derives it (derived-values.ts). A wrong argument to it is an error here too.
import { Point, Circle } from "./derived-values.js";

export const p = Point(1, 2);
export const c = Circle(3);
export const wrong = Circle(/*!TS2345*/"one");
export const none = c./*!TS2339*/none;
