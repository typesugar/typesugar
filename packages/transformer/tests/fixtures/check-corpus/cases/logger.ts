// Helper module for extension-methods.ts, unused-imports.ts and directives.ts
// (no diagnostics expected).
export const log = { info(msg: unknown): string { return "info " + JSON.stringify(msg); } };
export const util = { identity<T>(x: T): T { return x; } };
export const deprecated = 1;
