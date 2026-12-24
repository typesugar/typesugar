# JSDoc Tags and Decorators

Write TypeSugar's attribute macros (`@derive`, `@typeclass`, `@impl`, `@reflect`,
`@adt`, `@hkt`, `@extension`, `@tailrec`, and friends) as JSDoc tags, on every
declaration:

```typescript
import type { Eq, Clone } from "typesugar";

/** @derive(Eq, Clone) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}
```

A tag is a comment, so plain `tsc` never complains about one. Use a decorator only
for an argument that isn't a literal, on a class or a class member:

```typescript
import { invariant } from "@typesugar/contracts";

@invariant((self) => self.balance >= 0)
class Account {
  balance = 0;
}
```

The transformer reads both through the same dispatcher, with the same
`expandAfter` order, opt-outs, error reporting and expansion view.

A declaration can have both, `/** @derive(Eq) */` above `@invariant(...)`. Its
macros run once each, the tags' first unless `expandAfter` says otherwise. A tag
of a macro that the declaration also has as a decorator is documentation:
`/** @reflect so that the form can list its fields */` above `@reflect`. The
exception is `@codec`: a type has one, as a tag or as a decorator, and a second
is an error.

A `@derive` tag needs what it derives imported. The import is what
marks the tag as TypeSugar's: a `/** @derive(Eq) */` in a file that neither
imports nor declares `Eq` is ignored (with a warning, if the file imports
anything else from TypeSugar), so another tool's `@derive` tag is never taken
for TypeSugar's. An import only a tag uses
(`import type { Eq } from "typesugar"`) is not reported as unused by
`typesugar check` or the editor.

## Quick answer

| Target                 | JSDoc `/** @macro */` | Decorator `@macro(expr)`                |
| ---------------------- | --------------------- | --------------------------------------- |
| `class` and members    | ✅                    | Only for an argument that isn't literal |
| `interface`            | ✅                    | ❌ TS1206 under plain `tsc`             |
| `function` declaration | ✅\*                  | ❌ TS1206 under plain `tsc`             |
| `type` alias           | ✅                    | ❌ TS1206 under plain `tsc`             |

\* On a function declaration, JSDoc dispatches only the attribute macros that
target functions, such as `/** @tailrec */`, `/** @extension */`,
`/** @cfgAttr("debug") */` and `/** @effect("io") */`. Any other
macro tag on a function (`/** @typeclass */`, …) is ignored with the warning
"JSDoc macro tag @X is not supported on a function declaration and was
ignored." `@derive` on a function, a `const` or an `enum` is an error,
[TS9102](/errors/TS9102): it only goes on an interface, class or type alias.

On a class member, the tags that run a macro are `@cfgAttr`, `@effect`, `@pure`, `@compiled`, `@fused`
and those of macros that [say so](/writing-macros/attribute-macros#arguments-in-a-jsdoc-tag).
Any other tag on a method or property runs none (`@op`, which `@typeclass` reads, is not a macro).

`/** @extension */` on an `import` declaration is not this macro: it lets the
imported objects supply extension methods
([Extension Objects](./extension-methods.md#extension-objects)).

### A JSDoc tag must start its own comment line

A tag triggers a macro only when it begins a line of the comment directly above the declaration:
`/** @derive(Eq) */` or ` * @derive(Eq)` on its own line. Anywhere else it does nothing, so
documentation can mention macros. In a file that imports typesugar or a macro package, a tag that may
have been meant gives a warning there:

- in a comment above the last one, a macro's tag that starts a line: TypeScript reads only the last
  comment before a declaration. `/** @derive(Eq) */` followed by `/** @codec(2) */` derives nothing, so
  put both tags in one comment;
- later on a line, a tag that has its arguments in parentheses, for a macro that takes them
  ([below](#arguments-in-a-tag)): after text, `/** Dev only. @cfgAttr("debug") */`, or after another
  tag, `/** @pure @effect("io") */`;
- later on a line above an interface, a class or a type alias, a `@derive(Eq)` whose `Eq` the file
  imports or declares.

These never give a warning:

- a tag in backticks, in a fenced code example, or later on a line of an `@example` or `@see`;
- a tag without parentheses that has other text after it on its line, for a macro that doesn't read that text:
  `/** @pure helpers only below this line */`;
- a tag that repeats what runs anyway, from the last comment or from a decorator;
- a tag in a comment that TypeScript doesn't attach to the declaration, such as one on the line of the
  `{` before it: `class A { /** @cfgAttr("debug") */ f() {} }`. Start a new line after the `{`;
- a tag above a `namespace` or an `import`.

An `@example` without a fence ends at the next line-start tag, as in any JSDoc: a ` * @derive(Eq)` line
after an example's code is a real tag, so fence example code that shows one. On a declaration `@derive`
can't apply to (the `const` of a derive macro you are writing), a `@derive(X)` line followed by more text,
`@derive(Read) — derives a Read instance`, is documentation too.

A `@derive` tag's list is the parenthesized names, or the comma-separated names that start the
tag (`@derive Eq, Clone`). Text after the list, on the same line or the lines below it, is
description: a typeclass named there is not derived.

```typescript
import type { Eq } from "typesugar";

/**
 * A 2D point.
 * @derive(Eq)
 */
interface Point {
  x: number;
  y: number;
}

/** @tailrec */
function sum(n: number, acc = 0): number {
  if (n <= 0) return acc;
  return sum(n - 1, acc + n); // compiled to a loop: sum(100000) does not overflow
}
```

### Arguments in a tag

Some macros take arguments in their tag: `@cfgAttr`, `@effect`, `@decidable`, `@codec`, and any macro that
[says so](/writing-macros/attribute-macros#arguments-in-a-jsdoc-tag). They can be string, number and boolean
literals, and objects and lists of them:

```typescript
import "typesugar";
import "@typesugar/type-system";

/** @cfgAttr("debug") */
function dump(): void {}

/** @effect("io", "async") Text after the list is description. */
function save(): void {}
```

Start the list directly after the tag's name. It can run over several lines of the comment.

TypeScript doesn't check a comment, so any other expression is an error at the argument:
a name, a call, a function, a template with `${…}`, `null` or `undefined`. Pass it to a decorator on a
class or class member, or use a function call such as `cfg(condition, value)`. The macro doesn't run
until the error is fixed.

For any other macro, the text after the tag is documentation: `/** @tailrec(see below) */` is
`/** @tailrec */`. `@derive`, `@typeclass`, `@impl`, `@opaque` and `@adt` each read their own text.

## Why TS1206 happens

TypeScript only allows decorators on classes and their members. Anywhere else it reports:

```
error TS1206: Decorators are not valid here.
```

This is a **semantic** check, not a parse error: the decorator still attaches to
the declaration, and the transformer reads it, acts on it and strips it from the
output. TypeSugar suppresses TS1206 for its known macros via a diagnostic
suppression rule, so `typesugar check` and the editor plugin don't show it.

But any consumer of your code that runs **plain `tsc`** — a CI step without the
plugin, a teammate's editor that hasn't installed it, or a downstream library
build — will still surface TS1206, because they don't run TypeSugar's filter.
(Note that `typesugar build` does not gate on TS1206 either; see
[Type Safety](./type-safety.md) and the `check`/`build` split in the
[CLI reference](../reference/cli.md#check).)

Write the macro as a tag instead. [`typesugar fix --code TS1206`](../reference/cli.md#fix) does it for you.

## See also

- [Type Safety](./type-safety.md) — the build / IDE / CI three-layer model
- [Authoring Libraries](./authoring-libraries.md) — publishing code that uses macros
- [Derive Macros](./derive.md) · [Typeclasses](./typeclasses.md) · [Design by Contract](./contracts.md)
