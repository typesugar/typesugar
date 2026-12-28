import type * as ts from "typescript";
import {
  defineTaggedTemplateMacro,
  type MacroContext,
  type TaggedTemplateMacroDef,
} from "@typesugar/core";
import { SchemaError, SchemaSite, type SchemaFile } from "./site.js";

/** The schema files of the project a call site belongs to. */
export interface SchemaInputs {
  /** The project's name, unique within its config file. */
  readonly project: string;
  /** Absolute paths, from `SchemaSite.resolve`. */
  readonly files: readonly string[];
}

export interface SchemaProvider<Schema, Inputs extends SchemaInputs = SchemaInputs> {
  /** The macro's name: the tag users write. */
  readonly name: string;
  /** The package that exports the tag. */
  readonly module: string;
  readonly description: string;
  /** The tag can name a project: tag.project`...`, read from `SchemaSite.member`. */
  readonly memberTags?: boolean;

  /** Find the project `site` belongs to. Throw `SchemaError` if there is none. */
  inputs(site: SchemaSite): Inputs;

  /**
   * Load the schema. Synchronous, and called once per process for the same
   * files with the same contents. Throw `SchemaError` if they are not valid.
   */
  load(files: readonly SchemaFile[], site: SchemaSite): Schema;

  /**
   * Check one call site and build its replacement with `ts.factory`. Return
   * undefined after reporting errors: the call is then left as written.
   */
  expand(schema: Schema, site: SchemaSite, inputs: Inputs): ts.Expression | undefined;
}

type Loaded<Schema> = { hashes: string } & ({ schema: Schema } | { error: SchemaError });

/**
 * Define a tagged-template macro backed by a schema. Register the result with
 * `globalRegistry`, as for any macro.
 */
export function defineSchemaProvider<Schema, Inputs extends SchemaInputs = SchemaInputs>(
  provider: SchemaProvider<Schema, Inputs>
): TaggedTemplateMacroDef {
  // One entry per set of files, replaced when their contents change, so the
  // process keeps only the current version of each schema.
  const loaded = new Map<string, Loaded<Schema>>();

  function schemaFor(site: SchemaSite, inputs: Inputs): Schema {
    const key = inputs.files.join("\0");
    const hashes = inputs.files.map((file) => site.hash(file) ?? "missing").join("\0");
    let entry = loaded.get(key);
    if (entry?.hashes !== hashes) {
      // Kept under the hashes of what was read: a file can change after `hash`.
      const files = inputs.files.map((file) => site.read(file));
      entry = { hashes: files.map((file) => file.hash).join("\0"), ...load(site, files) };
      loaded.set(key, entry);
    }
    if ("error" in entry) throw entry.error;
    return entry.schema;
  }

  // A broken schema is remembered too, so it isn't parsed again per call site.
  function load(
    site: SchemaSite,
    files: readonly SchemaFile[]
  ): { schema: Schema } | { error: SchemaError } {
    try {
      return { schema: provider.load(files, site) };
    } catch (error) {
      if (error instanceof SchemaError) return { error };
      throw error;
    }
  }

  return defineTaggedTemplateMacro({
    name: provider.name,
    module: provider.module,
    description: provider.description,
    memberTags: provider.memberTags,
    mustExpand: true, // only the schema's types are there without it
    expand(ctx: MacroContext, node: ts.TaggedTemplateExpression): ts.Expression {
      const site = new SchemaSite(ctx, node);
      try {
        const inputs = provider.inputs(site);
        return provider.expand(schemaFor(site, inputs), site, inputs) ?? node;
      } catch (error) {
        if (!(error instanceof SchemaError)) throw error;
        site.reportError(error);
        return node;
      }
    },
  });
}
