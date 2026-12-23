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

/** Validate schema evolution rules, returning all detected errors. */
export function validateSchema(schema: Schema): SchemaValidationError[] {
  const errors: SchemaValidationError[] = [];

  for (const field of schema.fields) {
    if (field.since !== undefined && field.since > schema.version) {
      errors.push({
        field: field.name,
        message: `@since(${field.since}) exceeds current schema version ${schema.version}`,
        version: field.since,
      });
    }

    if (field.since !== undefined && field.since < 1) {
      errors.push({
        field: field.name,
        message: `@since version must be >= 1, got ${field.since}`,
        version: field.since,
      });
    }

    if (field.removed !== undefined && field.removed > schema.version) {
      errors.push({
        field: field.name,
        message: `@removed(${field.removed}) exceeds current schema version ${schema.version}`,
        version: field.removed,
      });
    }

    if (field.removed !== undefined && field.since !== undefined && field.removed <= field.since) {
      errors.push({
        field: field.name,
        message: `@removed(${field.removed}) must be greater than @since(${field.since})`,
        version: field.removed,
      });
    }

    if (field.renamed !== undefined && field.renamed.version > schema.version) {
      errors.push({
        field: field.name,
        message: `@renamed version ${field.renamed.version} exceeds current schema version ${schema.version}`,
        version: field.renamed.version,
      });
    }

    const addedVersion = field.since ?? 1;
    if (addedVersion > 1 && !field.optional && field.defaultValue === undefined) {
      errors.push({
        field: field.name,
        message: `Non-optional field added after v1 must have a @defaultValue`,
        version: addedVersion,
      });
    }
  }

  return errors;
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
    // A schema may also list the old name as a field removed by the rename.
    const listed = schema.fields.some(
      (other) =>
        other.name === name && other.removed === f.renamed!.version && version >= (other.since ?? 1)
    );
    if (!listed) fields.push({ ...f, name });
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
          } else if (!f.optional) {
            // validateSchema() rejects this shape; keep the field present.
            result[name] = null;
          }
          // optional without a default: leave it absent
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
