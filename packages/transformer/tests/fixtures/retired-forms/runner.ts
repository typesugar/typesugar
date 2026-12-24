/** Stands in for a test runner: `main.ts` imports this first. */
declare global {
  var it: (name: string, run: () => unknown) => void;
}

export const tests: Array<{ name: string; run: () => unknown }> = [];

globalThis.it = (name, run) => void tests.push({ name, run });
