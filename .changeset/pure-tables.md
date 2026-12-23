---
"@typesugar/core": patch
"@typesugar/type-system": patch
"@typesugar/contracts": patch
---

`@pure` reports a write to a row of a table when another array may have got into the table through a method that returns it (`d.reverse().push(row)`, `d.sort().unshift(row)`) or hands it to a callback (`d.forEach((_, i, all) => all.push(row))`).
