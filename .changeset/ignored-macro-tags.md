---
"@typesugar/transformer-core": minor
---

A macro's JSDoc tag that runs nothing because of where it stands now gives a warning for every macro. Until now only a tag with literal arguments did, such as `@cfgAttr("debug")`:

```ts
/** @derive(Eq) */ // warning: @derive(...) is ignored here: TypeScript reads only the last of the comments above a declaration.
/** @codec(2) */
export interface User {
  name: string;
}
```

`@derive(Eq)` after other text on its line, `/** @typeclass @derive(Eq) */`, gives one too. Put each tag on a line of its own in the comment directly above the declaration.
