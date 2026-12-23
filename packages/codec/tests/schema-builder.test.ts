import { describe, expect, it } from "vitest";
import { schema } from "../src/decorators.js";

describe("SchemaBuilder", () => {
  it("collects fields in order", () => {
    const s = schema("Chained", 1)
      .field("a", "string")
      .field("b", "number")
      .field("c", "boolean")
      .build();
    expect(s.fields.map((f) => f.name)).toEqual(["a", "b", "c"]);
  });

  it("throws on build when validation fails", () => {
    expect(() => schema("Invalid", 2).field("bad", "string", { since: 5 }).build()).toThrow(
      "validation failed"
    );
  });

  it("requires a layout for the binary format", () => {
    expect(() => schema("Binary", 1, "binary").field("data", "number").buildCodec()).toThrow(
      "requires a field layout"
    );
  });

  it("does not change a schema it has already built", () => {
    const builder = schema("T", 1).field("a", "string");
    const built = builder.build();
    builder.field("b", "string");
    expect(built.fields.map((f) => f.name)).toEqual(["a"]);
    expect(builder.build().fields).toHaveLength(2);
  });
});
