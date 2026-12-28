---
"@typesugar/macros": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
---

`check` and `build` report wrong uses of what a derive makes. They say of a companion (`Point.Eq`) or a derived constructor (`Point(1)`) what TypeScript says of one written by hand below the type, in the file that uses it and in each file that imports one, directly or through others. A program with one of these mistakes passed until now:

- **A wrong use of the value**: a wrong argument (`Point.Eq.equals(1, 2)`, `Circle("one")`), a member that isn't there (`Point.Eq.none`), `const n: number = Point`, or a constructor called through `import type { Point }` (TS1361), which isn't there at run time. The same goes for what is made from it, in another file too: `const s: string = origin()`, for `const origin = () => Point(0)`.
- **An operator or an extension on what is made from it**: `Point(1) + Point(2)`, `Point(1) === Point(2)`, `Point(1).norm()`. The macros need a type before the value has one, so these threw or gave a wrong value. So did one that got the instance of another type, as in `pick(Point(1)) === pick(Point(2))` for a `pick` with overloads. The error says to give the value a variable with a type. "Values Made from a Derived One" in the derive guide has the details, and the few forms that aren't found yet.
- **Another value with the type's name**: `const Point = 1`, `function Point() {}` or an imported `Point` beside `/** @derive(Eq) */ interface Point`, a `static Eq` in a class that derives `Eq`, or a default export of that name (TS2652). Most of these built, and then failed to load or lost one of the two.
- **A value that the derived one hides**: with a derived `Item` in `namespace Shop`, a bare `Item` in any block of `Shop` is the companion, not the file's `const Item`, and with a derived `Map`, `new Map()` in that file is an error. `typesugar build` kept the file's value in another block of the namespace, unlike `typesugar run`.
- **An operator that is switched off** (`"use no typesugar operators"`) on a type that derives its typeclass: `p + q` is TS2365, as TypeScript says.

They no longer report errors that the build doesn't have: TS2339 and TS2708 on `Shop.Item.Eq`, TS2693 on `{ Point }` and `show(Point)`, TS1284 on `export default Point` under `verbatimModuleSyntax`, TS2305 on a constructor imported through an `export *`, and, with `noUnusedLocals`, TS6133 on an imported constructor of a derived type.
