---
"@typesugar/macros": patch
"@typesugar/transformer": patch
"@typesugar/transformer-core": patch
---

A type with `@derive` can be a default export, and can be in a namespace. Both could build without an error and then fail when the program ran.

- **Default exports.** `export default Point`, for an interface or a type alias with a derive, was left out of the JavaScript, so `import Point from "./point.js"` failed to load. It is now there, also when it stands above the type, and in `typesugar run`. So are `export default interface Point`, `export default class Point`, `export default Shop.Item` and, in CommonJS, `export = Point`. In `typesugar build`, a default export of an imported type without a derive no longer keeps the import, which failed to load.
- **Namespaces.** Outside `namespace Shop`, the instance of `Shop.Item` was written as `Item.Eq`, which doesn't exist there. It is now `Shop.Item.Eq`, for an operator too, also in another block of the namespace and in another file. A file that has a `Shop.Item` without importing `Shop`, from a function it calls, gets the import for a method, `extend` or `= implicit()`, and not for an operator. If the namespace or the module doesn't export the type, the error names what to export. A namespace with only types in the source is emitted when a derive gives it a value. `import Item = Shop.Item` and `export import Item = Shop.Item` work too.
- **A derive in a `declare namespace`** makes nothing, because nothing of it is there at run time.
