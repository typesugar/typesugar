/**
 * @typesugar/schema-provider — the framework for macros that check and type
 * their call sites against a checked-in schema file (PEP-067).
 *
 * BUILD-TIME ONLY: imported by a provider package's `./macros` entry, never by
 * application code. Experimental: the API may change in any release until a
 * second provider has used it (PEP-067, Decision 4).
 *
 * A provider says which files hold the schema, how to load them, and how to
 * expand one call site. The framework does the rest: it confines and records
 * the files it reads (so a call site re-expands when one changes), loads each
 * schema once per content, and places errors inside the template.
 */

export { defineSchemaProvider } from "./provider.js";
export type { SchemaInputs, SchemaProvider } from "./provider.js";
export { SchemaError, SchemaSite } from "./site.js";
export type { SchemaFile, SourceSpan } from "./site.js";
export { TemplateText } from "./template-text.js";
