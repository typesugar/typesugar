// Valid: a derived constructor through a star re-export and a namespace
// import.
import { Circle } from "./derived-index.js";
import * as S from "./derived-shapes.js";
export const a = Circle(1);
export const b = S.Circle(1);
export const c = S.E1.Eq.equals({ x: 1 }, { x: 1 });
