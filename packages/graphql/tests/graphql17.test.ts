/** The types and the schema loading, with graphql-js 17 in place of 16. */
import { describe, expect, it, vi } from "vitest";

vi.mock("graphql", () => import("graphql-17"));

import { parse, validate, version } from "graphql";
import * as ts from "typescript";
import type { SchemaSite } from "@typesugar/schema-provider";
import { documentTypes } from "../src/operation-types.js";
import { loadSchema } from "../src/schema.js";
import { SCHEMA } from "./helpers.js";

const site = { displayPath: (file: string) => file } as SchemaSite;
const printer = ts.createPrinter({ removeComments: true });

function typesOf(query: string): { result: string; variables: string } {
  const schema = loadSchema([{ path: "schema.graphql", text: SCHEMA }], site);
  const document = parse(query);
  expect(validate(schema, document)).toEqual([]);
  const types = documentTypes(ts.factory, schema, document, () =>
    ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)
  );
  const file = ts.createSourceFile("a.ts", "", ts.ScriptTarget.Latest);
  const print = (node: ts.Node) =>
    printer.printNode(ts.EmitHint.Unspecified, node, file).replace(/\s+/g, " ");
  return { result: print(types.result), variables: print(types.variables) };
}

describe("graphql-js 17", () => {
  it("is what these tests run", () => expect(version).toMatch(/^17\./));

  it("gives the types that 16 does", () => {
    expect(
      typesOf(`query ($text: String!, $first: Int = 5) {
        search(text: $text, first: $first) { __typename ... on Repository { stars } }
      }`)
    ).toEqual({
      result:
        '{ search: ({ __typename: "Repository"; stars: number; } | { __typename: "User"; })[]; }',
      variables: "{ text: string; first?: number | null; }",
    });
  });

  it("makes an input field with a default optional", () => {
    const { variables } = typesOf(
      "mutation ($input: AddStarInput!) { addStar(input: $input) { id } }"
    );
    expect(variables).toContain("weight?: number;");
    expect(variables).toContain("repositoryId: string | number;");
  });
});
