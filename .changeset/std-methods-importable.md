---
"@typesugar/std": minor
---

The typeclass functions `minBy`, `maxBy` and `product` are now `minByWith`, `maxByWith` and `productWith`. Their old
names belong to the array methods, so `xs.minBy((x) => x.price)` works with `import { minBy } from "@typesugar/std"`.

The members of `MapExt` have the names of the methods: `MapExt.mapMapValues` for `MapExt.mapValues`,
`MapExt.mergeMap` for `MapExt.merge`, and so on. `NumberExt.isFinite` and `isNaN` are `isFiniteNum` and `isNaN_`, and
`DateExt.isBetween` and `clamp` are `isBetweenDates` and `clampDate`.

Every method that std declares on a built-in type can now be imported by its name. 144 of them, such as `take`,
`titleCase`, `toInt` and `getOrDefault`, passed `tsc` and then threw "is not a function".
