---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

`@adt` is removed. TypeScript didn't know the constructors and guards it generated, so `check` and `build` refused a program that used them.

Write `@derive(Destructure)` on a union whose members have a tag field instead. It generates a constructor for each member, which is a pattern in
`match` too:

```ts
import type { Destructure } from "@typesugar/std";

/** @derive(Destructure) */
type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number };

const c: Shape = Circle(5); // { kind: "circle", radius: 5 }
```

For a guard such as `isCircle(s)`, compare the tag: `s.kind === "circle"`. A member can't be represented by `null` any more, as
`@adt { Empty: null }` did. An `@adt` tag that is still there does nothing.

`@typesugar/macros` no longer exports `adtAttribute` and `deriveAdtTypeRewrite`.
