import { describe, it, expect } from "vitest";
import { expand, run } from "./helpers.js";
import "../src/macros/index.js";

describe("@derive(Validation)", () => {
  it("generates a function that lists what is wrong", () => {
    const logs = run(`
      import { derive } from "@typesugar/derive";
      import { Validation } from "my-typesugar-macros";

      @derive(Validation)
      interface User { name: string; age: number }

      console.log(JSON.stringify(validateUser({ name: "Alice", age: 30 })));
      console.log(JSON.stringify(validateUser(JSON.parse('{ "name": "Bob", "age": "30" }'))));
    `);
    expect(logs).toEqual(["[]", '["age must be a number"]']);
  });

  it("reports a union", () => {
    const { errors } = expand(`
      import { derive } from "@typesugar/derive";
      import { Validation } from "my-typesugar-macros";

      @derive(Validation)
      type Shape = { kind: "circle"; r: number } | { kind: "square"; side: number };
    `);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Validation can only be derived");
  });
});
