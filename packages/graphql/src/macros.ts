/**
 * @typesugar/graphql — the `gql` macro (BUILD-TIME ONLY, loaded by the
 * transformer through the package's `./macros` entry).
 */

import { Kind, visit, type DocumentNode, type GraphQLSchema } from "graphql";
import * as ts from "typescript";
import { globalRegistry, jsValueToExpression } from "@typesugar/core";
import { defineSchemaProvider, SchemaError, type SchemaSite } from "@typesugar/schema-provider";
import { findProject, type GraphQLInputs } from "./config.js";
import { checkedDocument } from "./document.js";
import { documentTypes } from "./operation-types.js";
import { exportedType, MODULE, scalarType, warnUnmappedScalars } from "./scalars.js";
import { loadSchema } from "./schema.js";

export const gqlMacro = defineSchemaProvider<GraphQLSchema, GraphQLInputs>({
  name: "gql",
  module: MODULE,
  description: "A GraphQL document, checked and typed against the project's schema",
  memberTags: true,
  inputs: findProject,
  load: loadSchema,
  expand(schema, site, { project, configPath }) {
    const document = checkedDocument(schema, site);
    if (!document) return undefined;
    const operations = document.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION);
    if (operations.length > 1) {
      throw new SchemaError(
        "One gql template can hold one operation, since it has one result type. Split it."
      );
    }

    const f = site.ctx.factory;
    const scalars = new Set<string>();
    const types = documentTypes(f, schema, document, (name) => {
      scalars.add(name);
      return scalarType(f, project, name);
    });
    warnUnmappedScalars(site, schema, { project, configPath }, scalars);
    if (types.truncatedInputs.size > 0) {
      site.ctx.reportWarning(
        site.node.tag,
        `This operation's variables are too large to type in full. These input types are typed ` +
          `unknown: ${[...types.truncatedInputs].sort().join(", ")}.`
      );
    }

    // `{ kind: "Document", ... } as unknown as TypedDocumentNode<Result, Variables>`
    return f.createAsExpression(
      f.createAsExpression(
        documentLiteral(site, document),
        f.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
      ),
      exportedType(f, "TypedDocumentNode", [types.result, types.variables])
    );
  },
});

/** Lists that clients read without checking that they are there: `[]` and `{}` as arguments. */
const REQUIRED_LISTS = new Set(["values", "fields"]);

/** The document as an object literal, without what a client doesn't read, as graphql-codegen does. */
function documentLiteral(site: SchemaSite, document: DocumentNode): ts.Expression {
  const compact = visit(document, {
    enter(node) {
      const entries = Object.entries(node).filter(
        ([key, value]) =>
          key !== "loc" &&
          value !== undefined &&
          !(Array.isArray(value) && value.length === 0 && !REQUIRED_LISTS.has(key))
      );
      return Object.fromEntries(entries);
    },
  });
  return jsValueToExpression(site.ctx, compact, site.node);
}

globalRegistry.register(gqlMacro);
