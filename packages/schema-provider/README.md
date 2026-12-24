# @typesugar/schema-provider

The base for macros that take their types from a schema file, such as `gql` in [`@typesugar/graphql`](../graphql). It loads each schema once per process, re-expands call sites when a schema changes, confines paths to the repository and reports errors at positions inside the template.

For authors of provider packages. Experimental, and not on npm yet: the API can change until a second provider has used it ([PEP-067](https://github.com/typesugar/typesugar/blob/main/peps/PEP-067-schema-providers.md)).

```typescript
import { globalRegistry } from "@typesugar/core";
import { defineSchemaProvider } from "@typesugar/schema-provider";

globalRegistry.register(
  defineSchemaProvider<GraphQLSchema>({
    name: "gql",
    module: "@typesugar/graphql",
    description: "A GraphQL document, checked against the project's schema",
    // Which schema files the call site uses. Read config through `site`.
    inputs: (site) => findProject(site),
    // Synchronous. Called once per process for the same contents.
    load: (files) => buildSchema(files.map((file) => file.text).join("\n")),
    // Build the replacement with ts.factory.
    expand: (schema, site, inputs) => expandQuery(schema, site),
  })
);
```

- `site.hash(path)` and `site.read(path)` make the call site depend on the file, so changing, creating or deleting it re-expands the call.
- `site.resolve(directory, path)` turns a path from a config file into an absolute one, and rejects one that leaves the repository.
- Throw `SchemaError(message, at)` for an error in what the user wrote. `at` is a node or a source span; without it the error is reported at the tag.
- `TemplateText` maps an offset in the template's text to its position in the file, through escapes and CRLF line ends.

## License

MIT
