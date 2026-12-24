---
"@typesugar/core": patch
---

The explanation of TS9107 says that each field without an instance needs one: `derived<Eq<Feature>>()` needs an `Eq` for `Geometry` as well as for
`GeoJsonProperties`.
