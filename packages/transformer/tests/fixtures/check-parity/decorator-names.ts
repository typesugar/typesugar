// This file's own `mock`, not typesugar's: the default check hides TS1206 by
// the decorator's name.
export function mock(x: unknown): void { console.log(x); }
/*!TS1206@expanded*/@mock function decorated() { return 1; }
export const n = decorated();
