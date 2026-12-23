/**
 * Migrations over whole version histories: records written at every version
 * must read back with each field's value followed through renames, removals,
 * additions and reused names.
 */
import { describe, expect, it } from "vitest";
import { createJsonCodec } from "../src/json-codec.js";
import { defineSchema, generateMigrations, validateSchema } from "../src/schema.js";
import type { FieldMeta } from "../src/types.js";

const text = (name: string, meta: Omit<FieldMeta, "name" | "type"> = {}): FieldMeta => ({
  name,
  type: "string",
  ...meta,
});

function migrateV1(fields: FieldMeta[], data: Record<string, unknown>): unknown {
  const schema = defineSchema("T", { version: 2, fields });
  expect(validateSchema(schema)).toEqual([]);
  return createJsonCodec(schema).decodeAny(JSON.stringify({ __v: 1, ...data }));
}

describe("a name the previous version used", () => {
  it.each([["removed entry first"], ["added entry first"]])(
    "replaces a removed field with a new one (%s)",
    (order) => {
      const removed: FieldMeta = { name: "status", type: "number", removed: 2 };
      const added = text("status", { since: 2, defaultValue: "new" });
      const fields = order === "removed entry first" ? [removed, added] : [added, removed];
      expect(migrateV1(fields, { status: 3 })).toEqual({ status: "new" });
    }
  );

  it("swaps two fields", () => {
    const fields = [
      text("a", { renamed: { version: 2, oldName: "b" } }),
      text("b", { renamed: { version: 2, oldName: "a" } }),
    ];
    expect(migrateV1(fields, { a: "A", b: "B" })).toEqual({ a: "B", b: "A" });
  });

  it("shifts names along whatever the field order", () => {
    const b = text("b", { renamed: { version: 2, oldName: "a" } });
    const c = text("c", { renamed: { version: 2, oldName: "b" } });
    for (const fields of [
      [b, c],
      [c, b],
    ]) {
      expect(migrateV1(fields, { a: "A", b: "B" })).toEqual({ b: "A", c: "B" });
    }
  });

  it("renames onto a removed field's name", () => {
    const fields = [
      text("id", { removed: 2 }),
      text("id", { renamed: { version: 2, oldName: "uid" } }),
    ];
    expect(migrateV1(fields, { id: "1", uid: "U" })).toEqual({ id: "U" });
  });

  it("gives a new field its default when a rename freed its name", () => {
    const fields = [
      text("b", { renamed: { version: 2, oldName: "a" } }),
      text("a", { since: 2, defaultValue: "new" }),
    ];
    expect(migrateV1(fields, { a: "A" })).toEqual({ a: "new", b: "A" });
  });
});

describe("a field added after version 1 and renamed later", () => {
  const renamed = (name: string, oldName: string, meta: Partial<FieldMeta> = {}) =>
    text(name, { renamed: { version: 3, oldName }, ...meta });
  const added = { since: 2, defaultValue: "D" };

  it.each<[string, FieldMeta[], Record<string, unknown>, Record<string, unknown>]>([
    [
      "onto a removed name",
      [text("c", { removed: 3 }), renamed("c", "b", added)],
      { c: "old" },
      { c: "D" },
    ],
    ["in a swap", [renamed("b", "a"), renamed("a", "b", added)], { a: "A" }, { b: "A", a: "D" }],
    ["in a shift", [renamed("d", "c"), renamed("c", "b", added)], { c: "C" }, { d: "C", c: "D" }],
    [
      "beside an absent field",
      [renamed("n", "o", added), renamed("m", "n", { optional: true })],
      {},
      { n: "D" },
    ],
  ])("gets its default under its old name first, %s", (_, fields, data, expected) => {
    const schema = defineSchema("T", { version: 3, fields });
    expect(validateSchema(schema)).toEqual([]);
    expect(createJsonCodec(schema).decodeAny(JSON.stringify(data))).toEqual(expected);
  });
});

describe("untagged data that already has the current names", () => {
  const nickname = text("nickname", {
    since: 2,
    defaultValue: "D",
    renamed: { version: 3, oldName: "nick" },
  });
  const decode = (fields: FieldMeta[], data: object) => {
    const schema = defineSchema("T", { version: 3, fields });
    expect(validateSchema(schema)).toEqual([]);
    return createJsonCodec(schema).decodeAny(JSON.stringify(data));
  };

  it("keeps the value of a field renamed after it was added", () => {
    expect(decode([nickname], { nickname: "Al" })).toEqual({ nickname: "Al" });
  });

  it("does not mistake another field's value for it", () => {
    const earlier = text("nickname", { removed: 3 });
    expect(decode([earlier, nickname], { nickname: "old" })).toEqual({ nickname: "D" });
  });
});

it("does not bring back a field whose rename comes after its removal", () => {
  const schema = defineSchema("T", {
    version: 4,
    fields: [
      text("b", {
        since: 2,
        defaultValue: "D",
        removed: 3,
        renamed: { version: 4, oldName: "a" },
      }),
    ],
  });
  // A codec refuses this schema, so run its steps.
  const steps = generateMigrations(schema).migrations;
  expect(steps.reduce((value, step) => step.migrate(value), {})).toEqual({});
});

it("drops a field renamed and removed in the same version", () => {
  const schema = defineSchema("T", {
    version: 2,
    fields: [text("b", { renamed: { version: 2, oldName: "a" }, removed: 2 })],
  });
  expect(generateMigrations(schema).migrations[0].migrate({ a: "A" })).toEqual({});
});

it("gives an added field its default when Object.prototype has its name", () => {
  const out = migrateV1([text("constructor", { since: 2, defaultValue: "d" })], {});
  expect(Object.entries(out as object)).toEqual([["constructor", "d"]]);
});

/** Deterministic pseudo-random numbers in [0, 1). */
function random(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

it("agrees with a model on 2,000 random histories", () => {
  const next = random(1);
  const upTo = (n: number) => Math.floor(next() * (n + 1));
  const pick = <T>(items: readonly T[]): T => items[upTo(items.length - 1)];
  const names = ["a", "b", "c", "d", "e"];

  for (let round = 0; round < 2000; round++) {
    const version = 2 + upTo(3);
    let live = [
      { id: 0, name: "a" },
      { id: 1, name: "b" },
    ];
    let nextId = 2;
    const liveAt = [live];
    const entries: { id: number; field: FieldMeta }[] = live.map((f) => ({
      id: f.id,
      field: text(f.name),
    }));

    for (let v = 2; v <= version; v++) {
      live = live.slice();
      const touched = new Set<number>();
      const endEntry = (id: number) => {
        const at = entries.findLastIndex((e) => e.id === id);
        entries[at] = { id, field: { ...entries[at].field, removed: v } };
      };
      const rename = (field: { id: number; name: string }, name: string) => {
        touched.add(field.id);
        live = live.map((f) => (f === field ? { ...f, name } : f));
        const renamed = { version: v, oldName: field.name };
        const at = entries.findLastIndex((e) => e.id === field.id);
        // One entry holds one rename, so a second rename needs a new entry.
        if (!entries[at].field.renamed && next() < 0.7) {
          entries[at] = { id: field.id, field: { ...entries[at].field, name, renamed } };
        } else {
          endEntry(field.id);
          entries.push({
            id: field.id,
            field: text(name, { since: v, defaultValue: "lost", renamed }),
          });
        }
      };
      for (let ops = upTo(3); ops > 0; ops--) {
        const op = pick(["add", "remove", "rename", "swap"]);
        const free = names.filter((name) => !live.some((f) => f.name === name));
        const target = live.length > 0 ? pick(live) : undefined;
        if (op === "add" && free.length > 0) {
          const added = { id: nextId++, name: pick(free) };
          live.push(added);
          touched.add(added.id);
          entries.push({
            id: added.id,
            field: text(added.name, { since: v, defaultValue: `default ${added.id}` }),
          });
        } else if (op === "remove" && target && !touched.has(target.id)) {
          touched.add(target.id);
          live = live.filter((f) => f !== target);
          endEntry(target.id);
        } else if (op === "rename" && target && !touched.has(target.id) && free.length > 0) {
          rename(target, pick(free));
        } else if (op === "swap") {
          const other = live.find((f) => f !== target && !touched.has(f.id));
          if (!target || !other || touched.has(target.id)) continue;
          const [first, second] = [target.name, other.name];
          rename(target, second);
          rename(other, first);
        }
      }
      liveAt.push(live);
    }

    const fields = entries.map((e) => e.field);
    const schema = defineSchema("T", { version, fields });
    expect(validateSchema(schema), JSON.stringify(fields)).toEqual([]);
    const codec = createJsonCodec(schema);
    for (let v = 1; v <= version; v++) {
      const written = liveAt[v - 1];
      const data = Object.fromEntries(written.map((f) => [f.name, `value ${f.id}`]));
      const expected = Object.fromEntries(
        live.map((f) => [
          f.name,
          written.some((w) => w.id === f.id) ? `value ${f.id}` : `default ${f.id}`,
        ])
      );
      expect(
        codec.decodeAny(JSON.stringify({ __v: v, ...data })),
        `round ${round}, data v${v}, fields ${JSON.stringify(fields)}`
      ).toEqual(expected);
    }
  }
});
