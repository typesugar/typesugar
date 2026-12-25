---
"@typesugar/macros": patch
---

`typesugar check` and the editor no longer report false errors on the names that a `match` arm binds, in both the `match()` chain and `match: switch`:

- a name that resembles a global: `case { kind: "link", url, progress }:` gave "Cannot find name 'url'. Did you mean 'URL'?" (TS2552), and `module` or `test` asked for the types of Node or a test runner (TS2591, TS2593);
- the wildcard `_`, in `.case([_, n])` and `.case(_)`;
- the parameter of a callback on a bound name, or on the value of a match made from one: `.case({ kind: "table", rows }).then(rows.map((row) => …))` gave "Parameter 'row' implicitly has an 'any' type" (TS7006);
- a variable with the name an arm binds: `const rows = match(b).case({ kind: "table", rows }).then(rows).else([])` (TS7022, TS7023).

The arms are still checked in the expansion, against the types the names have there, so a real error in one is still reported.
