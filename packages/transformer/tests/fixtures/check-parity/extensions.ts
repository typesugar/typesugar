/** @extension */
export function clamp(n: number, lo: number, hi: number): number { return Math.min(hi, Math.max(lo, n)); }
/** @extension */
export function each<T, U>(xs: T[], f: (x: T) => U): U[] { return xs.map(f); }
