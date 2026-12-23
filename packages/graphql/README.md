# @typesugar/graphql

> 📖 **Full documentation:** [GraphQL guide](https://typesugar.org/guides/graphql). This README is a quickstart.

GraphQL queries checked and typed at compile time from a schema file in your repository, with no codegen step. Experimental, and not on npm yet ([PEP-067](https://github.com/typesugar/typesugar/blob/main/peps/PEP-067-schema-providers.md)).

```yaml
# .graphqlrc.yml
schema: schemas/github.graphql
```

```typescript
import "typesugar/required";
import { gql } from "@typesugar/graphql";

export const Viewer = gql`
  query Viewer {
    viewer {
      login
    }
  }
`;
// TypedDocumentNode<{ viewer: { login: string } }, { [key: string]: never }>
```

To save a server's schema to that file, run `typesugar schema pull graphql --url <endpoint> --out schemas/github.graphql`.

Apollo Client and urql infer result and variable types from the document. A misspelled field is a compile error at that field.

Type errors that depend on a query's result appear in the editor and under `typesugar check --check=expanded`, not in the default check.

`graphql` 16.9 or later, or 17, is a peer dependency.

## License

MIT
