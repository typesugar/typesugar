/** Apollo Client and urql infer their types from what `gql` emits. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestProject } from "./helpers.js";

const QUERY = `
import { gql } from "@typesugar/graphql";
const Repo = gql\`query Repo($owner: String!, $first: Int) {
  repository(owner: $owner, name: "n") { stars }
  search(text: "x", first: $first) { __typename }
}\`;
const Viewer = gql\`{ viewer { login } }\`;
const stars = (value: number | undefined) => value;
const login = (value: string | undefined) => value;
`;

const APOLLO = `${QUERY}
import { useQuery } from "@apollo/client/react";
stars(useQuery(Repo, { variables: { owner: "o" } }).data?.repository?.stars);
login(useQuery(Viewer).data?.viewer.login);
// @ts-expect-error stars is a number
login(useQuery(Repo, { variables: { owner: "o" } }).data?.repository?.stars);
// @ts-expect-error owner is required
useQuery(Repo, { variables: {} });
// @ts-expect-error owner is a string
useQuery(Repo, { variables: { owner: 1 } });
`;

const URQL = `${QUERY}
import { useQuery } from "urql";
stars(useQuery({ query: Repo, variables: { owner: "o" } })[0].data?.repository?.stars);
login(useQuery({ query: Viewer })[0].data?.viewer.login);
// @ts-expect-error stars is a number
login(useQuery({ query: Repo, variables: { owner: "o" } })[0].data?.repository?.stars);
// @ts-expect-error owner is required
useQuery({ query: Repo, variables: {} });
// @ts-expect-error owner is a string
useQuery({ query: Repo, variables: { owner: 1 } });
`;

describe("clients", () => {
  let project: TestProject;
  let errors: Map<string, string[]>;
  beforeAll(() => {
    project = new TestProject({ "apollo.ts": APOLLO, "urql.ts": URQL });
    errors = project.errorsByFile("apollo.ts", "urql.ts");
  }, 60_000);
  afterAll(() => project.dispose());

  it.each(["apollo.ts", "urql.ts"])("%s", (file) => {
    expect(errors.get(file)).toEqual([]);
  });
});
