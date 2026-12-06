# PEP-067: Schema Providers — Compile-Time Types from Schemas

**Status:** Draft (2026-12-06), exploration. Not a 1.0 item. Wave 1 (files a
macro reads are dependencies) is in draft
[PR #115](https://github.com/typesugar/typesugar/pull/115); the rest is not
started.
**Date:** 2026-12-06
**Author:** Claude (with Dean Povey)
**Related:** [PEP-043](PEP-043-sql-schema-verification.md) (SQL schema
verification), [PEP-061](PEP-061-wasm-and-rust-backed-libraries.md) (WASM binding
checks), [PEP-055](PEP-055-macro-package-discovery.md) (macro trust boundary)

## Summary

A schema provider is a macro that reads a checked-in schema file (GraphQL SDL, an
OpenAPI document, a SQL schema snapshot, a `.wasm` module), validates each call
site against it, and emits that call site's types as AST. The proposal is one
small framework for providers, with GraphQL first. Codegen tools stay out of macro
expansion; when a schema comes from a tool or a live service, a separate
`typesugar schema` step writes the snapshot that the provider reads.

```typescript
const RepoStars = gql`
  query RepoStars($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      name
      stargazerCount
    }
  }
`;
// RepoStars: TypedDocument<{ repository: { name: string; stargazerCount: number } | null },
//                           { owner: string; name: string }>
// A misspelled field is a compile error at its position in the template.
```

## Context

Projects get types from a schema in one of three ways today:

1. **A codegen step** (graphql-codegen, openapi-typescript, Prisma, protoc)
   writes generated files that are committed or rebuilt, and can go stale.
2. **Type-level libraries** (gql.tada, openapi-fetch) compute types inside the
   checker from a generated `.d.ts` of the whole schema.
3. **Hand-written types**, which drift.

typesugar can offer a fourth: the macro reads the schema at compile time and
emits only the types each call site needs, with errors through the normal
diagnostic path. Two ways to build that were measured: parsing the schema in
process, and running the existing codegen tools from the macro.

## Evidence

Measured 2026-12-06 on GitHub's public GraphQL schema (1.6 MB SDL) and REST
OpenAPI description (14.5 MB, 845 paths), Node 22.23 on an arm64 Mac. Sources:
the GraphQL schema from
[docs.github.com](https://docs.github.com/public/fpt/schema.docs.graphql), the
OpenAPI description from
[github/rest-api-description](https://github.com/github/rest-api-description)
`main`. The spike scripts (graphql-js and `ts.factory`, 91–118 lines each) are not
in this repo; they can be added if the framework goes ahead.

| Approach                                                          | Time and memory                                                                                                                                                                             | Errors                                                                                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| In-process provider (graphql-js; `JSON.parse` plus a `$ref` walk) | Schema load once per process: 223 ms GraphQL (63 ms from cached introspection JSON), 164 ms OpenAPI. Per call site: 0.06–0.56 ms warm, 0.6–6.5 ms first. Emitted types: 0.2–12 k characters | `Cannot query field "emial" on type "User". Did you mean "email"?` at the template position                    |
| Codegen tool run from the macro                                   | 4.0–4.5 s per run (graphql-codegen, one query); 7.9–8.2 s (openapi-typescript, whole spec, 7.5 MB output). A content-hash cache costs 3–22 ms on a hit, but every edited query misses       | The same graphql-js message, located in a temporary file the macro must map back                               |
| gql.tada (type-level)                                             | `tsc` check 0.48 s, 47 k instantiations, 166 MB for 3 queries                                                                                                                               | **None under `tsc`**: the unknown field becomes `unknown`. Needs its editor plugin or `gql.tada check` (4.2 s) |
| openapi-fetch over openapi-typescript's types (type-level)        | `tsc` check 4.94 s, 5.06 M instantiations, 579 MB for 3 calls                                                                                                                               | Path typos are type errors                                                                                     |
| Baseline: the small type a provider leaves in the file            | `tsc` check 0.03 s, 60 MB                                                                                                                                                                   | n/a                                                                                                            |

What decides it:

- **Expansion is synchronous** (`expand` returns `ts.Expression`). A tool can only
  run as a blocking child process, and async libraries can't run in process even
  when they build AST (openapi-typescript's `openapiTS()` returns
  `Promise<ts.Node[]>`).
- **The editor transforms on every edit.** A 4–8 s tool run per edited query is
  unusable there; 0.5 ms is not noticeable.
- **Running a binary is a code-execution risk.** The language service already
  keeps `comptime` off unless the user opts in. A tool-running macro would need
  the same gate and would give no types in an editor that hasn't opted in. A
  provider runs only its own package's code (trusted under PEP-055) and reads
  data files.

## Proposal

### The provider API

A provider package declares, in its `./macros` entry:

```typescript
defineSchemaProvider({
  name: "graphql",
  // which files hold the schema, for the project a call site belongs to (Decision 2)
  inputs: (project) => [project.schema],
  // sync; the framework calls it once per content hash and caches the result
  load: (files) => buildSchema(files[0].text),
  // per call site: validate and emit AST, or report diagnostics at source positions
  expand: (schema, site, ctx) => ...,
});
```

The framework owns what every provider would otherwise repeat:

1. **Reading and dependency registration.** Each input file is read once and
   recorded with `ctx.addDependency` (Wave 1), so the transform cache, the
   bundler plugin, `typesugar watch` and the language service re-expand the
   call sites that read it when it changes.
2. **Path confinement.** Schema paths come from config, so the framework
   applies the check `include.ts` applies to its arguments: no absolute paths,
   nothing outside the project root.
3. **Caching by content hash**, in memory per process. A provider can also
   cache a faster-loading form on disk (GraphQL introspection JSON loads in 63 ms
   against 223 ms from SDL).
4. **Diagnostics at source positions**, mapped from offsets in the schema
   language to the template literal or string argument.
5. **AST output only**, per the repo's codegen rule: providers emit `ts.factory`
   nodes, never strings to re-parse.

### Snapshots for tools and live sources

Where the schema comes from a tool or a service (live database introspection
per PEP-043, a remote GraphQL endpoint, wasm-bindgen metadata per PEP-061), a
CLI step writes a checked-in snapshot:

```sh
typesugar schema pull graphql --url https://api.example.com/graphql
```

Builds and the editor read only the snapshot. This keeps builds hermetic and
keeps tool runs out of the editor.

### First providers

| Provider                          | Call-site form                                     | Notes                                                                                  |
| --------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| GraphQL                           | `` gql`...` `` returning a typed document          | First: graphql-js is sync and the errors are the clearest demo                         |
| OpenAPI                           | `api.get("/repos/{owner}/{repo}", ...)` typed call | Emits only the reached component types; competes with openapi-fetch's 4.9 s check cost |
| SQL (PEP-043)                     | existing `sql` tagged template                     | PEP-043's snapshot design becomes a provider                                           |
| WASM exports (PEP-061 use case 2) | module import                                      | Export names, arity and value types from the `.wasm` file                              |

`gql` is activated by its import, as every named macro is under PEP-052, so
Apollo's own `gql` never triggers it.

## Plan

1. **Dependency registration** (S, done in draft PR #115).
   `ctx.addDependency`; the transform cache, bundler plugin, `typesugar watch`
   and language service re-expand a file when a file its macros read changes.
   Limits: the editor sees an edit once it is saved, and comptime directory
   listings and existence checks are not tracked.
2. **Framework and GraphQL provider** (M). `defineSchemaProvider`, the hash
   cache, path confinement, position mapping, and `gql`. Success: GitHub's
   schema loads once per process, call sites expand in under 1 ms warm, a
   misspelled field is a `tsc` error at its position, and saving the schema in
   a real tsserver session re-checks the queries.
3. **Snapshot CLI** (S). GraphQL users with a remote endpoint need it before
   anything else.
4. **OpenAPI provider** (M). Compare `tsc` time and memory with openapi-fetch on
   the same calls.
5. **Move PEP-043 onto the framework** (S).

## Risks

- **The editor may not re-check after a schema is saved.** Wave 1's test drives
  the plugin's script snapshots directly. Whether tsserver asks for them again,
  and so re-reports errors, when only a non-TypeScript file changed is untested.
  Wave 2's success criterion tests it in a real tsserver session.
- **Big schemas slow every cache check.** Each check re-reads and hashes every
  file a macro read. For GitHub's 14.5 MB OpenAPI file that is 5.5 ms (median
  of 10 warm runs), so 100 files calling `api.get` add about 0.55 s to each
  incremental check. Checking modification time and size first (2 µs) and
  hashing only when they differ, or hashing each file once per pass, removes
  most of it. Wave 2 does one of these.
- **Schema size in the editor.** The spike's provider process peaked at
  0.22 GB with GitHub's GraphQL schema loaded. A monorepo with several schemas
  per tsserver project may need eviction.

## Decisions

All four decided by Dean on 2026-12-07.

1. **`gql` returns a `TypedDocumentNode` literal**, so Apollo and urql accept it
   unchanged.
2. **Several schemas: by file path, with a tag per schema as the override.** The
   GraphQL provider reads the project's existing
   [graphql-config](https://the-guild.dev/graphql/config) (`.graphqlrc`), which
   the GraphQL editor extension and graphql-codegen already use:

   ```yaml
   projects:
     github: { schema: schemas/github.graphql, documents: src/github/**/*.ts }
     billing: { schema: schemas/billing.graphql, documents: src/billing/**/*.ts }
   ```

   With one schema, `gql` needs no config. With several, a file's path picks
   its project. A file that uses both writes `` gql.billing`...` ``. A query in a
   file no project covers is an error naming the projects it could belong to.

3. **Custom scalars are mapped in TypeScript, by extending an interface the
   package exports**, not by type names in config strings. A string such as
   `"Date"` would have to be parsed into a type, which the repo's codegen rule
   forbids, and a typo in it would go unchecked.

   ```typescript
   declare module "@typesugar/graphql" {
     interface Scalars {
       DateTime: string; // or Date, if the client parses it
       URI: string;
       BigInt: bigint;
     }
   }
   ```

   The provider emits `Scalars["DateTime"]` as AST, so the checker resolves it
   and a bad mapping is a type error. With several schemas the interface nests
   by project (`Scalars["github"]["DateTime"]`). An unmapped scalar becomes
   `unknown`, and the build warns once, listing every unmapped scalar (GitHub's
   schema declares 13). Separate input and output types can be added later.

4. **The framework stays experimental until the OpenAPI provider ships.**
   `@typesugar/graphql` ships with `defineSchemaProvider` exported but marked
   experimental. Each provider is its own package, so OpenAPI users don't
   install graphql-js. Whether third parties get a stable provider API is
   decided after step 4, when a second provider (call-site functions, no
   template language, much larger schemas) has used it. Not a 1.0 item.

## Open questions

- GraphQL fragments defined in other files: resolution must read live same-pass
  state, not a pre-transform scan (see "Resolving things a macro just generated"
  in CLAUDE.md).
- Async inputs: YAML specs with remote `$ref`s need resolving into a snapshot
  first, or a sync loader.

## Not in scope

Running codegen tools during macro expansion, and network access during a build
or in the editor.
