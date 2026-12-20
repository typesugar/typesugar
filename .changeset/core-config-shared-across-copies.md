---
"@typesugar/core": patch
---

The configuration state (`config.get`/`set`/`load`/`runWith`) is shared by the ESM and CJS copies of `@typesugar/core` in one process, as the macro registry already was. The macro loader `require()`s macro packages, which load the CJS copy, so a `config.set()` (or `@typesugar/contracts`' `setContractConfig`) made through the ESM copy before the first transform used to be invisible to the macros.
