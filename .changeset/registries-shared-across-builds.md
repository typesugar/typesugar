---
"@typesugar/core": patch
"@typesugar/macros": patch
---

State a package's `./macros` entry writes is now shared by the CommonJS and ESM builds. A `./macros` entry is loaded with `require()`, so it registered into the CommonJS copy of `@typesugar/core`/`@typesugar/macros` while the transformer read the ESM copy: Result sources and algebras (including fp's Option/Either algebras), generic derivations, syntax-marker fallbacks, diagnostic suppression rules and type rewrite providers registered that way were never seen. They now live on `globalThis`, as the macro registry and instance scanner already did, along with the loaded configuration, the suppression audit mode, the import-suggestion export index, `derived<…>()` outcomes, the resolution scope tracker, and the state the derivation strategies read (so a strategy works whichever build calls it). The built-in derivations are registered by whichever build loads first. New helper: `sharedAcrossBuilds(key, create)` in `@typesugar/core`. Only the built-in derivations write the derivation disk cache.
