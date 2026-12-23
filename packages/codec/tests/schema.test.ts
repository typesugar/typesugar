import { describe, expect, it } from "vitest";
import {
  defineSchema,
  fieldsAtVersion,
  generateMigrations,
  validateSchema,
} from "../src/schema.js";
import type { FieldMeta } from "../src/types.js";

describe("defineSchema", () => {
  it("creates a schema with defaults", () => {
    const s = defineSchema("Foo", {
      version: 1,
      fields: [{ name: "a", type: "string" }],
    });
    expect(s.name).toBe("Foo");
    expect(s.version).toBe(1);
    expect(s.format).toBe("json");
    expect(s.fields).toHaveLength(1);
  });

  it("respects explicit format", () => {
    const s = defineSchema("Foo", {
      version: 1,
      format: "binary",
      fields: [],
    });
    expect(s.format).toBe("binary");
  });
});

describe("validateSchema", () => {
  it("passes for a valid v1 schema", () => {
    const s = defineSchema("User", {
      version: 1,
      fields: [
        { name: "name", type: "string" },
        { name: "age", type: "number" },
      ],
    });
    expect(validateSchema(s)).toEqual([]);
  });

  it("errors when @since exceeds current version", () => {
    const s = defineSchema("User", {
      version: 2,
      fields: [{ name: "future", type: "string", since: 5, defaultValue: "" }],
    });
    const errors = validateSchema(s);
    expect(errors).toHaveLength(1);
    expect(errors[0].field).toBe("future");
    expect(errors[0].message).toContain("exceeds current schema version");
  });

  it("errors when @since is less than 1", () => {
    const s = defineSchema("User", {
      version: 1,
      fields: [{ name: "bad", type: "string", since: 0 }],
    });
    const errors = validateSchema(s);
    expect(errors.some((e) => e.message.includes(">= 1"))).toBe(true);
  });

  it("errors when @removed exceeds current version", () => {
    const s = defineSchema("User", {
      version: 2,
      fields: [{ name: "old", type: "string", removed: 5 }],
    });
    const errors = validateSchema(s);
    expect(errors.some((e) => e.message.includes("exceeds current"))).toBe(true);
  });

  it("errors when @removed <= @since", () => {
    const s = defineSchema("User", {
      version: 5,
      fields: [{ name: "bad", type: "string", since: 3, removed: 3, defaultValue: "" }],
    });
    const errors = validateSchema(s);
    expect(errors.some((e) => e.message.includes("must be greater"))).toBe(true);
  });

  it("errors when non-optional field added after v1 lacks defaultValue", () => {
    const s = defineSchema("User", {
      version: 3,
      fields: [
        { name: "name", type: "string" },
        { name: "email", type: "string", since: 2 },
      ],
    });
    const errors = validateSchema(s);
    expect(errors).toHaveLength(1);
    expect(errors[0].field).toBe("email");
    expect(errors[0].message).toContain("@defaultValue");
  });

  it("accepts optional field added after v1 without defaultValue", () => {
    const s = defineSchema("User", {
      version: 2,
      fields: [
        { name: "name", type: "string" },
        { name: "avatar", type: "string", since: 2, optional: true },
      ],
    });
    expect(validateSchema(s)).toEqual([]);
  });

  it("accepts field added after v1 with defaultValue", () => {
    const s = defineSchema("User", {
      version: 2,
      fields: [
        { name: "name", type: "string" },
        { name: "email", type: "string", since: 2, defaultValue: "" },
      ],
    });
    expect(validateSchema(s)).toEqual([]);
  });

  it("errors when @renamed version exceeds current version", () => {
    const s = defineSchema("User", {
      version: 2,
      fields: [
        {
          name: "displayName",
          type: "string",
          renamed: { version: 5, oldName: "name" },
        },
      ],
    });
    const errors = validateSchema(s);
    expect(errors.some((e) => e.message.includes("exceeds current"))).toBe(true);
  });
});

describe("validateSchema: versions, types and names", () => {
  const messages = (version: number, fields: FieldMeta[], format?: "json" | "binary") =>
    validateSchema(defineSchema("T", { version, fields, format })).map((e) => e.message);
  const a: FieldMeta = { name: "a", type: "string" };

  it.each([0, -1, 2.5, NaN])("refuses schema version %s", (version) => {
    expect(messages(version, [])).toEqual([
      `schema version must be an integer >= 1, got ${version}`,
    ]);
  });

  it("refuses versions at which nothing would happen", () => {
    expect(messages(3, [{ ...a, since: 1.5, defaultValue: "" }])[0]).toContain("got 1.5");
    expect(messages(3, [{ ...a, removed: 2.5 }])[0]).toContain("got 2.5");
    expect(messages(3, [{ ...a, removed: 1 }])[0]).toContain("must be greater than @since(1)");
    expect(messages(3, [{ ...a, renamed: { version: 1, oldName: "b" } }])[0]).toContain("got 1");
  });

  it("refuses a rename outside the versions that have the field", () => {
    const b = { name: "b", type: "string", defaultValue: "" };
    expect(
      messages(3, [{ ...b, since: 3, renamed: { version: 2, oldName: "a" } }]).join()
    ).toContain("@renamed version 2 is before @since(3)");
    expect(
      messages(3, [{ ...b, removed: 2, renamed: { version: 3, oldName: "a" } }]).join()
    ).toContain("@renamed version 3 is not before @removed(2)");
    expect(
      messages(2, [{ ...b, removed: 2, renamed: { version: 2, oldName: "a" } }]).join()
    ).toContain("@renamed version 2 is not before @removed(2)");
    expect(messages(2, [{ ...b, renamed: { version: 2, oldName: "__v" } }])).toEqual([
      'old name "__v" is reserved for the JSON codec\'s version tag',
    ]);
  });

  it("wants a default for a field that starts as a rename of nothing", () => {
    const b = { name: "b", type: "string", since: 2, renamed: { version: 2, oldName: "gohst" } };
    const ghost = { name: "ghost", type: "string", removed: 2 };
    expect(messages(2, [ghost, b])).toEqual([
      "Non-optional field added after v1 must have a @defaultValue",
    ]);
    expect(messages(2, [ghost, { ...b, renamed: { version: 2, oldName: "ghost" } }])).toEqual([]);
  });

  it("refuses a date or bigint default of another type", () => {
    const at = (type: string, defaultValue: unknown) =>
      messages(2, [{ name: "v", type, since: 2, defaultValue }]);
    for (const bad of [0, "2020-01-01", new Date(NaN)]) {
      expect(at("date", bad)).toEqual(['@defaultValue of a "date" field must be a valid Date']);
    }
    for (const bad of [0, "0"]) {
      expect(at("bigint", bad)).toEqual(['@defaultValue of a "bigint" field must be a bigint']);
    }
    expect([at("date", new Date(0)), at("bigint", 0n), at("date", null)]).toEqual([[], [], []]);
  });

  it("refuses an unknown type, and a layout type outside a binary schema", () => {
    expect(messages(1, [{ name: "a", type: "strnig" }])).toEqual(['unknown field type "strnig"']);
    expect(messages(1, [{ name: "a", type: "uint8" }])).toEqual(['unknown field type "uint8"']);
    expect(messages(1, [{ name: "a", type: "uint8" }], "binary")).toEqual([]);
  });

  it("refuses a field that assignment would set as the prototype", () => {
    expect(messages(1, [{ name: "__proto__", type: "object" }])).toEqual([
      'a field can\'t be named "__proto__"',
    ]);
  });

  it("refuses two fields with one name at one version", () => {
    expect(messages(1, [a, a])).toEqual(['two fields are named "a" at version 1']);
    expect(
      messages(3, [
        { ...a, removed: 3 },
        { ...a, since: 2, defaultValue: "" },
      ])
    ).toEqual(['two fields are named "a" at version 2']);
    expect(
      messages(2, [a, { name: "b", type: "string", renamed: { version: 2, oldName: "a" } }])
    ).toEqual(['two fields are named "a" at version 1']);
  });

  it("refuses a rename whose old field stays", () => {
    const b = { name: "b", type: "string", since: 2, renamed: { version: 2, oldName: "a" } };
    expect(messages(2, [a, b])).toHaveLength(1);
    expect(messages(2, [a, b])[0]).toContain('the field "a" is not removed then');
    expect(messages(2, [{ ...a, removed: 2 }, b])).toEqual([]);
  });

  it("accepts a name used again, swapped, or listed as removed by its rename", () => {
    const renamed = (name: string, oldName: string): FieldMeta => ({
      name,
      type: "string",
      renamed: { version: 2, oldName },
    });
    expect(
      messages(2, [
        { ...a, removed: 2 },
        { ...a, since: 2, defaultValue: "" },
      ])
    ).toEqual([]);
    expect(messages(2, [renamed("a", "b"), renamed("b", "a")])).toEqual([]);
    expect(messages(2, [{ ...a, removed: 2 }, renamed("b", "a")])).toEqual([]);
    expect(messages(2, [renamed("b", "a"), { ...a, since: 2, defaultValue: "" }])).toEqual([]);
  });
});

describe("fieldsAtVersion", () => {
  const fields: FieldMeta[] = [
    { name: "name", type: "string" },
    { name: "email", type: "string", since: 2, defaultValue: "" },
    { name: "avatar", type: "string", since: 3, optional: true },
    { name: "legacy", type: "string", removed: 2 },
  ];
  const s = defineSchema("User", { version: 3, fields });

  it("returns v1 fields", () => {
    const v1 = fieldsAtVersion(s, 1);
    const names = v1.map((f) => f.name);
    expect(names).toEqual(["name", "legacy"]);
  });

  it("returns v2 fields", () => {
    const v2 = fieldsAtVersion(s, 2);
    const names = v2.map((f) => f.name);
    expect(names).toEqual(["name", "email"]);
  });

  it("returns v3 fields", () => {
    const v3 = fieldsAtVersion(s, 3);
    const names = v3.map((f) => f.name);
    expect(names).toEqual(["name", "email", "avatar"]);
  });
});

describe("fieldsAtVersion with renames and boundaries", () => {
  it("gives a renamed field its old name before the rename", () => {
    const s = defineSchema("User", {
      version: 3,
      fields: [
        { name: "displayName", type: "string", renamed: { version: 2, oldName: "name" } },
        { name: "id", type: "number" },
      ],
    });
    expect(fieldsAtVersion(s, 1).map((f) => f.name)).toEqual(["name", "id"]);
    expect(fieldsAtVersion(s, 2).map((f) => f.name)).toEqual(["displayName", "id"]);
  });

  it("lists the old name once when it also has its own removed entry", () => {
    const s = defineSchema("User", {
      version: 2,
      fields: [
        { name: "name", type: "string", removed: 2 },
        { name: "displayName", type: "string", renamed: { version: 2, oldName: "name" } },
      ],
    });
    expect(fieldsAtVersion(s, 1).map((f) => f.name)).toEqual(["name"]);
    expect(fieldsAtVersion(s, 2).map((f) => f.name)).toEqual(["displayName"]);
  });

  it("lists a name that is removed later than it is first used", () => {
    const s = defineSchema("T", {
      version: 4,
      fields: [
        { name: "a", type: "string", since: 3, removed: 4, defaultValue: "" },
        { name: "b", type: "string", renamed: { version: 4, oldName: "a" } },
      ],
    });
    expect(fieldsAtVersion(s, 1).map((f) => f.name)).toEqual(["a"]);
  });

  it("keeps the declared name for a rename the schema has not reached", () => {
    const s = defineSchema("T", {
      version: 1,
      fields: [{ name: "email", type: "string", renamed: { version: 2, oldName: "mail" } }],
    });
    expect(fieldsAtVersion(s, 1).map((f) => f.name)).toEqual(["email"]);
  });

  it("includes a field only from since up to removed", () => {
    const s = defineSchema("Ephemeral", {
      version: 5,
      fields: [{ name: "shortLived", type: "string", since: 2, removed: 4, defaultValue: "" }],
    });
    expect([0, 1, 2, 3, 4, 5].map((v) => fieldsAtVersion(s, v).length)).toEqual([0, 0, 1, 1, 0, 0]);
  });

  it("has no fields at version 0", () => {
    const s = defineSchema("T", { version: 2, fields: [{ name: "field", type: "string" }] });
    expect(fieldsAtVersion(s, 0)).toEqual([]);
  });
});

describe("generateMigrations", () => {
  it("generates correct number of migration steps", () => {
    const s = defineSchema("User", {
      version: 3,
      fields: [
        { name: "name", type: "string" },
        { name: "email", type: "string", since: 2, defaultValue: "" },
        { name: "avatar", type: "string", since: 3, optional: true },
      ],
    });
    const history = generateMigrations(s);
    expect(history.versions).toEqual([1, 2, 3]);
    expect(history.migrations).toHaveLength(2);
    expect(history.migrations[0].from).toBe(1);
    expect(history.migrations[0].to).toBe(2);
    expect(history.migrations[1].from).toBe(2);
    expect(history.migrations[1].to).toBe(3);
  });

  it("adds fields with defaults during migration", () => {
    const s = defineSchema("User", {
      version: 2,
      fields: [
        { name: "name", type: "string" },
        { name: "email", type: "string", since: 2, defaultValue: "unknown" },
      ],
    });
    const history = generateMigrations(s);
    const result = history.migrations[0].migrate({ name: "Alice" });
    expect(result).toEqual({ name: "Alice", email: "unknown" });
  });

  it("removes fields during migration", () => {
    const s = defineSchema("User", {
      version: 2,
      fields: [
        { name: "name", type: "string" },
        { name: "legacy", type: "string", removed: 2 },
      ],
    });
    const history = generateMigrations(s);
    const result = history.migrations[0].migrate({
      name: "Alice",
      legacy: "old",
    });
    expect(result).toEqual({ name: "Alice" });
  });

  it("renames fields during migration", () => {
    const s = defineSchema("User", {
      version: 2,
      fields: [
        {
          name: "displayName",
          type: "string",
          renamed: { version: 2, oldName: "name" },
        },
      ],
    });
    const history = generateMigrations(s);
    const result = history.migrations[0].migrate({ name: "Alice" });
    expect(result).toEqual({ displayName: "Alice" });
  });

  it("follows a renamed field to its removal", () => {
    const s = defineSchema("RenameRemove", {
      version: 4,
      fields: [
        { name: "id", type: "number" },
        {
          name: "newName",
          type: "string",
          since: 2,
          renamed: { version: 2, oldName: "oldName" },
          removed: 4,
        },
      ],
    });
    let record: Record<string, unknown> = { id: 1, oldName: "value" };
    const seen = generateMigrations(s).migrations.map(({ migrate }) => (record = migrate(record)));
    expect(seen).toEqual([{ id: 1, newName: "value" }, { id: 1, newName: "value" }, { id: 1 }]);
  });

  it("renames several fields in one version", () => {
    const s = defineSchema("MultiRename", {
      version: 2,
      fields: [
        { name: "firstName", type: "string", renamed: { version: 2, oldName: "fname" } },
        { name: "lastName", type: "string", renamed: { version: 2, oldName: "lname" } },
      ],
    });
    expect(generateMigrations(s).migrations[0].migrate({ fname: "John", lname: "Doe" })).toEqual({
      firstName: "John",
      lastName: "Doe",
    });
  });

  it("handles multi-step migration", () => {
    const s = defineSchema("Config", {
      version: 3,
      fields: [
        { name: "host", type: "string" },
        { name: "port", type: "number", since: 2, defaultValue: 8080 },
        { name: "secure", type: "boolean", since: 3, defaultValue: false },
        { name: "debug", type: "boolean", removed: 3 },
      ],
    });
    const history = generateMigrations(s);

    let record: Record<string, unknown> = { host: "localhost", debug: true };
    for (const step of history.migrations) {
      record = step.migrate(record);
    }

    expect(record).toEqual({
      host: "localhost",
      port: 8080,
      secure: false,
    });
  });
});
