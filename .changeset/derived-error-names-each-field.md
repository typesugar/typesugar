---
"@typesugar/core": patch
---

The explanation of TS9107 says that each field that can't be derived needs an instance: `derived<Eq<Feature>>()` needs an `Eq` for `Geometry` as well as for
`GeoJsonProperties`.
