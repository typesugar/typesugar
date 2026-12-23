import { describe, it, expect } from "vitest";
import { instance, typeclass } from "../src/index.js";

// A file built without the transformer still loads its decorators.
describe("decorators without the transformer", () => {
  it("typeclass returns its target", () => {
    const target = { name: "TestInterface" };
    expect(typeclass(target)).toBe(target);
  });

  it("instance returns a decorator", () => {
    expect(instance("Show<number>")).toBeTypeOf("function");
  });
});
