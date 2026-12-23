// Valid: `@adt` generates constructors and guards, which the default check
// doesn't know.
import "typesugar/required";
export interface Circle { r: number }
export interface Square { s: number }
/** @adt */
export type Shape = Circle | Square;
export const c: Shape = /*!TS2693@source*/Circle(5);
export const g = /*!TS2304@source*/isCircle(c);
