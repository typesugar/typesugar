---
"@typesugar/units": minor
"@typesugar/math": minor
---

`<`, `>`, `<=` and `>=` on two units now compare their SI values. They compared the printed text, so `meters(10) < meters(9)` was true. `Number(unit)` and `+unit`, which were `NaN`, also give the SI value. The new `.in(unit)` returns a quantity as a number: `meters(1500).in(kilometers)` is `1.5`. `pounds` uses the exact 0.45359237 kg (it was 0.453592), and a temperature made with `celsius` or `fahrenheit` prints without float noise. `.to(fahrenheit)` is slightly more exact. A unit of your own with an offset prints its digits exactly too. The `units` macro no longer reports an error when a local variable has a unit constructor's name. `@typesugar/math` re-exports these units, so the changes apply there too.
