import { describe, it, expect } from "vitest";
import { expand, run } from "./helpers.js";
import "../src/macros/index.js";

describe("logged", () => {
  it("logs the arguments and the result", () => {
    const logs = run(`
      import { logged } from "my-typesugar-macros";
      const add = logged((a: number, b: number) => a + b);
      console.log("add returned", add(1, 2));
    `);
    expect(logs).toEqual(["Call: 1 2", "Result: 3", "add returned 3"]);
  });

  it("leaves a logged() from another module alone", () => {
    const { code } = expand(`
      import { logged } from "./my-own-logged.js";
      export const add = logged((a: number) => a);
    `);
    expect(code).toContain("logged((a: number) => a)");
  });

  it("reports a missing argument", () => {
    const { errors } = expand(`
      import { logged } from "my-typesugar-macros";
      export const nothing = logged();
    `);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("logged() requires a function");
  });
});
