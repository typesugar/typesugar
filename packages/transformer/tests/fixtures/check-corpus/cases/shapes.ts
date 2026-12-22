// Helper module for opaque-erasures.ts (no diagnostics expected): an @adt with
// a null-represented variant, which the macro gives a value (`Empty`, null).
export interface Circle {
  radius: number;
}
export interface Square {
  side: number;
}
export interface Empty {}
/** @adt { Empty: null } */
export type Shape = Circle | Square | Empty;
export function area(s: Shape): number {
  if (s === null) return 0;
  if ("radius" in s) return 3 * s.radius * s.radius;
  return "side" in s ? s.side * s.side : 0;
}
