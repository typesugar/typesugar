/** Call sites follow the schema and config on disk: in the pipeline, and in a real tsserver. */
import { buildSchema, introspectionFromSchema } from "graphql";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasPluginBuild,
  TsServer,
  writePluginProbe,
} from "../../transformer/tests/tsserver-harness.js";
import { SCHEMA, TestProject } from "./helpers.js";

const WAIT = { timeout: 60_000, interval: 100 };
const TSCONFIG = {
  target: "ES2022",
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  types: [],
};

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

  it("expands with an edited fragment that nobody reported, in a file it hasn't seen", () => {
    const fragment = (field: string) =>
      `import { gql } from "@typesugar/graphql";\nexport const F = gql\`fragment F on User { ${field} }\`;`;
    const query = `import { gql } from "@typesugar/graphql";
      import { F } from "./f";
      export const Q = gql\`{ viewer { ...F } } \${F}\`;`;
    project = new TestProject({ "f.ts": fragment("name"), "b.ts": query, "c.ts": query });
    const pipeline = project.pipeline("b.ts", "c.ts");
    const code = (name: string) => pipeline.transform(project.path(name)).code;
    expect(code("b.ts")).toContain('"name"');
    project.write("f.ts", fragment("createdAt"));
    expect(code("c.ts")).toContain('"createdAt"');
    expect(code("c.ts")).not.toContain('"name"');
    expect(code("b.ts")).toContain('"createdAt"');
  });
});

describe.skipIf(!hasPluginBuild)("typesugar watch", () => {
  // TypeScript re-emits an importer only when the exported type changes. The
  // first edit gets through on the initial build state, so this makes two.
  it("re-emits a query each time an imported fragment changes", async () => {
    const fragment = (field: string) =>
      `import { gql } from "@typesugar/graphql";\nexport const F = gql\`fragment F on User { ${field} }\`;`;
    project = new TestProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { ...TSCONFIG, noEmit: false, outDir: "out", rootDir: "src" },
        include: ["src"],
      }),
      "src/f.ts": fragment("id"),
      "src/a.ts": `import { gql } from "@typesugar/graphql";
        import { F } from "./f";
        export const Q = gql\`{ viewer { ...F } } \${F}\`;`,
    });
    const cli = path.resolve(__dirname, "../../transformer/dist/cli.js");
    const child = spawn(process.execPath, [cli, "watch"], { cwd: project.directory });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const emitted = () => {
      const file = project.path("out/a.js");
      return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    };
    try {
      await vi.waitFor(() => expect(output).toContain("Watching for file changes"), WAIT);
      for (const field of ["name", "createdAt", "url"]) {
        project.write("src/f.ts", fragment(field));
        await vi.waitFor(() => expect(emitted(), output).toContain(`"${field}"`), WAIT);
      }
    } finally {
      const closed = new Promise((resolve) => child.on("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
  }, 200_000);
});

describe.skipIf(!hasPluginBuild)("a real tsserver", () => {
  it("checks queries again after the schema is saved, with the file untouched", async () => {
    project = new TestProject({
      "src/a.ts": SOURCE,
      "src/f.ts": `import { gql } from "@typesugar/graphql";\nexport const F = gql\`fragment F on User { name }\`;`,
      "src/index.ts": `export * from "./f";`,
      "src/q.ts": `import { gql } from "@typesugar/graphql";
        import { F } from "./index";
        const Q = gql\`{ viewer { ...F } } \${F}\`;
        declare const result: NonNullable<ReturnType<NonNullable<(typeof Q)["__apiType"]>>>;
        export const name = result.viewer.name;`,
    });
    project.write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: TSCONFIG,
        include: ["src"],
      })
    );
    const file = path.join(project.directory, "src/a.ts");
    // Only errors: TS9705, the missing-guard warning, is not about queries.
    const errors = async (of = file) =>
      (await server.semanticDiagnostics(of)).filter((d) => d.category === "error");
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

      // An unsaved edit to a fragment behind a re-export.
      const query = project.path("src/q.ts");
      const fragment = project.path("src/f.ts");
      server.open(query);
      server.open(fragment);
      expect(await errors(query)).toEqual([]);
      server.replace(fragment, fs.readFileSync(fragment, "utf8"), "name", "login");
      expect((await errors(query)).map((e) => e.text).join()).toContain("'name' does not exist");
    } finally {
      await server.exit();
    }
  });
});
