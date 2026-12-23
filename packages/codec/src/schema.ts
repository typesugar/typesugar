import type {
  FieldMeta,
  Migration,
  Schema,
  SchemaValidationError,
  VersionHistory,
} from "./types.js";

/** Define a schema programmatically. */
export function defineSchema(
  name: string,
  options: {
    version: number;
    format?: "json" | "binary";
    fields: FieldMeta[];
  }
): Schema {
  return {
    name,
    version: options.version,
    format: options.format ?? "json",
    fields: options.fields,
  };
}

/** Field `type`s a schema can use, whatever its format. */
const FIELD_TYPES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "boolean",
  "bigint",
  "date",
  "array",
  "object",
  "unknown",
]);

/** Layout types, which a binary schema's fields can also use. */
const BINARY_FIELD_TYPES: ReadonlySet<string> = new Set([
  "uint8",
  "uint16",
  "uint32",
  "int8",
  "int16",
  "int32",
  "float32",
  "float64",
  "bytes",
]);

/** The key of the version tag in JSON data. */
export const VERSION_KEY = "__v";

/** Whether a value is a `Date`, of any realm, that holds a time. */
export function isValidDate(value: unknown): value is Date {
  return (
    Object.prototype.toString.call(value) === "[object Date]" &&
    !Number.isNaN((value as Date).getTime())
  );
}

const isVersion = (n: number): boolean => Number.isInteger(n) && n >= 1;

/**
 * Validate schema evolution rules, returning all detected errors. An error
 * about the schema as a whole has the schema's name as its `field`.
 */
export function validateSchema(schema: Schema): SchemaValidationError[] {
  const errors: SchemaValidationError[] = [];
  if (!isVersion(schema.version)) {
    errors.push({
      field: schema.name,
      message: `schema version must be an integer >= 1, got ${schema.version}`,
      version: schema.version,
    });
  }

  for (const field of schema.fields) {
    const { since, removed, renamed } = field;
    const report = (message: string, version?: number) =>
      errors.push({ field: field.name, message, ...(version === undefined ? {} : { version }) });

    if (since !== undefined) {
      if (since > schema.version) {
        report(`@since(${since}) exceeds current schema version ${schema.version}`, since);
      }
      if (!isVersion(since)) {
        report(`@since version must be >= 1 and an integer, got ${since}`, since);
      }
    }

    const addedVersion = since ?? 1;
    if (removed !== undefined) {
      if (removed > schema.version) {
        report(`@removed(${removed}) exceeds current schema version ${schema.version}`, removed);
      }
      if (!Number.isInteger(removed)) {
        report(`@removed version must be an integer, got ${removed}`, removed);
      }
      if (removed <= addedVersion) {
        report(`@removed(${removed}) must be greater than @since(${addedVersion})`, removed);
      }
    }

    if (renamed !== undefined) {
      if (renamed.version > schema.version) {
        report(
          `@renamed version ${renamed.version} exceeds current schema version ${schema.version}`,
          renamed.version
        );
      }
      if (!Number.isInteger(renamed.version) || renamed.version < 2) {
        report(`@renamed version must be an integer >= 2, got ${renamed.version}`, renamed.version);
      }
      if (since !== undefined && renamed.version < since) {
        report(`@renamed version ${renamed.version} is before @since(${since})`, renamed.version);
      }
      if (removed !== undefined && renamed.version >= removed) {
        report(
          `@renamed version ${renamed.version} is not before @removed(${removed})`,
          renamed.version
        );
      }
      if (renamed.oldName === VERSION_KEY) {
        report(`old name "${VERSION_KEY}" is reserved for the JSON codec's version tag`);
      }
    }

    // A field that starts as a rename takes its value from the old field.
    const startsAsRename =
      renamed !== undefined &&
      renamed.version === since &&
      fieldsAtVersion(schema, since - 1).some((f) => f.name === renamed.oldName);
    if (
      addedVersion > 1 &&
      !field.optional &&
      field.defaultValue === undefined &&
      !startsAsRename
    ) {
      report(`Non-optional field added after v1 must have a @defaultValue`, addedVersion);
    }

    if (
      !FIELD_TYPES.has(field.type) &&
      !(schema.format === "binary" && BINARY_FIELD_TYPES.has(field.type))
    ) {
      report(`unknown field type "${field.type}"`);
    }
    const { defaultValue } = field;
    if (defaultValue !== undefined && defaultValue !== null) {
      if (field.type === "date" && !isValidDate(defaultValue)) {
        report(`@defaultValue of a "date" field must be a valid Date`);
      }
      if (field.type === "bigint" && typeof defaultValue !== "bigint") {
        report(`@defaultValue of a "bigint" field must be a bigint`);
      }
    }
    if (field.name === "__proto__") report(`a field can't be named "__proto__"`);
    if (field.name === VERSION_KEY) {
      report(`field name "${VERSION_KEY}" is reserved for the JSON codec's version tag`);
    }
  }

  return [...errors, ...nameConflicts(schema)];
}

/** Throw, listing every violation, when a schema breaks an evolution rule. */
export function assertValidSchema(schema: Schema): void {
  const errors = validateSchema(schema);
  if (errors.length === 0) return;
  const messages = errors.map((e) => `  ${e.field}: ${e.message}`);
  throw new Error(`Schema "${schema.name}" validation failed:\n${messages.join("\n")}`);
}

/** Versions `[from, to)` during which one field has one name. */
interface NameSpan {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly field: FieldMeta;
}

/** Names that two fields hold at once, and renames that take a name still in use. */
function nameConflicts(schema: Schema): SchemaValidationError[] {
  const errors: SchemaValidationError[] = [];
  const spans = schema.fields.flatMap((f) => nameSpans(schema, f));

  const byName = new Map<string, NameSpan[]>();
  for (const span of spans) {
    const earlier = byName.get(span.name) ?? [];
    const clash = earlier.find((s) => s.from < span.to && span.from < s.to);
    if (clash) {
      const version = Math.max(clash.from, span.from);
      errors.push({
        field: span.field.name,
        message: `two fields are named "${span.name}" at version ${version}`,
        version,
      });
    }
    byName.set(span.name, [...earlier, span]);
  }

  for (const field of schema.fields) {
    if (!field.renamed) continue;
    const { version, oldName } = field.renamed;
    const stillUsed = (byName.get(oldName) ?? []).some(
      (s) => s.field !== field && s.from < version && s.to > version
    );
    // Without a `since`, the field's own old name already clashes above.
    if (stillUsed && (field.since ?? 1) >= version) {
      errors.push({
        field: field.name,
        message:
          `renamed from "${oldName}" at version ${version}, but the field "${oldName}" is not ` +
          `removed then (give it @removed(${version}), or list only the renamed field)`,
        version,
      });
    }
  }
  return errors;
}

/** The names a field has over the schema's versions. */
function nameSpans(schema: Schema, field: FieldMeta): NameSpan[] {
  const from = field.since ?? 1;
  const to = field.removed ?? Infinity;
  if (!field.renamed) return [{ name: field.name, from, to, field }];
  const { version, oldName } = field.renamed;
  const spans: NameSpan[] = [];
  if (from < version && !isListedAsRemoved(schema, field, from)) {
    spans.push({ name: oldName, from, to: Math.min(version, to), field });
  }
  if (to > version) spans.push({ name: field.name, from: Math.max(from, version), to, field });
  return spans;
}

/**
 * Whether the schema also lists a renamed field's old name as a field of its
 * own, active at `version` and removed by the rename.
 */
function isListedAsRemoved(schema: Schema, field: FieldMeta, version: number): boolean {
  const { version: renamedAt, oldName } = field.renamed!;
  return schema.fields.some(
    (other) =>
      other.name === oldName && other.removed === renamedAt && version >= (other.since ?? 1)
  );
}

/**
 * Return the fields that are active at a given schema version, under the names
 * they had then: before its rename, a field has its old name.
 */
export function fieldsAtVersion(schema: Schema, version: number): FieldMeta[] {
  const fields: FieldMeta[] = [];
  for (const f of schema.fields) {
    if (version < (f.since ?? 1)) continue;
    if (f.removed !== undefined && version >= f.removed) continue;
    const name = nameAtVersion(schema, f, version);
    if (name === f.name) {
      fields.push(f);
      continue;
    }
    if (!isListedAsRemoved(schema, f, version)) fields.push({ ...f, name });
  }
  return fields;
}

/**
 * A field's name at a version. A rename later than the schema's version, or
 * than the field's removal, never happens.
 */
function nameAtVersion(schema: Schema, field: FieldMeta, version: number): string {
  const { renamed, removed } = field;
  return renamed &&
    version < renamed.version &&
    renamed.version <= schema.version &&
    (removed === undefined || renamed.version <= removed)
    ? renamed.oldName
    : field.name;
}

/**
 * Whether a field added at `version` and renamed later can already be in the
 * data under its final name: no other field has that name before the rename.
 */
function mayHaveFinalName(schema: Schema, field: FieldMeta, version: number): boolean {
  for (let v = version; nameAtVersion(schema, field, v) !== field.name; v++) {
    if (fieldsAtVersion(schema, v).some((f) => f.name === field.name)) return false;
  }
  return true;
}

/**
 * Generate the complete migration chain from version 1 to the current version.
 *
 * Each step migrates from version N to N+1 by:
 * - Dropping fields removed in N+1, and the old names of fields renamed in N+1
 * - Setting each renamed field to the value its old name had at version N
 * - Adding fields introduced in N+1 (with their default values), under the
 *   name they had then
 */
export function generateMigrations(schema: Schema): VersionHistory {
  const versions: number[] = [];
  for (let v = 1; v <= schema.version; v++) {
    versions.push(v);
  }

  const migrations: VersionHistory["migrations"][number][] = [];

  for (let from = 1; from < schema.version; from++) {
    const to = from + 1;
    const fieldsAdded = schema.fields.filter((f) => f.since === to);
    const fieldsRemoved = schema.fields.filter((f) => f.removed === to);
    const fieldsRenamed = schema.fields.filter((f) => f.renamed?.version === to);

    const migrate: Migration = (value) => {
      const result = { ...value };

      // Every old name goes before any new one is set, and renamed values are
      // read from `value`, so a step can reuse a name version N had.
      for (const f of fieldsRemoved) delete result[f.name];
      for (const f of fieldsRenamed) delete result[f.renamed!.oldName];

      for (const f of fieldsRenamed) {
        if (f.removed !== to && Object.hasOwn(value, f.renamed!.oldName)) {
          result[f.name] = value[f.renamed!.oldName];
        }
      }

      for (const f of fieldsAdded) {
        const name = nameAtVersion(schema, f, to);
        // Data without a version tag counts as v1, but can have the current names.
        const present =
          Object.hasOwn(result, name) ||
          (Object.hasOwn(result, f.name) && mayHaveFinalName(schema, f, to));
        if (!present) {
          if (f.defaultValue !== undefined) {
            result[name] = cloneDefault(f.defaultValue);
          }
          // Without a default, leave it absent: the codec reports a required one.
        }
      }

      return result;
    };

    migrations.push({ from, to, migrate });
  }

  return { versions, migrations };
}

/**
 * Bring a decoded record from `version` to the schema's current version.
 * Throws for a version newer than the schema.
 */
export function migrateToCurrent(
  schema: Schema,
  history: VersionHistory,
  record: Record<string, unknown>,
  version: number
): Record<string, unknown> {
  assertNotNewer(schema, version);
  let current = record;
  for (const step of history.migrations) {
    if (step.from >= version) current = step.migrate(current);
  }
  return current;
}

/** Throw when data was written by a newer version of the schema. */
export function assertNotNewer(schema: Schema, version: number): void {
  if (version > schema.version) {
    throw new Error(
      `Cannot decode v${version} data with a v${schema.version} codec. ` +
        `Upgrade the codec schema to v${version} or later.`
    );
  }
}

/**
 * Copy a default value so a mutable default (`[]`, `{}`) is never shared
 * between decoded records.
 */
export function cloneDefault<T>(value: T): T {
  return value === null || typeof value !== "object" ? value : structuredClone(value);
}
