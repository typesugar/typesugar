import { describe, it, expect } from "vitest";
import { invalidNel, Valid, isValid, isInvalid } from "@typesugar/fp";
import type { ValidationError } from "../types.js";
import {
  NativeSchema,
  nativeSchema,
  nativeParseOrElse,
  nativeParseMap,
  nativeParseAll,
  nativeSafeParseAll,
  makeNativeSchema,
} from "../schema.js";

describe("Schema typeclass", () => {
  describe("nativeSchema instance", () => {
    const isNumber = (value: unknown): value is number => typeof value === "number";

    it("parse returns value when valid", () => {
      expect(nativeSchema.parse(isNumber, 42)).toBe(42);
    });

    it("parse throws when invalid", () => {
      expect(() => nativeSchema.parse(isNumber, "not a number")).toThrow("Validation failed");
    });

    it("safeParse returns Valid when valid", () => {
      const result = nativeSchema.safeParse(isNumber, 42);
      expect(isValid(result)).toBe(true);
      if (isValid(result)) {
        expect(result.value).toBe(42);
      }
    });

    it("safeParse returns Invalid when invalid", () => {
      const result = nativeSchema.safeParse(isNumber, "not a number");
      expect(isInvalid(result)).toBe(true);
      if (isInvalid(result)) {
        expect(result.error.head.message).toBe("Validation failed");
      }
    });

    it("calls the validator once", () => {
      let calls = 0;
      const counts = (value: unknown): value is number => ++calls > 0;
      nativeSchema.parse(counts, 42);
      expect(calls).toBe(1);
      nativeSchema.safeParse(counts, 42);
      expect(calls).toBe(2);
    });

    it("passes on what the validator throws", () => {
      const throws = (value: unknown): value is number => {
        throw new Error(`cannot check ${value}`);
      };
      expect(() => nativeSchema.parse(throws, 1)).toThrow("cannot check 1");
      expect(() => nativeSchema.safeParse(throws, 2)).toThrow("cannot check 2");
    });
  });

  describe("derived operations", () => {
    const isPositive = (value: unknown): value is number => typeof value === "number" && value > 0;

    it("nativeParseOrElse returns value when valid", () => {
      const parse = nativeParseOrElse(nativeSchema);
      expect(parse(isPositive, 42, -1)).toBe(42);
    });

    it("nativeParseOrElse returns fallback when invalid", () => {
      const parse = nativeParseOrElse(nativeSchema);
      expect(parse(isPositive, -5, -1)).toBe(-1);
    });

    it("nativeParseMap transforms valid results", () => {
      const parse = nativeParseMap(nativeSchema);
      expect(parse(isPositive, 42, (n) => n * 2)).toBe(84);
    });

    it("nativeParseAll validates multiple values", () => {
      const parse = nativeParseAll(nativeSchema);
      expect(parse(isPositive, [1, 2, 3])).toEqual([1, 2, 3]);
    });

    it("nativeParseAll throws on first invalid value", () => {
      const parse = nativeParseAll(nativeSchema);
      expect(() => parse(isPositive, [1, -2, 3])).toThrow();
    });

    it("nativeSafeParseAll collects all valid values", () => {
      const parse = nativeSafeParseAll(nativeSchema);
      const result = parse(isPositive, [1, 2, 3]);
      expect(isValid(result)).toBe(true);
      if (isValid(result)) {
        expect(result.value).toEqual([1, 2, 3]);
      }
    });

    it("nativeSafeParseAll returns Invalid when any value fails", () => {
      const parse = nativeSafeParseAll(nativeSchema);
      const result = parse(isPositive, [1, -2, 3]);
      expect(isInvalid(result)).toBe(true);
    });
  });

  describe("makeNativeSchema", () => {
    it("creates a custom NativeSchema instance", () => {
      const customSchema = makeNativeSchema(
        (validator, data) => {
          if (validator(data)) return data;
          throw new Error("Custom validation failed");
        },
        (validator, data) => {
          if (validator(data)) {
            return Valid(data);
          }
          return invalidNel<ValidationError>({ path: "$", message: "Custom error" });
        }
      );

      const isString = (value: unknown): value is string => typeof value === "string";

      expect(customSchema.parse(isString, "hello")).toBe("hello");
      expect(() => customSchema.parse(isString, 123)).toThrow("Custom validation failed");

      const result = customSchema.safeParse(isString, 123);
      expect(isInvalid(result)).toBe(true);
      if (isInvalid(result)) {
        expect(result.error.head.message).toBe("Custom error");
      }
    });
  });
});

describe("#32 safeParseAll keeps every error", () => {
  it("nativeSafeParseAll / safeParseAll accumulate all failures", async () => {
    const { nativeSchema, nativeSafeParseAll, safeParseAll } = await import("../index.js");
    const { isInvalid } = await import("@typesugar/fp");
    const isStr = (v: unknown): v is string => typeof v === "string";
    for (const r of [
      nativeSafeParseAll(nativeSchema)(isStr, [1, "a", 2]),
      safeParseAll(nativeSchema as any)(isStr as any, [1, "a", 2]),
    ]) {
      expect(isInvalid(r)).toBe(true);
      const errs: unknown[] = [];
      for (let n: any = (r as any).error; n !== null; n = n.tail) errs.push(n.head);
      expect(errs).toHaveLength(2);
    }
  });
});
