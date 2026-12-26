---
"@typesugar/core": patch
"@typesugar/macros": patch
"@typesugar/transformer-core": patch
---

The check of the expanded code (`check --strict`, `--check=expanded`, and `check` and `build` with TypeScript 7.1) no longer
reports errors about valid `compose` and `pipe` calls:

- `compose(f, g)` gives the function it makes a parameter type, the one `g` takes, and optional where `g`'s is. Without it,
  that was TS7006, "Parameter implicitly has an 'any' type". Where `g` takes nothing, the parameter is an optional `any`.
- `compose` takes functions with no parameter, or more than one, as it does as written. That was "Expected 0 arguments, but
  got 1" (TS2554).
- `pipe(…)` is read as the call you wrote, so `pipe(1, () => 3)` is right, and the same for `compose(…)` in a JavaScript file, which
  can't hold the types.
- An error about a whole expansion is reported at the call it came from, not at the first name in it, so an `@ts-expect-error`
  above a call that takes a `compose(…)` or `pipe(…)` over several lines finds it.
- An error about an argument without a name in it, such as `() => {}`, is reported at that argument, also in a call of an
  extension method, and in the editor.
- `pipe(cents, show)`, where `show` takes any object with a `value`, is reported as reading an `@opaque` value as an object
  (TS9230), as `show(cents)` is. So is any other call that hands a value on to a function beside it. An overload, or a type
  in a union, that takes the value makes the call right.
