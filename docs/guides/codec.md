# Versioned Codecs

Schema evolution with automatic migration chains — old data decodes correctly through any number of version bumps.

> 🧊 **Frozen ([PEP-048](https://github.com/typesugar/typesugar/blob/main/peps/PEP-048-package-triage.md)).** `@typesugar/codec` is not under active development. It is published to npm and builds, but is not part of typesugar's actively-maintained surface.

## The Problem

Serialization formats evolve. Fields get added, removed, renamed. Old data stored in databases, caches, or message queues needs to work with new code. Most TypeScript serialization libraries ignore this, leaving you to write migration logic by hand.

`@typesugar/codec` gives you versioned schemas with automatic migration chain generation, so old data decodes correctly through any number of version bumps.

## Quick Start

```bash
npm install @typesugar/codec
```

The schema builder and codecs are plain runtime code. Only `@codec` and `codecSchema` need the typesugar transformer.

```typescript
import { schema } from "@typesugar/codec";

const userCodec = schema<{
  name: string;
  email: string;
  theme: string;
}>("UserProfile", 3)
  .field("name", "string")
  .field("email", "string", { since: 2, defaultValue: "" })
  .field("theme", "string", { since: 3, defaultValue: "light" })
  .field("legacyField", "string", { removed: 3, optional: true })
  .buildCodec();

// Encode at current version (v3)
const json = userCodec.encode({ name: "Alice", email: "alice@example.com", theme: "dark" });

// Decode v1 data — migrations apply automatically
const old = '{"__v": 1, "name": "Bob"}';
const bob = userCodec.decodeAny(old);
// { name: "Bob", email: "", theme: "light" }
```

## Schema Evolution Rules

| Annotation                      | Meaning                     | Constraint                                      |
| ------------------------------- | --------------------------- | ----------------------------------------------- |
| `since: N`                      | Field added in version N    | N <= current version                            |
| `removed: N`                    | Field removed in version N  | N > the field's `since`                         |
| `renamed: { version, oldName }` | Field renamed at version N  | version <= current                              |
| `defaultValue: V`               | Default for older versions  | Required for non-optional fields added after v1 |
| `optional: true`                | Field may be null/undefined | No default needed                               |

`buildCodec()`, `build()` and `createJsonCodec()` check these rules and throw, listing every violation. `@codec` and `codecSchema` check them when they expand, and report each as a compile error. `defineSchema` and `createBinaryCodec` don't check; call `validateSchema(schema)` yourself.

### Evolution example

```typescript
const codec = schema("Config", 3)
  .field("endpoint", "string", { renamed: { version: 3, oldName: "host" } }) // v1, renamed in v3
  .field("port", "number", { since: 1, defaultValue: 8080 }) // v1
  .field("tls", "boolean", { since: 2, defaultValue: false }) // added in v2
  .field("timeout", "number", { since: 3, defaultValue: 30 }) // added in v3
  .field("debug", "boolean", { removed: 2, optional: true }) // removed in v2
  .buildCodec();

codec.decodeAny('{"__v": 1, "host": "db.local", "port": 5432, "debug": true}');
// { endpoint: "db.local", port: 5432, tls: false, timeout: 30 }
```

List a renamed field once, under its new name. A field renamed twice needs an entry per name: `b` renamed from `a` in version 2 with `removed: 3`, and `c`, renamed from `b` in version 3. A version can reuse a name the version before it had: two fields can swap names, and a removed field can be replaced by a new one of the same name (one entry with `removed: 3`, one with `since: 3`).

## JSON Codec

The default format embeds a `__v` field for version detection:

```typescript
import { defineSchema, createJsonCodec } from "@typesugar/codec";

const pointSchema = defineSchema("Point", {
  version: 1,
  fields: [
    { name: "x", type: "number" },
    { name: "y", type: "number" },
  ],
});

const codec = createJsonCodec<{ x: number; y: number }>(pointSchema);
const json = codec.encode({ x: 10, y: 20 });
// '{"__v":1,"x":10,"y":20}'
```

- `codec.decode(data)` — strict, rejects version mismatches
- `codec.decodeAny(data)` — applies migration chain from any known version

Encoding is type-directed by each field's `type`: `"date"` fields round-trip
as `Date` (ISO-8601 strings on the wire) and `"bigint"` fields as `bigint`
(decimal strings on the wire). An absent optional field stays absent — it is
not turned into `null`. Default values are copied each time they are used,
so a mutable default like `[]` is never shared between decoded records.
`__v` is reserved for the version tag; a schema with a field of that name is
rejected.

### What JSON can hold

Only a field's own `Date` or `bigint` is converted. Everything else is written as `JSON.stringify` writes it, so `@codec` and `codecSchema` report an error for a field that holds one of these:

| Field value                                        | What JSON would do to it |
| -------------------------------------------------- | ------------------------ |
| `Set`, `Map`, `RegExp`, `Error`                    | write `{}`               |
| `Uint8Array`                                       | write an object of bytes |
| `Date` inside an array, object or union (`Date[]`) | give back a string       |
| `bigint` inside an array, object or union          | throw when encoding      |
| a function, or an object with methods or getters   | drop them                |
| `undefined` inside an array                        | write `null`             |

`Date | null` and `bigint | null` work. The `schema()` builder and `defineSchema` don't see your types, so nothing checks them there. An optional tuple item (`[number, string?]`) works when it is absent, but one set to `undefined` is written as `null`, as are `NaN` and `Infinity`. `createJsonCodec` throws for a binary schema, whose fields `@codec` doesn't check this way.

### What decoding checks

`decode` and `decodeAny` throw when:

- the data isn't a JSON object, or `__v` isn't an integer of at least 1 (data without `__v` is version 1)
- a field without `optional` or a `defaultValue` is missing after migration (`encode` throws for it too)
- a `"date"` isn't `YYYY-MM-DD` with an optional time, or a `"bigint"` isn't a string of digits

An absent field with a `defaultValue` gets the default. `null` is accepted for any field, and other types aren't checked. Use [`@typesugar/validate`](/guides/validate) on the result for that.

## Binary Codec

For performance-critical paths. Fixed-layout encoding with explicit field offsets:

```typescript
import { createBinaryCodec, type FieldLayout } from "@typesugar/codec";

const layout: FieldLayout[] = [
  { name: "x", offset: 0, size: 4, type: "float32" },
  { name: "y", offset: 4, size: 4, type: "float32" },
];

const codec = createBinaryCodec<{ x: number; y: number }>(pointSchema, layout);
const bytes = codec.encode({ x: 1.5, y: 2.5 }); // Uint8Array
const point = codec.decode(bytes); // { x: 1.5, y: 2.5 }
```

Binary format: 4-byte header (2 bytes magic `0x54 0x53`, 2 bytes version), then fields at their specified offsets.

Supported field types: `uint8`, `uint16`, `uint32`, `int8`, `int16`, `int32`, `float32`, `float64`, `string`, `bytes`.

- Integer fields are range-checked: encoding a value that does not fit
  (e.g. `300` in a `uint8`, or a non-integer) throws a `RangeError` instead
  of silently wrapping.
- A `string` field holds a 2-byte length plus `size - 2` bytes of UTF-8; a
  longer string is truncated on a character boundary (never mid-character).
- `decode` / `decodeAny` reject buffers shorter than the layout.
- The layout itself is not checked. Overlapping fields, or a `size` that doesn't match its `type`, corrupt the data.
- There is no checksum: damaged bytes decode as wrong values.

### Old versions need their own layout

Fixed offsets cannot be inferred for older versions, so pass the layout each
older version was written with. `decodeAny()` reads old data with its own
layout, then runs the migration chain; old data whose version has no layout
is rejected rather than misread:

```typescript
const codec = createBinaryCodec<PointV2>(pointSchemaV2, v2Layout, {
  1: v1Layout, // layout used by v1 data
});
// or: schema(...).binaryLayout(v2Layout, { 1: v1Layout })
```

## Migration Chains

Migrations are generated automatically from field annotations. Each version step:

1. Drops fields whose `removed` version matches, and the old names of renamed fields
2. Sets each field whose `renamed.version` matches to the value its old name had
3. Adds new fields (from `since`) with their default values

For v1-to-v3 data, the chain runs v1->v2 then v2->v3. No manual migration functions needed.

```typescript
import { defineSchema, generateMigrations, fieldsAtVersion } from "@typesugar/codec";

const s = defineSchema("Foo", { version: 3, fields: [...] });
const history = generateMigrations(s);  // full migration chain
const v1Fields = fieldsAtVersion(s, 1); // the fields at v1, under their v1 names
```

## Validation

`validateSchema` returns the rules a schema breaks:

```typescript
import { defineSchema, validateSchema } from "@typesugar/codec";

const errors = validateSchema(mySchema);
// SchemaValidationError[] — empty if valid
```

It checks for:

- A schema version, `since` or `removed` that isn't an integer, or is less than 1
- `since`, `removed` or a rename's `version` greater than the current version
- `removed` not after `since`, or a rename that isn't between them
- Non-optional fields added after v1 without a `defaultValue` (a field that starts as a rename of a declared field doesn't need one)
- Two fields with the same name at the same version, or a rename whose old field isn't removed
- A `type` other than `string`, `number`, `boolean`, `bigint`, `date`, `array`, `object` or `unknown` (binary schemas can also use the layout types)
- A `date` or `bigint` field whose `defaultValue` isn't a `Date` or `bigint`
- A field with the name or old name `__v`, or the name `__proto__`

## Schema Builder vs. Raw API

The `schema()` builder validates on `.build()` / `.buildCodec()`. For programmatic use, the lower-level functions are available:

```typescript
import { defineSchema, validateSchema, generateMigrations, fieldsAtVersion } from "@typesugar/codec";

const s = defineSchema("Foo", { version: 2, fields: [...] });
const errors = validateSchema(s); // SchemaValidationError[]
const history = generateMigrations(s); // VersionHistory with migration chain
const v1Fields = fieldsAtVersion(s, 1); // fields active at v1
```

## The `@codec` Macro

`@codec` generates the schema of an interface or class from its members. Write
the annotations as JSDoc tags:

```typescript
import "@typesugar/codec";

/** @codec(3) */
interface UserProfile {
  name: string;
  /** @since(2) @defaultValue("") */
  email: string;
  /** @since(3) @defaultValue({ theme: "light" }) */
  preferences: object;
  /** @removed(3) */
  legacyField?: string;
  /** @renamed(3, "mail") */
  contact: string;
}
// generates: const UserProfileSchema = defineSchema("UserProfile", { version: 3, fields: [...] });
```

TypeScript doesn't know the generated constant: `tsc`, `typesugar check` and the editor report TS2304 ("Cannot find name") where your code uses it. To use the schema in checked code, declare it yourself with [`codecSchema`](#naming-the-schema-and-computed-defaults).

The tags work the same on a class, and `/** @codec({ version: 3 }) */` is `/** @codec(3) */`.

`codec`, `since`, `removed`, `renamed` and `defaultValue` are not exported from any module: the transformer recognizes them by name.

A tag's arguments are literals. For a default that isn't one, use
[`codecSchema`](#naming-the-schema-and-computed-defaults) or, on a class member, a decorator:

```typescript
/** @codec(2) */
class Session {
  id!: string;
  /** @since(2) */
  @defaultValue(new Date())
  startedAt!: Date;
}
```

The decorator accepts any expression and emits it as written. The transformer removes it; plain `tsc` reports
TS2304 on it, and accepts the tags.

Without parentheses, a field's `@since 1.4` or `@defaultValue the light theme` is
documentation and changes nothing. `@since 2`, a whole number alone on the line, is an error, because
it reads as a forgotten `@since(2)`. For `@codec`, words alone mean version 1; text on its line that starts with a
version or a bracket, such as `@codec v2` or `@codec {version: 2}`, is an error.

In a package's `.d.ts`, only annotations with a valid list count, and nothing else in its comments is
reported. A field whose annotation doesn't count is a plain field: a mistyped `@renamed` in a library's base
interface loses the old data without a message. Check the generated schema when you extend a type from a package.

Start the comment's line with the annotation, or put it directly after another one. After a sentence
(`/** The address. @since(2) */`) it is ignored with a warning, and so is one in a comment above the last one before the member. Start each member on a line of its own: TypeScript
doesn't attach a comment that follows the `{` on the same line, so its annotations are ignored without one.

A field has at most one annotation of each kind, and a type one `@codec`. A
second one, as a tag or a `@defaultValue` decorator, is an error.

Optional properties (`x?: T`) are recorded as `optional: true`,
and `Date` / `bigint` properties get the `"date"` / `"bigint"` types.

### Naming the schema, and computed defaults

`codecSchema` replaces the type's `@codec`, and the members keep their tags. It returns the schema
for a constant you declare, and takes the defaults a tag can't hold, such as a constant, a call or a `Date`:

```typescript
import { codecSchema, createJsonCodec } from "@typesugar/codec";

const DEFAULT_THEME = process.env.THEME ?? "light";

interface Settings {
  name: string;
  /** @since(2) */
  theme: string;
  /** @since(2) @defaultValue(12) */
  fontSize: number;
}

const SettingsSchema = codecSchema<Settings>(2, { theme: DEFAULT_THEME });
const settingsCodec = createJsonCodec<Settings>(SettingsSchema);
```

The first argument is the version, or `{ version, format }`. Pass `{}` when every default is in a tag. Each default is checked against its member's type by plain `tsc`, `typesugar check` and the editor. The exception is `undefined` for a field that doesn't
allow it: only `typesugar check --check=expanded` reports that. A default for a field that has a `@defaultValue`, and a call for a type that has a `@codec`, are errors.

`@codec` also:

- includes inherited fields, with the annotations their base class gives them. A package's `.d.ts` file keeps the tags but not a `@defaultValue` decorator. A decorator's default inherited from another file can only use literals, globals and names it declares itself.
- marks a field `optional` when its type admits `undefined`, or is `any` or `unknown`.
- reports an error for a `private` or `protected` field, which would otherwise be written to the data. Name it `#field` to leave it out.
- reports an error when a value of this file called `<Name>Schema`, the constant it generates, is already in scope.

## Zero-Cost Guarantee

`@codec` and `codecSchema` read the type at build time and emit a small `defineSchema(...)` constant with the field metadata — there is no runtime reflection. The JSON codec has minimal runtime overhead: just property access plus a version field on each encoded object. The binary codec uses fixed-layout `DataView` reads and writes with no dynamic dispatch. There are no external dependencies beyond `@typesugar/core`.

## Integration

`@typesugar/codec` works with [`@typesugar/validate`](/guides/validate) for runtime validation of decoded data — decode first, then validate against your schema constraints. Codecs produce and consume plain strings or `Uint8Array` buffers, so they work with any transport layer: HTTP, WebSocket, file I/O, or message queues.

## Comparison

| Feature            | @typesugar/codec                         | protobuf               | serde                      |
| ------------------ | ---------------------------------------- | ---------------------- | -------------------------- |
| Language           | TypeScript                               | Multi-language         | Rust                       |
| Schema evolution   | Automatic migrations                     | Manual field numbering | Manual `#[serde(default)]` |
| Binary format      | Fixed-layout                             | Varint + tag           | Format-dependent           |
| JSON support       | Built-in                                 | Via jsonpb             | Via serde_json             |
| Schema validation  | `@codec`: compile-time; builder: runtime | protoc                 | Compile-time               |
| Zero external deps | Yes                                      | protobuf runtime       | N/A                        |

## What's Next

- [API Reference](/reference/packages#codec)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/codec)
