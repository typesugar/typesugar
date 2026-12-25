---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
---

Shorter and clearer output, for people and coding agents:

- `typesugar expand` prints the statements the macros changed or added, each with its lines in the source. `--full` prints the whole file, as it did before. `--diff` compares the two texts formatted alike, so it no longer lists every re-indented line. `formatExpansions` gives the same diff.
- When `@derive(Eq)` fails on a `Set`, `Map` or `Record` field, TS9106 gives the declarations to write, such as `/** @impl */ export const eqSetString: Eq<Set<string>> = eqSet(eqString);`. Its help and its fix also reach the contents of an array and a field that can be missing (`at?: Date[]`).
- A resolution trace lists only the fields that failed.
- An `@impl` for a type of a library, such as `Eq<Set<string>>`, no longer warns that it has no companion, and a call outside any function that makes an instance (`eqSet(eqString)`) no longer warns that it isn't specialized (TS9602).
- `expand` and `run` print an error's line and column instead of its offset.
- The `AGENTS.md` section that `typesugar init` writes is half as long, and says that `===` on a derived type needs `import "@typesugar/std/syntax/eq/ops"`. Run `npx typesugar init` again to update yours.
