import { describe, expect, it } from "vitest";
import { createJsonCodec } from "../src/json-codec.js";
import { defineSchema } from "../src/schema.js";
import type { Schema } from "../src/types.js";

function simpleSchema(): Schema {
  return defineSchema("Point", {
    version: 1,
    fields: [
      { name: "x", type: "number" },
      { name: "y", type: "number" },
    ],
  });
}

function versionedSchema(): Schema {
  return defineSchema("UserProfile", {
    version: 3,
    fields: [
      { name: "name", type: "string" },
      { name: "email", type: "string", since: 2, defaultValue: "" },
      { name: "avatar", type: "string", since: 2, optional: true },
      { name: "preferences", type: "object", since: 3, defaultValue: {} },
      { name: "theme", type: "string", since: 3, defaultValue: "light" },
      { name: "legacyField", type: "string", removed: 3, optional: true },
    ],
  });
}

describe("basic encode/decode", () => {
  it("round-trips a simple value", () => {
    const codec = createJsonCodec<{ x: number; y: number }>(simpleSchema());
    const original = { x: 10, y: 20 };
    const encoded = codec.encode(original);
    const decoded = codec.decode(encoded);
    expect(decoded).toEqual(original);
  });

  it("encodes with __v field", () => {
    const codec = createJsonCodec<{ x: number; y: number }>(simpleSchema());
    const json = JSON.parse(codec.encode({ x: 1, y: 2 }) as string);
    expect(json.__v).toBe(1);
  });

  it("strips __v on decode", () => {
    const codec = createJsonCodec<{ x: number; y: number }>(simpleSchema());
    const decoded = codec.decode('{"__v": 1, "x": 5, "y": 10}');
    expect(decoded).toEqual({ x: 5, y: 10 });
    expect((decoded as any).__v).toBeUndefined();
  });
});

describe("version detection", () => {
  it("detects version from __v field", () => {
    const codec = createJsonCodec<{ name: string }>(
      defineSchema("Foo", { version: 2, fields: [{ name: "name", type: "string" }] })
    );
    expect(() => codec.decode('{"__v": 1, "name": "Alice"}')).toThrow("Version mismatch");
  });

  it("defaults to v1 when __v is missing", () => {
    const codec = createJsonCodec<{ name: string }>(
      defineSchema("Foo", { version: 2, fields: [{ name: "name", type: "string" }] })
    );
    expect(() => codec.decode('{"name": "Alice"}')).toThrow("Version mismatch");
  });
});

describe("schema evolution via decodeAny", () => {
  it("migrates v1 data to v3", () => {
    const codec = createJsonCodec<{
      name: string;
      email: string;
      preferences: Record<string, unknown>;
      theme: string;
    }>(versionedSchema());

    const v1Data = JSON.stringify({ __v: 1, name: "Alice" });
    const decoded = codec.decodeAny(v1Data);

    expect(decoded.name).toBe("Alice");
    expect(decoded.email).toBe("");
    expect(decoded.preferences).toEqual({});
    expect(decoded.theme).toBe("light");
    expect((decoded as any).legacyField).toBeUndefined();
  });

  it("migrates v2 data to v3", () => {
    const codec = createJsonCodec<{
      name: string;
      email: string;
      preferences: Record<string, unknown>;
      theme: string;
    }>(versionedSchema());

    const v2Data = JSON.stringify({
      __v: 2,
      name: "Bob",
      email: "bob@test.com",
      avatar: "bob.png",
      legacyField: "old",
    });
    const decoded = codec.decodeAny(v2Data);

    expect(decoded.name).toBe("Bob");
    expect(decoded.email).toBe("bob@test.com");
    expect(decoded.preferences).toEqual({});
    expect(decoded.theme).toBe("light");
    expect((decoded as any).legacyField).toBeUndefined();
  });

  it("passes through current version unchanged", () => {
    const codec = createJsonCodec<{
      name: string;
      email: string;
      preferences: Record<string, unknown>;
      theme: string;
    }>(versionedSchema());

    const v3Data = JSON.stringify({
      __v: 3,
      name: "Carol",
      email: "carol@test.com",
      preferences: { lang: "en" },
      theme: "dark",
    });
    const decoded = codec.decodeAny(v3Data);

    expect(decoded.name).toBe("Carol");
    expect(decoded.theme).toBe("dark");
    expect(decoded.preferences).toEqual({ lang: "en" });
  });
});

describe("default values", () => {
  it("fills defaults for missing fields on encode", () => {
    const s = defineSchema("Config", {
      version: 2,
      fields: [
        { name: "host", type: "string" },
        { name: "port", type: "number", since: 2, defaultValue: 3000 },
      ],
    });
    const codec = createJsonCodec<{ host: string; port: number }>(s);
    const json = JSON.parse(codec.encode({ host: "localhost" } as any) as string);
    expect(json.port).toBe(3000);
  });
});

describe("optional fields", () => {
  it("omits missing optional fields (review #30: absent stays absent, not null)", () => {
    const s = defineSchema("User", {
      version: 1,
      fields: [
        { name: "name", type: "string" },
        { name: "bio", type: "string", optional: true },
      ],
    });
    const codec = createJsonCodec<{ name: string; bio: string | null }>(s);
    const json = JSON.parse(codec.encode({ name: "Alice" } as any) as string);
    expect("bio" in json).toBe(false);
    expect(codec.decode(codec.encode({ name: "Alice" } as any))).toEqual({ name: "Alice" });
  });
});

describe("error handling", () => {
  it("throws on invalid JSON", () => {
    const codec = createJsonCodec<{ x: number }>(simpleSchema());
    expect(() => codec.decode("not json")).toThrow();
  });

  it("accepts Uint8Array input", () => {
    const codec = createJsonCodec<{ x: number; y: number }>(simpleSchema());
    const bytes = new TextEncoder().encode('{"__v": 1, "x": 1, "y": 2}');
    const decoded = codec.decode(bytes);
    expect(decoded).toEqual({ x: 1, y: 2 });
  });
});

describe("complex types", () => {
  it("handles nested objects", () => {
    const s = defineSchema("Config", {
      version: 1,
      fields: [
        { name: "db", type: "object" },
        { name: "cache", type: "object" },
      ],
    });
    const codec = createJsonCodec<{
      db: { host: string; port: number };
      cache: { ttl: number };
    }>(s);

    const original = {
      db: { host: "localhost", port: 5432 },
      cache: { ttl: 300 },
    };
    const decoded = codec.decode(codec.encode(original));
    expect(decoded).toEqual(original);
  });

  it("handles arrays", () => {
    const s = defineSchema("Tags", {
      version: 1,
      fields: [{ name: "items", type: "array" }],
    });
    const codec = createJsonCodec<{ items: string[] }>(s);
    const original = { items: ["a", "b", "c"] };
    const decoded = codec.decode(codec.encode(original));
    expect(decoded).toEqual(original);
  });
});

describe("future version rejection", () => {
  it("decodeAny throws for data from a future version", () => {
    const codec = createJsonCodec<{ name: string }>(
      defineSchema("Foo", {
        version: 2,
        fields: [{ name: "name", type: "string" }],
      })
    );
    const futureData = JSON.stringify({ __v: 5, name: "Alice" });
    expect(() => codec.decodeAny(futureData)).toThrow(/v5.*v2/);
  });

  it("decodeAny passes through current version unchanged", () => {
    const codec = createJsonCodec<{ name: string }>(
      defineSchema("Foo", {
        version: 2,
        fields: [{ name: "name", type: "string" }],
      })
    );
    const currentData = JSON.stringify({ __v: 2, name: "Bob" });
    expect(codec.decodeAny(currentData)).toEqual({ name: "Bob" });
  });
});

describe("migration input", () => {
  const codec = createJsonCodec<{ known: string; addedInV2: number }>(
    defineSchema("Extra", {
      version: 2,
      fields: [
        { name: "known", type: "string" },
        { name: "addedInV2", type: "number", since: 2, defaultValue: 0 },
      ],
    })
  );

  it("reads data without __v as version 1", () => {
    expect(codec.decodeAny('{"known":"hello"}')).toEqual({ known: "hello", addedInV2: 0 });
  });

  it("keeps fields the schema doesn't declare", () => {
    expect(codec.decodeAny('{"known":"hello","unknownField":"mystery"}')).toEqual({
      known: "hello",
      addedInV2: 0,
      unknownField: "mystery",
    });
  });
});

describe("values JSON can't represent", () => {
  const codec = createJsonCodec<{ value: number }>(
    defineSchema("N", { version: 1, fields: [{ name: "value", type: "number" }] })
  );

  it.each([NaN, Infinity, -Infinity])("decodes %s as null", (value) => {
    expect(codec.decode(codec.encode({ value })).value).toBeNull();
  });

  it("decodes -0 as 0", () => {
    expect(Object.is(codec.decode(codec.encode({ value: -0 })).value, 0)).toBe(true);
  });
});

describe("hostile and malformed input", () => {
  const codec = createJsonCodec<{ data: string }>(
    defineSchema("T", { version: 1, fields: [{ name: "data", type: "string" }] })
  );

  it("does not let a __proto__ key change any prototype", () => {
    const decoded = codec.decode('{"__v":1,"data":"safe","__proto__":{"polluted":true}}');
    expect((decoded as any).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    expect(({} as any).polluted).toBeUndefined();
  });

  it("does not let a __proto__ key change any prototype during migration", () => {
    const migrating = createJsonCodec<{ b: string }>(
      defineSchema("T", {
        version: 2,
        fields: [{ name: "b", type: "string", renamed: { version: 2, oldName: "a" } }],
      })
    );
    const decoded = migrating.decodeAny('{"a":"x","__proto__":{"polluted":true}}');
    expect(decoded.b).toBe("x");
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    expect(({} as any).polluted).toBeUndefined();
  });

  it("does not let a constructor key reach Object.prototype", () => {
    const decoded = codec.decode('{"__v":1,"data":"x","constructor":{"prototype":{"evil":true}}}');
    expect(decoded.data).toBe("x");
    expect(({} as any).evil).toBeUndefined();
  });

  it.each(["", "{incomplete", '{"__v":1,"data":"x"}extra'])("rejects %j", (input) => {
    expect(() => codec.decode(input)).toThrow(SyntaxError);
  });

  it("names the field that holds a malformed bigint", () => {
    const big = createJsonCodec<{ total: bigint }>(
      defineSchema("B", { version: 1, fields: [{ name: "total", type: "bigint" }] })
    );
    expect(() => big.decode('{"__v":1,"total":"abc"}')).toThrow(
      'Field "total": invalid bigint string "abc"'
    );
  });
});
