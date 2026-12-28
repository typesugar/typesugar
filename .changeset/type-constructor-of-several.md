---
"@typesugar/macros": patch
"typesugar": patch
---

An instance of a typeclass that takes a type constructor and another type, such as `/** @impl MonadError<OptionF, string> */`, is no longer refused with "Cannot resolve type constructor `OptionF, string`" (TS9305).
