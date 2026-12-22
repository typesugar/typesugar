---
"@typesugar/mapper": minor
---

Breaking: mappings that lost data, or gave a value the target type doesn't allow, are now compile errors:

- a target that is a union, a type parameter, an array, not an object, or has an index signature, and a target type that nothing names (`transformInto(x)`);
- `ignore.target` for a required field;
- `null` mapped to a target that accepts only `undefined`, or the reverse, in `nested` and `collections`;
- a required field read by `renamePaths` through an optional parent;
- a private or protected source field, outside its class;
- a field keyed by a symbol;
- a field with a `renamePaths` rule and a `nested`, `collections` or `rename` rule that contradicts it;
- an optional field below a `renamePaths` target that nothing maps.

Breaking: an expression in `const` runs once per call, not once per array element. `await` works there.

Breaking: with `rename: { a: "b" }` and `renamePaths` below `a`, the remaining fields come from `b`, not from a source field that is also called `a`.

Breaking: the `PathOf` type is removed. It never restricted the paths.

A nullable target (`transformInto<From, To | undefined>`) and arrays with nullable elements now map their fields.
