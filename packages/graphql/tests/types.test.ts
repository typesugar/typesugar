/** The types `gql` emits, checked by compiling the expanded files. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { reported, TestProject } from "./helpers.js";

const PRELUDE = `
import { gql, type TypedDocumentNode } from "@typesugar/graphql";
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
declare function expectType<Result, Variables>(): <D>(
  document: D,
  ...same: Equal<D, TypedDocumentNode<Result, Variables>> extends true ? [] : [different: D]
) => void;
type None = { [key: string]: never };
`;

/** Each case is one file of a project that is expanded and compiled once. */
const CASES: Record<string, string> = {
  "nullability, lists, enums, aliases and nesting": `expectType<
        {
          repo: {
            id: string;
            stars: number;
            visibility: "PUBLIC" | "PRIVATE";
            topics: string[] | null;
            issues: ({ title: string; author: { login: string } | null } | null)[];
          } | null;
        },
        None
      >()(gql\`{
        repo: repository(owner: "o", name: "n") {
          id stars visibility topics issues { title author { login } }
        }
      }\`);`,

  "a union has one shape per set of matching fragments": `expectType<
        {
          search: (
            | { __typename: "Repository"; stars: number }
            | { __typename: "User"; login: string }
          )[];
        },
        None
      >()(gql\`{
        search(text: "x") {
          __typename
          ... on Repository { stars }
          ... on Actor { login }
        }
      }\`);`,

  "an interface groups the types no fragment tells apart": `expectType<
        {
          node:
            | { __typename: "User" | "Bot" | "Issue"; id: string }
            | { __typename: "Repository"; id: string; stars: number }
            | null;
        },
        None
      >()(gql\`{ node(id: "1") { __typename id ... on Repository { stars } } }\`);`,

  "merges a field selected twice": `expectType<{ viewer: { id: string; login: string } }, None>()(
        gql\`{ viewer { id } ... on Query { viewer { login } } }\`
      );`,

  "@include and @skip make a field optional": `expectType<
        { viewer: { login?: string; id: string; name?: string | null } },
        { all: boolean }
      >()(gql\`query ($all: Boolean!) {
        viewer { login @include(if: $all) id ... @skip(if: $all) { id name } }
      }\`);`,

  "introspection fields": `expectType<{ __typename: "Query"; __type: { name: string | null } | null }, None>()(
        gql\`{ __typename __type(name: "User") { name } }\`
      );`,

  "fragments, spread from the same template and interpolated": `
        const Login = gql\`fragment Login on Actor { login }\`;
        const Person = gql\`fragment Person on User { ...Login name } \${Login}\`;
        expectType<{ login: string }, None>()(Login);
        expectType<{ viewer: { login: string; name: string | null; id: string } }, None>()(
          gql\`{ viewer { ...Person ...Id } } fragment Id on Node { id } \${Person}\`
        );`,

  "required, optional and defaulted variables": `expectType<
        { search?: { __typename: "Repository" | "User" }[] },
        { text: string; first?: number | null; skip?: boolean }
      >()(gql\`query ($text: String!, $first: Int = 5, $skip: Boolean! = false) {
        search(text: $text, first: $first) @skip(if: $skip) { __typename }
      }\`);`,

  "input objects, with a recursive occurrence left unknown": `expectType<
        { repository: { issues: ({ id: string } | null)[] } | null },
        {
          filter?: {
            title?: string | null;
            labels?: readonly string[] | null;
            and?: readonly unknown[] | null;
            since?: unknown;
          } | null;
        }
      >()(gql\`query ($filter: IssueFilter) {
        repository(owner: "o", name: "n") { issues(filter: $filter) { id } }
      }\`);`,
};

describe("result and variable types", () => {
  let project: TestProject;
  let errors: Map<string, string[]>;
  const WRONG = "wrong.ts";
  const fileOf = (name: string) => `case${Object.keys(CASES).indexOf(name)}.ts`;

  beforeAll(() => {
    const files = Object.fromEntries(
      Object.entries(CASES).map(([name, body]) => [fileOf(name), PRELUDE + body])
    );
    files[WRONG] =
      PRELUDE + "expectType<{ viewer: { login: number } }, None>()(gql`{ viewer { login } }`);";
    project = new TestProject(files);
    errors = project.errorsByFile(...Object.keys(files));
  }, 60_000);
  afterAll(() => project.dispose());

  it("expectType notices a wrong type", () => {
    expect(errors.get(WRONG)).toHaveLength(1);
  });

  it.each(Object.keys(CASES))("%s", (name) => {
    expect(errors.get(fileOf(name))).toEqual([]);
  });
});

describe("custom scalars", () => {
  let project: TestProject;
  afterEach(() => project.dispose());

  const QUERY = `export const V = gql\`{ viewer { createdAt url } }\`;`;
  const mapping = (scalars: string) =>
    `import "@typesugar/graphql";
     declare module "@typesugar/graphql" { interface Scalars { default: { ${scalars} } } }`;

  it("use the mapped type, and unknown with one warning naming the unmapped ones", () => {
    const source = `${PRELUDE} ${QUERY}
      expectType<{ viewer: { createdAt: Date; url: unknown } }, None>()(V);
      gql\`{ viewer { url } }\`;`;
    project = new TestProject({ "a.ts": source, "scalars.ts": mapping("DateTime: Date") });
    const [result] = project.expand("a.ts", "scalars.ts");
    const warnings = reported(source, result);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].at).toBe("gql");
    expect(warnings[0].message).toContain("typed unknown: URI.");
    expect(project.typeErrors("a.ts", "scalars.ts")).toEqual([]);
  });

  it("warn once across files, and not at all when every used scalar is mapped", () => {
    const source = `${PRELUDE} ${QUERY}`;
    project = new TestProject({ "a.ts": source, "b.ts": source });
    const warnings = project.expand("a.ts", "b.ts").flatMap((result) => result.diagnostics);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toContain("DateTime, URI");
    // Expanding the same file again keeps the warning where it was.
    expect(project.expand("a.ts", "b.ts").flatMap((r) => r.diagnostics)).toHaveLength(1);
    project.dispose();

    project = new TestProject({ "a.ts": source, "s.ts": mapping("DateTime: Date; URI: string") });
    expect(project.expand("a.ts", "s.ts").flatMap((result) => result.diagnostics)).toEqual([]);
  });

  it("a mapping added later changes the type without expanding again", () => {
    const user = `import { V } from "./a";
      import type { TypedDocumentNode } from "@typesugar/graphql";
      type Result = typeof V extends TypedDocumentNode<infer R, any> ? R : never;
      export const created = (r: Result): Date => r.viewer.createdAt;`;
    project = new TestProject({ "a.ts": PRELUDE + QUERY, "user.ts": user });
    const [{ code }] = project.expand("a.ts");
    project.write("a.ts", code);
    expect(project.typeErrors("a.ts", "user.ts")).toHaveLength(1);
    project.write("scalars.ts", mapping("DateTime: Date"));
    expect(project.typeErrors("a.ts", "user.ts", "scalars.ts")).toEqual([]);
  });
});
