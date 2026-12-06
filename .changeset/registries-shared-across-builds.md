---
"@typesugar/core": patch
"@typesugar/macros": patch
---

Registries a package's `./macros` entry writes are now shared by the CommonJS and ESM builds. A `./macros` entry is loaded with `require()`, so it registered into the CommonJS copy of `@typesugar/core`/`@typesugar/macros` while the transformer read the ESM copy: Result sources and algebras (including fp's Option/Either algebras), generic derivations, syntax-marker fallbacks, diagnostic suppression rules and type rewrite providers registered that way were never seen. They now live on `globalThis`, as the macro registry and instance scanner already did. New helper: `sharedAcrossBuilds(key, create)` in `@typesugar/core`.
