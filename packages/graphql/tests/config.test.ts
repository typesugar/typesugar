/** Which schema a file's queries are checked against. */
import * as path from "node:path";
import * as ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import type { MacroContext } from "@typesugar/core";
import { SchemaSite } from "@typesugar/schema-provider";
import { findProject } from "../src/config.js";
import { loadSchema } from "../src/schema.js";
import { TestProject } from "./helpers.js";

let project: TestProject;
afterEach(() => project.dispose());

/** Every file the last lookup depends on. */
const dependencies = new Set<string>();

/** The project and schema files `name` is checked against, and the root fields of the schema. */
function lookUp(name: string, tag = "gql") {
  dependencies.clear();
  const sourceFile = ts.createSourceFile(
    project.path(name),
    `${tag}\`\``,
    ts.ScriptTarget.Latest,
    true
  );
  const [statement] = sourceFile.statements as unknown as [ts.ExpressionStatement];
  const ctx = {
    sourceFile,
    program: { getCompilerOptions: () => ({}), getCurrentDirectory: () => project.directory },
    addDependency: (file: string) => dependencies.add(path.relative(project.directory, file)),
    doNotCache: () => {},
  } as unknown as MacroContext;
  const site = new SchemaSite(ctx, statement.expression as ts.TaggedTemplateExpression);
  const found = findProject(site);
  const schema = loadSchema(
    found.files.map((file) => site.read(file)),
    site
  );
  return {
    project: found.project,
    files: found.files.map((file) => path.relative(project.directory, file)),
    fields: Object.keys(schema.getQueryType()!.getFields()),
  };
}

const BILLING = "type Query { invoice: Int }";
const TWO_PROJECTS = `
projects:
  github: { schema: schema.graphql, documents: src/github/**/*.ts }
  billing: { schema: billing.graphql, documents: ["./src/billing/**/*.{ts,tsx}"], exclude: "**/x.ts" }
`;

describe("choosing a project", () => {
  const files = { ".graphqlrc.yml": TWO_PROJECTS, "billing.graphql": BILLING };

  it("by the documents globs, less what a project excludes", () => {
    project = new TestProject(files);
    expect(lookUp("src/github/a.ts")).toMatchObject({
      project: "github",
      files: ["schema.graphql"],
    });
    expect(lookUp("src/billing/deep/a.tsx")).toEqual({
      project: "billing",
      files: ["billing.graphql"],
      fields: ["invoice"],
    });
    expect(() => lookUp("src/billing/x.ts")).toThrow("belongs to no project");
  });

  it("a file in no project is an error naming the projects", () => {
    project = new TestProject(files);
    expect(() => lookUp("src/other.ts")).toThrow(
      /src\/other\.ts belongs to no project in \.graphqlrc\.yml\..*github, billing/
    );
  });

  it.each(["gql.billing", 'gql["billing"]'])("by name, whatever the path: %s", (tag) => {
    project = new TestProject(files);
    expect(lookUp("src/github/a.ts", tag).project).toBe("billing");
    expect(lookUp("src/other.ts", tag).project).toBe("billing");
  });

  it("a name that no project has is an error naming the projects", () => {
    project = new TestProject(files);
    expect(() => lookUp("src/github/a.ts", "gql.biling")).toThrow(
      '.graphqlrc.yml has no project "biling". Its projects: github, billing.'
    );
  });

  it("a file in two projects is an error naming both", () => {
    const overlapping = TWO_PROJECTS.replace("src/github/**", "src/**");
    project = new TestProject({ ...files, ".graphqlrc.yml": overlapping });
    expect(() => lookUp("src/billing/a.ts")).toThrow(
      "more than one project in .graphqlrc.yml: github, billing"
    );
  });
});

describe("the config file", () => {
  it.each([
    [".graphqlrc", '{ "schema": "schema.graphql" }'],
    [".graphqlrc.json", '{ "projects": { "default": "./schema.graphql" } }'],
    ["graphql.config.yaml", "schema: [schema.graphql]"],
  ])("can be %s, in any directory above the file", (name, text) => {
    project = new TestProject({ [name]: text });
    project.remove(".graphqlrc.yml");
    expect(lookUp("packages/app/src/a.ts")).toMatchObject({
      project: "default",
      files: ["schema.graphql"],
    });
  });

  it("nearest to the file wins, and can use a schema above it", () => {
    project = new TestProject({
      "packages/app/.graphqlrc.yml": "schema: ../../billing.graphql",
      "billing.graphql": BILLING,
    });
    expect(lookUp("packages/app/a.ts").files).toEqual(["billing.graphql"]);
    expect(lookUp("packages/a.ts").files).toEqual(["schema.graphql"]);
  });

  it("is looked for again when one is created nearer to the file", () => {
    project = new TestProject();
    lookUp("packages/app/a.ts");
    expect([...dependencies]).toEqual(
      expect.arrayContaining([
        "packages/app/.graphqlrc.yml",
        "packages/graphql.config.json",
        "graphql.config.yml",
        ".graphqlrc.yml",
        "schema.graphql",
      ])
    );
    project.remove(".graphqlrc.yml");
    expect(() => lookUp("packages/app/a.ts")).toThrow();
    expect(dependencies).toContain("packages/app/.graphqlrc.yml");
  });

  it("written in TypeScript is an error: it is never run", () => {
    project = new TestProject({ "graphql.config.ts": "throw new Error('ran')" });
    project.remove(".graphqlrc.yml");
    expect(() => lookUp("a.ts")).toThrow(
      /can't use graphql\.config\.ts: loading it would run its code/
    );
  });

  it("is needed", () => {
    project = new TestProject();
    project.remove(".graphqlrc.yml");
    expect(() => lookUp("a.ts")).toThrow(/needs a GraphQL config.*Create \.graphqlrc\.yml/);
  });

  it.each([
    ["a URL", "schema: https://example.com/graphql", /is a URL/],
    [
      "a URL with headers",
      'schema: [{ "https://example.com/graphql": { headers: { a: b } } }]',
      /is a URL/,
    ],
    ["an environment variable", 'schema: "${SCHEMA}"', /environment variable/],
    ["a path outside the repository", "schema: ../../schema.graphql", /is outside/],
    ["a glob outside the repository", "schema: ../../**/*.graphql", /is outside/],
    ["no schema", "documents: src", /"schema" is missing/],
    ["an empty file", "", /expected a "schema" or "projects" key/],
    ["invalid YAML", "schema: [", /\.graphqlrc\.yml: /],
    ["a missing file", "schema: nope.graphql", /Cannot read "nope\.graphql"/],
    ["a glob matching nothing", "schema: nope/*.graphql", /No schema file matches/],
    ["a TypeScript schema", "schema: .graphqlrc.yml", /expected \.graphql/],
  ])("with %s is an error", (_, text, message) => {
    project = new TestProject({ ".graphqlrc.yml": text });
    expect(() => lookUp("a.ts")).toThrow(message);
  });
});

describe("the schema", () => {
  it.each([
    ["patterns that overlap", "[parts/*.graphql, ./parts/a.graphql]", ["a", "b"]],
    ["a pattern to leave out", '[parts/*.graphql, "!parts/b.graphql"]', ["a"]],
  ])("can be a list with %s", (_, schema, fields) => {
    project = new TestProject({
      ".graphqlrc.yml": `schema: ${schema}`,
      "parts/a.graphql": "type Query { a: Int }",
      "parts/b.graphql": "extend type Query { b: Int }",
    });
    expect(lookUp("a.ts").fields).toEqual(fields);
  });

  it.each([
    ["without a Query type", "type User { id: ID }", /^schema\.graphql: Query root type/],
    [
      "that leaves out an interface's field",
      "type Query { a: A }\ninterface N { id: ID }\ntype A implements N { b: Int }",
      /^schema\.graphql:\d+:\d+: Interface field N\.id expected/,
    ],
  ])("%s is an error naming the file", (_, text, message) => {
    project = new TestProject({ "schema.graphql": text });
    expect(() => lookUp("a.ts")).toThrow(message);
  });

  it("can be split over the files of a glob, with extensions", () => {
    project = new TestProject({
      ".graphqlrc.yml": "schema: parts/**/*.graphql",
      "parts/a.graphql": "type Query { a: Int }",
      "parts/deep/b.graphql": "extend type Query { b: Int }",
    });
    expect(lookUp("a.ts").fields).toEqual(["a", "b"]);
  });

  it("with a syntax error is reported with its position", () => {
    project = new TestProject({ "schema.graphql": "type Query {\n  a Int\n}" });
    expect(() => lookUp("a.ts")).toThrow(
      'schema.graphql:2:5: Syntax Error: Expected ":", found Name "Int"'
    );
  });
});
