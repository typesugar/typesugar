import type { Codec, FieldMeta, Schema } from "./types.js";
import { assertValidSchema, defineSchema } from "./schema.js";
import { createJsonCodec } from "./json-codec.js";
import { createBinaryCodec, type FieldLayout } from "./binary-codec.js";

/**
 * Fluent builder for constructing versioned schemas.
 *
 * ```ts
 * const codec = schema<User>("User", 3)
 *   .field("name", "string")
 *   .field("email", "string", { since: 2, defaultValue: "" })
 *   .buildCodec();
 * ```
 */
export class SchemaBuilder<T> {
  private readonly _name: string;
  private readonly _version: number;
  private readonly _format: "json" | "binary";
  private readonly _fields: FieldMeta[] = [];
  private _layout?: FieldLayout[];
  private _previousLayouts: Record<number, FieldLayout[]> = {};

  constructor(name: string, version: number, format?: "json" | "binary") {
    this._name = name;
    this._version = version;
    this._format = format ?? "json";
  }

  /** Add a field to the schema with optional versioning metadata. */
  field(
    name: string,
    type: string,
    options?: {
      since?: number;
      removed?: number;
      renamed?: { version: number; oldName: string };
      defaultValue?: unknown;
      optional?: boolean;
    }
  ): this {
    this._fields.push({ name, type, ...options });
    return this;
  }

  /**
   * Set the binary field layout (only used when format is "binary").
   * `previousLayouts` maps older versions to the layouts their data used,
   * so `decodeAny()` can read and migrate it.
   */
  binaryLayout(layout: FieldLayout[], previousLayouts?: Record<number, FieldLayout[]>): this {
    this._layout = layout;
    if (previousLayouts) this._previousLayouts = previousLayouts;
    return this;
  }

  /** Build the schema, throwing on validation errors. */
  build(): Schema {
    const s = defineSchema(this._name, {
      version: this._version,
      format: this._format,
      fields: [...this._fields],
    });

    assertValidSchema(s);
    return s;
  }

  /** Build the schema and create a codec from it. */
  buildCodec(): Codec<T> {
    const s = this.build();
    if (s.format === "binary") {
      if (!this._layout) {
        throw new Error(
          `Binary schema "${this._name}" requires a field layout. Call .binaryLayout() before .buildCodec().`
        );
      }
      return createBinaryCodec<T>(s, this._layout, this._previousLayouts);
    }
    return createJsonCodec<T>(s);
  }
}

/** Create a new schema builder. */
export function schema<T>(
  name: string,
  version: number,
  format?: "json" | "binary"
): SchemaBuilder<T> {
  return new SchemaBuilder<T>(name, version, format);
}

/**
 * The schema of `T` with defaults that `@defaultValue` in a comment can't hold:
 * a constant, a call, a `Date`. The field annotations are read from `T`'s
 * members, and TypeScript checks each default against its member's type.
 *
 * ```ts
 * interface Settings {
 *   name: string;
 *   /** @since(2) *\/
 *   theme: Theme;
 * }
 * const SettingsSchema = codecSchema<Settings>(2, { theme: DEFAULT_THEME });
 * ```
 *
 * Expanded by the typesugar transformer; it throws when that hasn't run.
 */
export function codecSchema<T extends object>(
  _version: number | { version?: number; format?: "json" | "binary" },
  _defaults: Partial<T>
): Schema {
  throw new Error("codecSchema() must be processed by the typesugar transformer at compile time");
}
