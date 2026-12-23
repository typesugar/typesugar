/** Where errors in a query are reported, and what runs. */
import { print, parse } from "graphql";
import * as ts from "typescript";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { reported, TestProject } from "./helpers.js";

const IMPORT = `import { gql } from "@typesugar/graphql";\n`;

type Reported = ReturnType<typeof reported>;

/** Each case is one file of a project that is expanded once: its source, and what it reports. */
const CASES: Record<string, [body: string, check: (errors: Reported) => void]> = {
  "a misspelled field, at the field": [
    "gql`query {\n  viewer { login nmae { x } }\n}`;",
    ([error, ...rest]) => {
      expect(rest).toEqual([]);
      expect(error.at).toBe("nmae");
      expect(error.message).toMatch(
        /Cannot query field "nmae" on type "User"\. Did you mean "name"/
      );
    },
  ],
  "at the right place in a file with CRLF line endings": [
    "gql`query {\r\n  viewer {\r\n    nmae\r\n  }\r\n}`;\r\n",
    ([error]) => expect(error.at).toBe("nmae"),
  ],
  "a syntax error, at the token": [
    "gql`{ viewer { login ) }`;",
    ([error]) => {
      expect(error.at).toBe(")");
      expect(error.message).toContain("Syntax Error");
    },
  ],
  "a wrong argument type and an undeclared variable": [
    "gql`{ repository(owner: 1, name: $n) { id } }`;",
    (errors) => expect(errors.map((e) => e.at)).toEqual(["1", "$"]),
  ],
  "two operations in one template": [
    "gql`query A { viewer { id } } query B { viewer { id } }`;",
    ([error]) => expect(error.message).toMatch(/one operation/),
  ],
  "an interpolated value, which should be a variable": [
    'const id = "1"; gql`{ node(id: ${id}) { id } }`;',
    ([error]) => {
      expect(error.at).toBe("id");
      expect(error.message).toMatch(/only interpolate a fragment.*GraphQL variables/);
    },
  ],
  "an error in an interpolated fragment, at the fragment and at its use": [
    "const F = gql`fragment F on User { nmae }`;\ngql`{ viewer { ...F } } ${F}`;",
    (errors) => expect(errors.map((e) => e.at)).toEqual(["nmae", "F"]),
  ],
};

describe("errors", () => {
  let project: TestProject;
  let found: Map<string, Reported>;
  beforeAll(() => {
    const entries = Object.entries(CASES);
    const files = entries.map(([, [body]], i) => [`case${i}.ts`, IMPORT + body] as const);
    project = new TestProject(Object.fromEntries(files));
    const results = project.expand(...files.map(([file]) => file));
    found = new Map(entries.map(([name], i) => [name, reported(files[i][1], results[i])]));
  }, 60_000);
  afterAll(() => project.dispose());

  it.each(Object.keys(CASES))("%s", (name) => CASES[name][1](found.get(name)!));
});

describe("gql.<project>", () => {
  let project: TestProject;
  afterEach(() => project.dispose());

  it("checks against that project's schema, with its fragments and scalars", () => {
    const source = `${IMPORT}
      declare module "@typesugar/graphql" { interface Scalars { billing: { Money: bigint } } }
      const Total = gql.billing\`fragment Total on Invoice { total }\`;
      const Q = gql["billing"]\`{ invoice { ...Total } } \${Total}\`;
      declare const invoice: ReturnType<NonNullable<(typeof Q)["__apiType"]>>["invoice"];
      export const total: bigint = invoice.total;
      export const V = gql\`{ viewer { login } }\`;
      gql.billing\`{ viewer { login } }\`;
      gql.biling\`{ invoice { total } }\`;`;
    project = new TestProject({
      ".graphqlrc.yml": `projects:
  github: { schema: schema.graphql, documents: "*.ts" }
  billing: { schema: billing.graphql, documents: "billing/*.ts" }`,
      "billing.graphql":
        "scalar Money\ntype Query { invoice: Invoice! }\ntype Invoice { total: Money! }",
      "a.ts": source,
    });
    const [result] = project.expand("a.ts");
    const errors = reported(source, result);
    expect(errors.map((error) => error.at)).toEqual(["viewer", "biling"]);
    expect(errors[1].message).toContain("Its projects: github, billing.");
    expect(result.code).not.toContain("gql.billing`{ invoice");
    // Only the two that were reported are left as written, and they type-check as gql does.
    expect(project.errorsByFile("a.ts").get("a.ts")).toHaveLength(2);
  });
});

describe("the emitted document", () => {
  let project: TestProject;
  afterEach(() => project.dispose());

  function run(body: string, files: Record<string, string> = {}): string {
    project = new TestProject({ "a.ts": IMPORT + body, ...files });
    const [result] = project.expand("a.ts");
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const { outputText } = ts.transpileModule(result.code, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        verbatimModuleSyntax: false,
      },
    });
    // Nothing is imported at runtime: the types are erased and gql is gone.
    expect(outputText).not.toContain("require(");
    const module = { exports: {} as Record<string, any> };
    new Function("module", "exports", outputText)(module, module.exports);
    return print(module.exports.Q);
  }

  it("prints as the query that was written", () => {
    const query = `query Q($first: Int = 3, $name: String!) {
      r: repository(owner: "o\\\\"", name: $name) @include(if: true) { id issues(filter: { labels: ["a"], title: null }) { title } }
      search(text: """block""", first: $first) { ... on User { login } }
    }`;
    expect(run(`export const Q = gql\`${query}\`;`)).toBe(
      print(parse(query.replace("\\\\", "\\")))
    );
  });

  it("keeps empty list and object arguments, which clients read", () => {
    const query =
      '{ repository(owner: "o", name: "n") { issues(filter: { labels: [], and: {} }) { id } } }';
    expect(run(`export const Q = gql\`${query}\`;`)).toBe(print(parse(query)));
  });

  it("includes each interpolated fragment once, from this file or another", () => {
    const text = run(
      `import { A } from "./fragments";
       const B = gql\`fragment B on User { ...A name } \${A}\`;
       export const Q = gql\`{ viewer { ...A ...B } } \${A} \${B}\`;`,
      { "fragments.ts": IMPORT + "export const A = gql`fragment A on User { id }`;" }
    );
    expect(text.match(/fragment A on User/g)).toHaveLength(1);
    expect(text).toContain("fragment B on User");
  });
});
