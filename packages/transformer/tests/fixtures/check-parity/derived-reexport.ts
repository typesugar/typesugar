// Valid: a derived constructor through a star re-export and a namespace
// import. The default check looks only in the module the import names.
import { /*!TS2305@source*/Circle } from "./derived-index.js";
import * as S from "./derived-shapes.js";
export const a = Circle(1);
export const b = S./*!TS2339@source*/Circle(1);
export const c = S./*!TS2339@source*/E1.Eq.equals({ x: 1 }, { x: 1 });
