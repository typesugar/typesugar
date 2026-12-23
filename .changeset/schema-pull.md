---
"@typesugar/transformer": minor
---

`typesugar schema pull <provider>` saves a server's schema to a file for a compile-time schema provider to read. It runs the command in the provider's own package, `@typesugar/<provider>/pull`. Experimental: the first provider, `@typesugar/graphql`, isn't on npm yet.
