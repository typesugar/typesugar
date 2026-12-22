/** Call sites follow the schema and config on disk: in the pipeline, and in a real tsserver. */
import { buildSchema, introspectionFromSchema } from "graphql";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  hasPluginBuild,
  TsServer,
  writePluginProbe,
} from "../../transformer/tests/tsserver-harness.js";
import { SCHEMA, TestProject } from "./helpers.js";

let project: TestProject;
afterEach(() => project.dispose());

const SOURCE = `import { gql } from "@typesugar/graphql";
export const Viewer = gql\`{ viewer { login } }\`;
declare const result: NonNullable<ReturnType<NonNullable<(typeof Viewer)["__apiType"]>>>;
export const login: string = result.viewer.login;
`;
const RENAMED = SCHEMA.replaceAll("login: String!", "handle: String!");
const NULLABLE = SCHEMA.replaceAll("login: String!", "login: String");

describe("the pipeline", () => {
  function follow() {
    project = new TestProject({ "a.ts": SOURCE });
    const pipeline = project.pipeline("a.ts");
    const errors = () => pipeline.transform(project.path("a.ts")).diagnostics.map((d) => d.message);
    expect(errors()).toEqual([]);
    return errors;
  }

  it("re-expands when the schema changes, breaks and recovers", () => {
    const errors = follow();
    project.write("schema.graphql", RENAMED);
    expect(errors()[0]).toContain('Cannot query field "login"');
    project.write("schema.graphql", "type Query {");
    expect(errors()[0]).toContain("Syntax Error");
    project.write("schema.graphql", SCHEMA);
    expect(errors()).toEqual([]);
  });

  it("re-expands when the config names another schema, disappears and returns", () => {
    const errors = follow();
    const introspection = introspectionFromSchema(buildSchema(RENAMED));
    project.write("other.json", JSON.stringify({ data: introspection }));
    project.write(".graphqlrc.yml", "schema: other.json");
    expect(errors()[0]).toContain('Cannot query field "login"');
    project.remove(".graphqlrc.yml");
    expect(errors()[0]).toContain("gql needs a GraphQL config");
    project.write(".graphqlrc.yml", "schema: schema.graphql");
    expect(errors()).toEqual([]);
  });

  it("re-expands when a fragment behind a re-export changes", () => {
    const fragment = (field: string) =>
      `import { gql } from "@typesugar/graphql";\nexport const F = gql\`fragment F on User { ${field} }\`;`;
    project = new TestProject({
      "f.ts": fragment("name"),
      "index.ts": `export * from "./f";`,
      "a.ts": `import { gql } from "@typesugar/graphql";
        import { F } from "./index";
        export const Q = gql\`{ viewer { ...F } } \${F}\`;`,
    });
    const [result] = project.expand("a.ts");
    expect(result.dependencies).toContain(project.path("f.ts"));
  });
});

describe.skipIf(!hasPluginBuild)("a real tsserver", () => {
  it("checks queries again after the schema is saved, with the file untouched", async () => {
    project = new TestProject({ "src/a.ts": SOURCE });
    project.write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          types: [],
        },
        include: ["src"],
      })
    );
    const file = path.join(project.directory, "src/a.ts");
    // Only errors: TS9705, the missing-guard warning, is not about queries.
    const errors = async () =>
      (await server.semanticDiagnostics(file)).filter((d) => d.category === "error");
    const server = new TsServer(project.directory, writePluginProbe(project.directory));
    try {
      server.open(file);
      expect(await errors()).toEqual([]);

      // A macro error, at the field.
      project.write("schema.graphql", RENAMED);
      const [error] = await errors();
      expect(error.text).toContain('Cannot query field "login" on type "User"');
      expect([error.start, error.end]).toEqual([
        { line: 2, offset: 38 },
        { line: 2, offset: 43 },
      ]);

      // A type error in the code that uses the result: the program was rebuilt too.
      project.write("schema.graphql", NULLABLE);
      expect((await errors()).map((e) => e.text).join()).toContain(
        "Type 'string | null' is not assignable to type 'string'"
      );

      project.write("schema.graphql", SCHEMA);
      expect(await errors()).toEqual([]);
    } finally {
      await server.exit();
    }
  });
});
