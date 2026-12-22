---
"@typesugar/units": minor
---

`<`, `>`, `<=` and `>=` on two units now compare their SI values. They compared the printed text, so `meters(10) < meters(9)` was true. The new `.in(unit)` returns a quantity as a number: `meters(1500).in(kilometers)` is `1.5`. `pounds` uses the exact 0.45359237 kg (it was 0.453592), and Celsius and Fahrenheit print without float noise. The `units` macro no longer reports an error when a local variable has a unit constructor's name.
