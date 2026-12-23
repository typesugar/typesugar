import { describe, it, expect } from "vitest";
import { run } from "./helpers.js";
import "../src/macros/index.js";

describe("memo", () => {
  it("computes each argument once", () => {
    const logs = run(`
      import { memo } from "my-typesugar-macros";
      const double = memo((n: number) => { console.log("computing", n); return n * 2; });
      console.log(double(5), double(5), double(10));
    `);
    expect(logs).toEqual(["computing 5", "computing 10", "10 10 20"]);
  });

  it("works for a recursive function", () => {
    const logs = run(`
      import { memo } from "my-typesugar-macros";
      const fib = memo((n: number): number => (n <= 1 ? n : fib(n - 1) + fib(n - 2)));
      console.log(fib(50));
    `);
    expect(logs).toEqual(["12586269025"]);
  });
});
