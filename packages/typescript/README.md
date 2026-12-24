# @typesugar/typescript

The TypeScript 6 compiler API that typesugar's packages share. You don't install this yourself.

A macro runs inside the compiler, and TypeScript 7 has no JavaScript API for one. So typesugar brings
TypeScript 6 with it, and a project can use another version as its own `typescript`.

`@typesugar/core` depends on the real `typescript@^6`. Every other package installs this one under the
name `typescript`, and it forwards to core's:

```json
"dependencies": { "typescript": "npm:@typesugar/typescript@0.5.0" }
```

So there is one compiler, however many typesugar packages a project has. If each of them depended on
`typescript@^6` itself, npm would install a copy for each one next to a project's TypeScript 7.
Microsoft's `@typescript/typescript6` avoids that too, but in npm its `tsc` command replaces the
project's.

Those packages ask for exactly this version, and it asks for exactly core's, as they do. With a range, a
project that hasn't updated yet would get the next release of this package, and with it a second core
and compiler for each package.

This package's version must never be one that core's `typescript@^6` range accepts. npm compares only
versions when it reuses an installed package, not names, so core would get this package, which
forwards to core.
