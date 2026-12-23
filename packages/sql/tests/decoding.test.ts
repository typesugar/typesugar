/** Column decoders and encoders against the values real drivers return. */
import { afterEach, describe, it, expect } from "vitest";
import { Get, Put, Meta } from "../src/index.js";

describe("Meta.boolean", () => {
  it("decodes MySQL BIT(1), which mysql2 returns as a one-byte Buffer", () => {
    expect(Get.boolean.get(Buffer.from([0]))).toBe(false);
    expect(Get.boolean.get(Buffer.from([1]))).toBe(true);
  });

  it('decodes "0" and "1"', () => {
    expect(Get.boolean.get("0")).toBe(false);
    expect(Get.boolean.get("1")).toBe(true);
  });
});

describe("Meta.dateOnly", () => {
  const tz = process.env.TZ;
  afterEach(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  it.each(["Australia/Brisbane", "America/New_York", "UTC"])(
    "writes back the day a driver returned as local midnight, in %s",
    (zone) => {
      process.env.TZ = zone;
      const fromDriver = new Date(2024, 0, 15);
      expect(Put.dateOnly.put(Meta.dateOnly.unsafeGet(fromDriver))).toBe("2024-01-15");
    }
  );

  it.each(["Australia/Brisbane", "America/New_York", "UTC"])(
    "writes back the day of a UTC-midnight Date, in %s",
    (zone) => {
      process.env.TZ = zone;
      expect(Put.dateOnly.put(Get.dateOnly.unsafeGet("2024-01-15"))).toBe("2024-01-15");
    }
  );
});

describe("Put.nullable", () => {
  it("writes NULL for undefined, as an omitted optional field gives", () => {
    const put = Put.nullable(Put.date) as Put<Date | null | undefined>;
    expect(put.put(undefined)).toBeNull();
  });
});

describe("Meta.json", () => {
  it("keeps a JSON string that the driver has already parsed, as pg does for jsonb", () => {
    expect(Get.json.get("hello")).toBe("hello");
    expect(Get.json.get('{"a":1}')).toEqual({ a: 1 });
  });
});

describe("Get.nullable", () => {
  it("unsafeGet gives null for NULL and still throws for a value it can't decode", () => {
    expect(Meta.nullable(Meta.int).unsafeGet(null)).toBeNull();
    expect(() => Meta.nullable(Meta.uuid).unsafeGet("nope")).toThrow();
  });
});
