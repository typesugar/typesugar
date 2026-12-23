# PEP-067: Schema Providers — Compile-Time Types from Schemas

**Status:** In Progress. Not a 1.0 item. Steps 1 to 4 are implemented:
[#115](https://github.com/typesugar/typesugar/pull/115),
[#157](https://github.com/typesugar/typesugar/pull/157),
[#162](https://github.com/typesugar/typesugar/pull/162) and
[#168](https://github.com/typesugar/typesugar/pull/168). Steps 5 and 6 are not started.
`@typesugar/schema-provider` and `@typesugar/graphql` are private, not on npm
(Decision 5).
**Flow diagram:** [PEP-067-schema-providers-flow.html](PEP-067-schema-providers-flow.html)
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
// RepoStars: TypedDocumentNode<{ repository: { name: string; stargazerCount: number } | null },
//                               { owner: string; name: string }>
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

A provider package declares, in its `./macros` entry, with `defineSchemaProvider`
from `@typesugar/schema-provider` (Decision 4):

```typescript
defineSchemaProvider({
  name: "gql",
  module: "@typesugar/graphql",
  description: "A GraphQL document, checked against the project's schema",
  // which files hold the schema, for the project a call site belongs to (Decision 2)
  inputs: (site) => findProject(site),
  // sync; called once per process for the same contents
  load: (files) => buildSchema(files.map((f) => f.text).join("\n")),
  // per call site: validate and emit AST, or throw SchemaError with a source position
  expand: (schema, site, inputs) => ...,
});
```

The framework owns what every provider would otherwise repeat:

1. **Reading and dependency registration.** Each input file is read once and
   recorded with `ctx.addDependency` (Wave 1), so the transform cache, the
   bundler plugin, `typesugar watch` and the language service re-expand the
   call sites that read it when it changes.
2. **Path confinement.** Schema paths come from config, so the framework
   applies the check `include.ts` applies to its arguments: no absolute paths,
   nothing outside the repository (the nearest directory with a `.git`), or
   outside the project when there is no repository. The repository, so that
   packages of a monorepo can share a schema.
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
typesugar schema pull graphql --url https://api.example.com/graphql \
  --out schemas/api.graphql
```

The command belongs to the provider: `typesugar schema pull <name>` runs
`@typesugar/<name>/pull` from the project, so the CLI depends on no schema
language.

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

1. **Dependency registration** (S, done in #115).
   `ctx.addDependency`; the transform cache, bundler plugin, `typesugar watch`
   and language service re-expand a file when a file its macros read changes.
   Limits: the editor sees an edit once it is saved, and comptime directory
   listings and existence checks are not tracked.
2. **Framework and GraphQL provider** (M, done in #157). `@typesugar/schema-provider` with
   `defineSchemaProvider`, the hash cache, path confinement and position
   mapping; `@typesugar/graphql` with `gql`, graphql-config loading, path-based
   project selection and scalar mapping (Decisions 1–3). Success:
   - GitHub's schema loads once per process, call sites expand in under 1 ms
     warm, and a misspelled field is a `tsc` error at its position.
   - Apollo Client's and urql's `useQuery` infer result and variable types from
     the emitted `TypedDocumentNode`, and nothing is imported at run time.
   - With two projects, each file's queries are checked against its own
     project's schema; a file matching no project, or two, is an error.
   - A mapped scalar has the mapped type; an unmapped one is `unknown` with one
     build warning listing it; a mapping added afterwards changes the type at
     the next check without re-expanding.
   - Editing the graphql-config file re-expands the files that use `gql`.
   - Saving the schema in a real tsserver session re-checks the queries.
     (This found two bugs in Wave 1, fixed in #115: tsserver kept the old
     expansion when a request arrived before its file watcher, or when the save
     landed while a request was being answered.)
   - With 100 files using `gql` on GitHub's schema, a check after an edit that
     leaves the schema unchanged does not re-hash it (Risks).
3. **`gql.<project>`** (S, done in #162). A tagged-template macro that sets
   `memberTags` also handles a member of its tag: the macro resolves from the
   object's symbol (`gql`) and reads the member's name as the project. Any other
   macro is unaffected. `gql` is typed
   `GqlTag & { readonly [project: string]: GqlTag }`, so a project that exists
   only in graphql-config type-checks with no generated declaration to go
   stale; the macro checks the name against the config. Success:
   `` gql.billing`...` `` in a file that belongs to `github` is checked against
   the billing schema, and `` gql.unknownProject`...` `` is an error at the call
   site naming the configured projects. A project that sets
   `noPropertyAccessFromIndexSignature` writes `` gql["billing"]`...` ``, which
   that option asks for everywhere else too, so no error is suppressed.
4. **Snapshot CLI** (S, done in #168). `typesugar schema pull graphql` asks a
   server for its schema by introspection and writes it as sorted SDL. Success: a
   pulled file types queries as a hand-written one does, pulling an unchanged
   schema leaves the file alone, a failed pull leaves the old file, and headers
   never follow a redirect to another address. Until `@typesugar/graphql` is on npm,
   the command says so where the package isn't installed.
5. **OpenAPI provider** (M). Compare `tsc` time and memory with openapi-fetch on
   the same calls.
6. **Move PEP-043 onto the framework** (S).

## Risks

- **A query's exact types are missing from the default check.** `--check=source`
  reads the source as written, where a query is `TypedDocumentNode<any, any>`.
  A type error that depends on a result appears in the editor and under
  `--check=expanded`; an error in the query appears in every mode. The guide
  tells users to run the expanded check in CI.
- **Big schemas slow every cache check.** Hashing GitHub's 14.5 MB OpenAPI file
  takes 5.5 ms (median of 10 warm runs), once per file that reads it. Step 2
  keeps each file's hash and reads the file again only when its size or times
  change (2 µs).
- **Large input types.** Input types that refer to many others would expand
  without a useful bound. A recursive occurrence is `unknown`, and a query's
  input types stop at 2,000 fields with a warning.
- **Schema size in memory.** The spike's provider process peaked at 0.22 GB
  with GitHub's GraphQL schema loaded. Each process keeps every schema it has
  loaded: a tsserver project in the editor, and in the pipeline the CLI or
  bundler plugin, which loads every schema the build touches. A monorepo with
  several schemas may need eviction.

## Decisions

Decided by Dean, 1 to 4 on 2026-12-07 and 5 on 2026-12-23.

1. **`gql` returns a `TypedDocumentNode` literal**, so Apollo and urql accept it
   unchanged. The emitted type is
   `import("@typesugar/graphql").TypedDocumentNode<...>`. An import type is always
   erased and can't clash with a name in the file, so no type-only form of
   `ctx.ensureImport` is needed.
2. **Several schemas: by file path, with a tag per schema as the override.** The
   GraphQL provider reads the project's existing
   [graphql-config](https://the-guild.dev/graphql/config) (`.graphqlrc`), which
   the GraphQL editor extension and graphql-codegen already use:

   ```yaml
   projects:
     github: { schema: schemas/github.graphql, documents: src/github/**/*.ts }
     billing: { schema: schemas/billing.graphql, documents: src/billing/**/*.ts }
   ```

   A file's path picks its project: the one whose `documents` or `include`
   globs match it. A file that matches none, or more than one, is an error
   naming the candidate projects. typesugar does this matching itself:
   graphql-config's `getProjectForFile` returns the first match in config order
   and falls back to a project with no globs (graphql-config 5.1.8,
   `esm/config.js`). With one project, every file belongs to it. A file that
   uses a second schema writes `` gql.billing`...` `` (step 3).

   graphql-config is required. For one schema it is a one-line
   `.graphqlrc.yml`, and graphql-config names the project `default`:

   ```yaml
   schema: schemas/github.graphql
   ```

   The supported subset:
   - Data-file configs only: `.graphqlrc` and its YAML and JSON forms. A `.ts` or
     `.js` config is an error, since loading it would run code in the editor.
     typesugar reads the file format itself instead of depending on the
     `graphql-config` package, which brings 97 others, mostly to fetch URLs and
     run code configs.
   - Local file schemas only, as a path or a glob, with every matched file a
     dependency. A URL schema is an error pointing at `typesugar schema pull`
     (step 4), since it would make network calls at compile time. A file added
     to a glob is picked up when the call site next re-expands, because Wave 1
     doesn't track directory listings.
   - The config file is a dependency of every file that uses `gql`, so
     editing it re-expands them (Wave 1).

3. **Custom scalars are mapped in TypeScript, by extending an interface the
   package exports**, not by type names in config strings. A string such as
   `"Date"` would have to be parsed into a type, which the repo's codegen rule
   forbids, and a typo in it would go unchecked.

   ```typescript
   declare module "@typesugar/graphql" {
     interface Scalars {
       github: {
         DateTime: string; // or Date, if the client parses it
         URI: string;
         BigInt: bigint;
       };
     }
   }
   ```

   The interface always nests by project name (`default` for a single unnamed
   project), so adding a second schema doesn't change existing code. For each
   scalar the provider emits, as AST,
   `Scalars extends { github: { DateTime: infer T } } ? T : unknown`. Indexing
   (`Scalars["github"]["DateTime"]`) would be a type error on an unmapped key.
   Because the emitted type refers to the interface instead of copying the
   mapping, a mapping added later takes effect at the next type check, with no
   re-expansion and no stale cache. An unmapped scalar becomes `unknown`, and
   the build warns once, listing every unmapped scalar (GitHub's schema
   declares 13). Separate input and output types can be added later.

4. **The framework stays experimental until the OpenAPI provider ships.**
   `defineSchemaProvider` lives in its own package, `@typesugar/schema-provider`,
   marked experimental. `@typesugar/macros` is not used because every
   `typesugar` install depends on it, so an experimental API there would ship to
   all users and tie its changes to that package's releases. Each provider is
   its own package depending on it, so OpenAPI users don't install graphql-js.
   Whether third parties get a stable provider API is decided after step 5,
   when a second provider (call-site functions, no template language, much
   larger schemas) has used it. Not a 1.0 item.

5. **Both packages stay `private` until an OpenAPI provider has been built on the
   framework** (step 5). The code is on `main` and tested in CI before then. The CLI,
   the transform cache and the editor support for files macros read ship as usual.

## Open questions

- Async inputs: YAML specs with remote `$ref`s need resolving into a snapshot
  first, or a sync loader.

## Not in scope

Running codegen tools during macro expansion, and network access during a build
or in the editor.
