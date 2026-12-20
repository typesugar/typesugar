---
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
---

`typesugar check`, `build` and `watch` accept `--check=expanded` (PEP-060 item 3 W1, opt-in): type-check the expanded
program instead of the source as written, with no diagnostic suppression rule, and report each error where it was
written. An error only in macro-generated code is reported at the macro call, with the expanded code as related
information; an error a macro's own error caused is not repeated; `@ts-expect-error` and `@ts-ignore` apply as written;
`--verbose` lists every error not reported, with the reason. `--strict` and `--strict=incremental` are now aliases of
it, and `build --emit-expanded <dir>` writes the expanded text of every source file. The default check is unchanged.
`--strict` errors in generated code used to be reported in the expanded code; they are now at the macro call.

`build` on a project whose tsconfig sets `noEmit` now expands and checks the project as `check` does; it used to run no
macros and report only the source's own errors. With `noEmitOnError`, `build --check=expanded` writes nothing while it
reports an error and writes the JS once it reports none.
