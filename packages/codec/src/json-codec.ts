import type { Codec, FieldMeta, Schema } from "./types.js";
import {
  assertValidSchema,
  cloneDefault,
  fieldsAtVersion,
  generateMigrations,
  isValidDate,
  migrateToCurrent,
  VERSION_KEY,
} from "./schema.js";

/**
 * Create a JSON codec from a schema definition. Throws when the schema breaks
 * a rule `validateSchema` checks, or has the format `"binary"`.
 *
 * Encoding is type-directed by each field's `type`:
 * - `"date"`: `Date` <-> ISO-8601 string
 * - `"bigint"`: `bigint` <-> decimal string
 * - everything else: as `JSON.stringify` / `JSON.parse` produce it
 *
 * An absent optional field stays absent (it is not turned into `null`), an
 * absent field with a `defaultValue` gets a copy of it, and any other absent
 * field throws, both when encoding and when decoding. A field's type is not
 * checked, except for the text of a `"date"` or `"bigint"`.
 */
export function createJsonCodec<T>(schema: Schema): Codec<T> {
  assertValidSchema(schema);
  if (schema.format === "binary") {
    throw new Error(`Schema "${schema.name}" is binary: use createBinaryCodec`);
  }
  const history = generateMigrations(schema);
  const currentFields = fieldsAtVersion(schema, schema.version);

  return {
    schema,

    encode(value: T): string {
      return encodeJson(value as Record<string, unknown>, schema, currentFields);
    },

    decode(data: string | Uint8Array): T {
      const { version, record } = parseRecord(schema, data);
      if (version !== schema.version) {
        throw new Error(
          `Version mismatch: data is v${version}, codec expects v${schema.version}. Use decodeAny() for migration.`
        );
      }
      return reviveFields(schema, record, currentFields) as T;
    },

    decodeAny(data: string | Uint8Array): T {
      const { version, record } = parseRecord(schema, data);
      const current = migrateToCurrent(schema, history, record, version);
      return reviveFields(schema, current, currentFields) as T;
    },
  };
}

/** Parse JSON data into its version (1 when it has no tag) and its fields. */
function parseRecord(
  schema: Schema,
  data: string | Uint8Array
): { version: number; record: Record<string, unknown> } {
  const json = typeof data === "string" ? data : new TextDecoder().decode(data);
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    const kind =
      parsed === null ? "null" : Array.isArray(parsed) ? "an array" : `a ${typeof parsed}`;
    throw new Error(`Codec "${schema.name}": expected a JSON object, got ${kind}`);
  }
  const { [VERSION_KEY]: version = 1, ...record } = parsed as Record<string, unknown>;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new Error(
      `Codec "${schema.name}": "${VERSION_KEY}" must be an integer >= 1, got ${JSON.stringify(version)}`
    );
  }
  return { version, record };
}

function encodeField(field: FieldMeta, v: unknown): unknown {
  if (v === null) return null;
  if (field.type === "bigint") {
    if (typeof v === "bigint") return v.toString();
    throw new TypeError(`Field "${field.name}": expected a bigint, got a ${typeof v}`);
  }
  if (field.type === "date") {
    if (isValidDate(v)) return v.toISOString();
    throw new TypeError(`Field "${field.name}": expected a valid Date`);
  }
  return v;
}

function encodeJson(
  value: Record<string, unknown>,
  schema: Schema,
  fields: readonly FieldMeta[]
): string {
  const output: Record<string, unknown> = { [VERSION_KEY]: schema.version };

  for (const field of fields) {
    // Not `Object.hasOwn` alone: a class can provide a field through a getter.
    const inherited = field.name in Object.prototype && !Object.hasOwn(value, field.name);
    const given = inherited ? undefined : value[field.name];
    const v = given === undefined ? field.defaultValue : given;
    if (v !== undefined) output[field.name] = encodeField(field, v);
    else if (!field.optional) throw missingField(schema, field);
  }

  return JSON.stringify(output);
}

function reviveFields(
  schema: Schema,
  record: Record<string, unknown>,
  fields: readonly FieldMeta[]
): Record<string, unknown> {
  for (const field of fields) {
    if (!Object.hasOwn(record, field.name)) {
      if (field.defaultValue !== undefined) record[field.name] = cloneDefault(field.defaultValue);
      else if (!field.optional) throw missingField(schema, field);
      else continue;
    }
    const v = record[field.name];
    if (v === null) continue;
    if (field.type === "date") record[field.name] = reviveDate(field, v);
    else if (field.type === "bigint") record[field.name] = reviveBigInt(field, v);
  }
  return record;
}

/** An ISO-8601 date, alone or followed by a time. */
const ISO_DATE = /^((?:\d{4}|[+-]\d{6})-\d\d-\d\d)(?=T|$)/;

function reviveDate(field: FieldMeta, v: unknown): Date {
  // A default is a Date already.
  if (isValidDate(v)) return v;
  const day = typeof v === "string" ? ISO_DATE.exec(v)?.[1] : undefined;
  if (day !== undefined) {
    const date = new Date(v as string);
    const midnight = new Date(day);
    // `Date` rolls 31 February over to March, so read the day back.
    if (
      !Number.isNaN(date.getTime()) &&
      !Number.isNaN(midnight.getTime()) &&
      midnight.toISOString().startsWith(day)
    ) {
      return date;
    }
  }
  throw new Error(
    `Field "${field.name}": invalid date ${JSON.stringify(v)}, expected YYYY-MM-DD and an optional time`
  );
}

function reviveBigInt(field: FieldMeta, v: unknown): bigint {
  // A default is a bigint already.
  if (typeof v === "bigint") return v;
  if (typeof v === "string" && /^-?\d+$/.test(v)) return BigInt(v);
  throw new Error(
    `Field "${field.name}": invalid bigint ${JSON.stringify(v)}, expected a string of digits`
  );
}

function missingField(schema: Schema, field: FieldMeta): Error {
  return new Error(`Codec "${schema.name}": required field "${field.name}" is missing`);
}
