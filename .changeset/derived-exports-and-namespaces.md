---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

A type with `@derive` can be a default export, and can be in a namespace. Both could build without an error and then fail when the program ran.

- **Default exports.** `export default Point`, for an interface or a type alias with a derive, was left out of the JavaScript, so `import Point from "./point.js"` failed to load. It is now there, also when it stands above the type, and in `typesugar run`. So are `export default interface Point`, `export default class Point`, `export default Shop.Item` and, in CommonJS, `export = Point`. In `typesugar build`, a default export of an imported type without a derive no longer keeps the import, which failed to load.
- **Namespaces.** Outside `namespace Shop`, the instance of `Shop.Item` was written as `Item.Eq`, which doesn't exist there. It is now `Shop.Item.Eq`, also in another block of the namespace and in another file. A namespace with only types in the source is emitted when a derive gives it a value. `import Item = Shop.Item` and `export import Item = Shop.Item` work too.
- **`check`** says of a file that uses such a value what TypeScript says of one where you wrote the value by hand below the type. It no longer reports errors that the build doesn't have, such as TS2339 and TS2708 on `Shop.Item.Eq`, TS2693 on `{ Point }` and `show(Point)`, TS1284 on `export default Point` under `verbatimModuleSyntax`, and TS2305 on a constructor imported through an `export *`. With `noUnusedLocals`, it no longer says that an imported constructor of a derived type is unused.
- **`check` now reports wrong uses** of companions and constructors that only `check --strict` said before: a wrong argument (`Point.Eq.equals(1, 2)`, `Circle("one")`), a member that isn't there (`Point.Eq.none`), `const n: number = Point`, and a constructor called through `import type { Point }` (TS1361), which isn't there at run time. The same goes for what is made from such a value, in another file too (`const s: string = origin()`, for `const origin = () => Point(0)`). A program with such a mistake passed `check` until now and gets an error.
- **A value with the name of a type that derives** (`const Point = 1` beside `/** @derive(Eq) */ interface Point`) is an error in `check` and `build`. It built, and failed to load.
- **A derived value hides a value of its name from further out**, as one written by hand does: with a derived `Item` in `namespace Shop`, a bare `Item` in any block of `Shop` is the companion, not the file's `const Item`. `typesugar build` kept the file's value in another block, unlike `typesugar run`. `check` now reports what doesn't fit, also `new Map()` in a file with a derived `Map` of its own.
- **A derive in a `declare namespace`** makes nothing, because nothing of it is there at run time. `check` reports a use of it.
- **A derive that is switched off** (`"use no typesugar"`, or `// @ts-no-typesugar derive` on the line) makes nothing for another file either. `summon<Eq<Off>>()` there became `Off.Eq`, which nothing makes, and threw when it ran. It now derives the instance where it is called, with warning TS9009.
- **`check --strict`** reports one unused name of several (`import { used, unused }`, `const used = 1, unused = 2`) at that name, and no longer says that all of them are unused. An import that only the tag of a failed `@derive` names isn't reported as unused beside the failure.
