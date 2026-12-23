// This file's own `mock`, not typesugar's: a decorator like any other, so both
// checks report TS1206.
export function mock(x: unknown): void { console.log(x); }
/*!TS1206*/@mock function decorated() { return 1; }
export const n = decorated();
