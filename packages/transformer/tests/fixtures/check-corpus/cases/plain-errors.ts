// No macro involved: ordinary errors are reported where they are written.
export function f(n: number): string {
  /*!TS2322*/return n;
}
const s: string = "x";
export const k = s./*!TS2551*/lenght;
