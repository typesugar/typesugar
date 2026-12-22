import {
  buildASTSchema,
  buildClientSchema,
  GraphQLError,
  Kind,
  parse,
  Source,
  type DefinitionNode,
  type GraphQLSchema,
} from "graphql";
import { SchemaError, type SchemaFile, type SchemaSite } from "@typesugar/schema-provider";

/** Build a schema from SDL files (joined into one), or one introspection result. */
export function loadSchema(files: readonly SchemaFile[], site: SchemaSite): GraphQLSchema {
  const [first] = files;
  if (files.length === 1 && first.path.endsWith(".json")) {
    return valid(site.displayPath(first.path), () => {
      const result = JSON.parse(first.text);
      return buildClientSchema(result.data ?? result);
    });
  }

  const definitions: DefinitionNode[] = [];
  for (const file of files) {
    const name = site.displayPath(file.path);
    if (!/\.(graphqls?|gql)$/.test(name)) {
      throw new SchemaError(
        `Can't use ${name} as a schema: expected .graphql, .graphqls or .gql files, ` +
          `or one introspection .json file.`
      );
    }
    definitions.push(...valid(name, () => parse(new Source(file.text, name)).definitions));
  }
  return valid(files.map((file) => site.displayPath(file.path)).join(", "), () =>
    buildASTSchema({ kind: Kind.DOCUMENT, definitions })
  );
}

function valid<T>(name: string, load: () => T): T {
  try {
    return load();
  } catch (error) {
    if (error instanceof GraphQLError && error.source && error.locations) {
      const { line, column } = error.locations[0];
      throw new SchemaError(`${error.source.name}:${line}:${column}: ${error.message}`);
    }
    throw new SchemaError(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
