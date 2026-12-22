---
"@typesugar/mapper": minor
---

Breaking: mappings that lost data, or gave a value the target type doesn't allow, are now compile errors:

- a target that is a union, a type parameter or a mapped type over one (`Partial<T>`), an array, a function, not an object, or has an index signature, and a target type that nothing names (`transformInto(x)`);
- `ignore.target` for a required field;
- `null` mapped to a target that accepts only `undefined`, or the reverse, in `nested` and `collections`;
- a required field read by `renamePaths` through an optional parent;
- a private or protected source field, outside its class, and any `#private` field;
- a field keyed by a symbol;
- a field with a `renamePaths` rule and a `nested`, `collections` or `rename` rule that contradicts it, or with `renamePaths` rules for the whole field and for a path below it;
- an optional field below a `renamePaths` target that nothing maps.

Breaking: for `transformArrayInto` and `collections`, an expression in `const`, or one that creates a `compute` function (`compute: { id: makeCounter() }`), runs once, not once per element: before the elements are mapped, and before the other fields of the object that holds the array. It runs even when the array is empty or absent.

`await` and `yield` work in `const` and `compute` expressions. In a call that uses one and has a `collections` rule or a source that isn't a plain variable, all `const` expressions run before the fields are read.

Breaking: with `rename: { a: "b" }` and `renamePaths` below `a`, the remaining fields come from `b`, not from a source field that is also called `a`.

Breaking: the `PathOf` type is removed. It never restricted the paths.

A nullable target (`transformInto<From, To | undefined>`) and arrays with nullable elements now map their fields.
