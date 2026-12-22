---
"@typesugar/units": minor
---

**Breaking:** `.to(unit)` no longer changes `.value`. It returns the same quantity, printed in the new unit, so `meters(1000).to(kilometers).add(meters(1))` is `1.001 km` (it was `2 km`). Replace `.to(kilometers).value` with `.in(kilometers)`.

`equals` ignores one part in 10¹² by default instead of a fixed `1e-10` SI units, and its tolerance is a quantity: `a.equals(b, millimeters(1))`, not `a.equals(b, 0.001)`. Two infinities of the same sign are equal. ``units`42` `` expands to the new `dimensionless(42)`, a `Unit`, instead of the number `42`. `assertSameDimensions` is removed; it returned `true` for any two units.
