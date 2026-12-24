---
"@typesugar/transformer-core": minor
---

A macro's JSDoc tag in a comment above the last one runs nothing, because TypeScript reads only the last comment before a declaration. In a file that uses typesugar this is now a warning for the tag of any macro. Until now it was one only for a tag with literal arguments, such as `@cfgAttr("debug")`:

```ts
/** @derive(Eq) */ // warning: @derive(...) is ignored here: TypeScript reads only the last of the comments above a declaration.
/** @codec(2) */
export interface User {
  name: string;
}
```

On a type, `@derive(Eq)` after other text on its line, `/** @typeclass @derive(Eq) */`, gives one too. Put each tag on a line of its own in the comment directly above the declaration.
