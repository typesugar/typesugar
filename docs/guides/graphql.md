# GraphQL

`@typesugar/graphql` checks each GraphQL query against a schema file in your repository at compile time, and types its result and variables. There is no codegen step and there are no generated files.

::: warning Experimental, not on npm yet
The package is built in the typesugar repository ([PEP-067](https://github.com/typesugar/typesugar/blob/main/peps/PEP-067-schema-providers.md)). Its API can change.
:::

## Quick start

Name the schema in a [graphql-config](https://the-guild.dev/graphql/config) file at the root of the repository:

```yaml
# .graphqlrc.yml
schema: schemas/github.graphql
```

Then write queries with `gql`:

```typescript
import "typesugar/required";
import { gql } from "@typesugar/graphql";

export const RepoStars = gql`
  query RepoStars($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      name
      stargazerCount
    }
  }
`;
// TypedDocumentNode<
//   { repository: { name: string; stargazerCount: number } | null },
//   { owner: string; name: string }
// >
```

The query is replaced by its parsed document, so nothing parses GraphQL at runtime. Apollo Client and urql take the document as it is and infer their types from it:

```typescript
const { data } = useQuery(RepoStars, { variables: { owner: "typesugar", name: "typesugar" } });
data?.repository?.stargazerCount; // number | undefined
```

A misspelled field is a compile error at that field:

```
Cannot query field "stargazerCuont" on type "Repository". Did you mean "stargazerCount"?
```

Saving the schema or the config checks the queries again, in the editor, in `typesugar watch` and in the bundler plugin.

## Getting the schema from a server {#pull}

Save the schema of a running server to a file, and commit it:

```bash
npx typesugar schema pull graphql --url https://api.example.com/graphql \
  --out schemas/api.graphql --header "Authorization: Bearer $TOKEN"
```

| Option                         | Meaning                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| `--url <endpoint>`             | The GraphQL endpoint                                                                    |
| `-o`, `--out <file>`           | The file to write: `.graphql`, `.graphqls` or `.gql`. Default `schema.graphql`          |
| `-H`, `--header "Name: value"` | A request header. Repeat it for more. Take secrets from the environment, as shown above |

The command first asks what the server's introspection supports. If the server can't list its deprecated arguments, a warning says they are missing from the file.

Run it again to update the file. Definitions are sorted, so the diff shows only what changed, and the queries that no longer match become compile errors. If the server has introspection turned off, copy the schema from its repository instead.

## Where the types are checked {#checking}

A type error that depends on a query's result, such as passing `string | null` where `string` is needed, appears in the editor and under [`--check=expanded`](/PERFORMANCE). The default check reads the source as written, where a query is a `TypedDocumentNode<any, any>`, so it misses these. Run this in CI:

```bash
typesugar check --check=expanded
```

Errors in the query itself appear in every mode.

## Custom scalars

A scalar the schema declares, such as `DateTime`, is `unknown` until you give it a type. The build warns once per schema and lists the scalars without one. Map them by extending `Scalars`:

```typescript
declare module "@typesugar/graphql" {
  interface Scalars {
    default: { DateTime: string; URI: string };
  }
}
```

`default` is the project name of a config without `projects`. The warning goes away when the file that shows it is next saved. The mapping only describes values. If you map `DateTime` to `Date`, your client has to parse it.

## Fragments

Interpolate a fragment to use it. It can come from another file:

```typescript
export const RepoName = gql`
  fragment RepoName on Repository {
    nameWithOwner
  }
`;

export const Starred = gql`
  {
    viewer {
      starredRepositories(first: 10) {
        nodes {
          ...RepoName
        }
      }
    }
  }
  ${RepoName}
`;
```

Only a `const` declared as a `gql` fragment can be interpolated. Pass values as GraphQL variables.

## Several schemas

List them as `projects`. A file's path picks its schema, through the `documents` globs:

```yaml
projects:
  github:
    schema: schemas/github.graphql
    documents: src/github/**/*.ts
  billing:
    schema: schemas/billing.graphql
    documents: src/billing/**/*.ts
```

A file that matches no project, or more than one, is an error. To use another project's schema in a file, name it in the tag:

```typescript
const Invoices = gql.billing`
  {
    invoices {
      total
    }
  }
`;
```

Two tsconfig options change how to write the tag:

| Option                               | Write                     |
| ------------------------------------ | ------------------------- |
| `noPropertyAccessFromIndexSignature` | `` gql["billing"]`...` `` |
| `noUncheckedIndexedAccess`           | `` gql.billing!`...` ``   |

A project named after a property every function has, such as `name`, `length` or `call`, can't be named in a tag. Rename the project.

`Scalars` then has one key per project: `github: { ... }; billing: { ... }`.

## What the config can hold

| Setting                            | Supported                                                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| File name                          | `.graphqlrc`, `.graphqlrc.yml`, `.yaml` or `.json`, and `graphql.config` with the same extensions. The nearest one above the file applies |
| `schema`                           | A path, a glob or a list of them, where `!` leaves files out: `.graphql`, `.graphqls` and `.gql` files, or one introspection `.json` file |
| `documents`, `include`, `exclude`  | Globs that choose the project                                                                                                             |
| `.ts`, `.js` or `.toml` configs    | No. A TypeScript or JavaScript config would run code in your editor                                                                       |
| Schema URLs, environment variables | No. A build must not depend on the network, so [save the schema to a file](#pull)                                                         |

Paths can't leave the repository (the nearest directory with a `.git`). This checks the path as written and doesn't follow symlinks.

## Limits

- One operation per template, because a template has one result type.
- Where an input type refers to itself, as filter types often do, the inner occurrence is `unknown`.
- A query's input types are written out up to 2,000 fields. Past that the rest are `unknown`, with a warning naming them.
- A schema file added to a glob is picked up when a file with a query is next saved.

## Related

- [PEP-067](https://github.com/typesugar/typesugar/blob/main/peps/PEP-067-schema-providers.md): the design, and the OpenAPI and SQL providers planned on the same base
- [Tagged templates](./tagged-templates.md)
