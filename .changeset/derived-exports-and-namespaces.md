---
"@typesugar/macros": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

A type with `@derive` can be a default export, and can be in a namespace. Both could build without an error and then fail when the program ran.

- **Default exports.** `export default Point`, for an interface or a type alias with a derive, was left out of the JavaScript, so `import Point from "./point.js"` failed to load. It is now there, also when it stands above the type, and in `typesugar run`. So are `export default interface Point`, `export default class Point`, `export default Shop.Item` and, in CommonJS, `export = Point`. In `typesugar build`, a default export of an imported type without a derive no longer keeps the import, which failed to load.
- **Namespaces.** Outside `namespace Shop`, the instance of `Shop.Item` was written as `Item.Eq`, which doesn't exist there. It is now `Shop.Item.Eq`, also in another block of the namespace and in another file. A namespace with only types in the source is emitted when a derive gives it a value. `import Item = Shop.Item` and `export import Item = Shop.Item` work too.
- **`check`** no longer reports errors for these that the build doesn't have, such as TS2339 and TS2708 on `Shop.Item.Eq`, and TS1284 on `export default Point` under `verbatimModuleSyntax`. The same for a derived type that is used whole as a value, `{ Point }` or `show(Point)` (TS2693), and for the constructors of a union in a namespace, `Shop.Circle(1)`. With `noUnusedLocals`, it no longer says that an imported constructor of a derived type is unused.
- **`check` now reports** a constructor that is called through `import type { Point }` (TS2693). It isn't there at run time, and only `check --strict` said so.
