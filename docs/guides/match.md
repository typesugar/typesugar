# Pattern Matching (object form)

> **Retired.** Write the chain, `match(value).case(…).then(…)`, in new code. `typesugar fix --code TS9232` rewrites
> the calls it can: see [TS9232](../errors/TS9232.md).

Dispatch on a discriminated union with `match(value, handlers)`. For guards and
structural patterns, use the fluent `match().case()` API, or its statement
form `match: switch`, in [Pattern Matching](./pattern-matching.md).

## Quick Start

```bash
npm install @typesugar/std
```

```typescript
import { match } from "@typesugar/std";

type Result<T, E> = { kind: "Ok"; value: T } | { kind: "Err"; error: E };

const message = match(result, {
  Ok: ({ value }) => `Got ${value}`,
  Err: ({ error }) => `Failed: ${error}`,
});
```

## Features

- **Type narrowing** — each handler receives the exact variant
- **Default case** — `_` catches every variant without its own handler
- **Compiles to a conditional chain** — where the types show that every value is matched on the same
  property. Otherwise the call stays as written, and `match` runs as an ordinary function

A variant with no handler is a compile error, unless there is a `_` handler
([TS9226](../errors/TS9226.md)):

```typescript
match(result, { Ok: ({ value }) => `Got ${value}` });
// error TS9226: Non-exhaustive match — missing variants: "Err" (discriminant: "kind")
```

The check covers every literal in the type of the value or of its discriminant, and a value that can be
`null` or `undefined` (handlers named `null` and `undefined`). There is no check, and a value with no
handler throws at run time, for:

- a type with no list of values: a `string`, a `number`, `any` or `{}`
- a mix of objects and primitives, or an object type with an index signature by string
- a value whose type is a type parameter, in the places where TypeScript keeps it as one
- a discriminant that isn't known at compile time (a third argument that is a union or a `string`)
- `null` and `undefined` in a project without `strictNullChecks`, where types don't mention them

Add a `_` handler there.

The conditional chain reads the discriminant once (`const _k = _m.kind`), calls a handler
with no parameters without an argument, and type-checks under `strict: true`
(expanded-output type checking). It needs handlers that are functions written in place, or names of
functions whose types take a parameter; a call that builds a handler (`{ a: make("a") }`) also stays as written.

## Usage

### Basic Pattern Matching

Each handler receives its variant, and the result is the union of what the handlers return:

```typescript
type Shape =
  | { kind: "circle"; radius: number }
  | { kind: "rectangle"; width: number; height: number }
  | { kind: "triangle"; base: number; height: number };

const area = match(shape, {
  circle: (s) => Math.PI * s.radius ** 2,
  rectangle: (s) => s.width * s.height,
  triangle: (s) => (s.base * s.height) / 2,
});
```

### Other discriminant names

`match` finds the discriminant itself when it has a common name. For each value it takes the first
of `kind`, `_tag`, `type`, `ok`, `status`, `tag`, `variant`, `action`, `event`, `case`, `state`, `name` and
`nodeType` whose value has a handler, and a `_` handler counts for any value:

```typescript
type Event = { type: "click"; x: number } | { type: "key"; key: string };

const label = match(event, { click: (e) => `at ${e.x}`, key: (e) => e.key });
```

Pass the property's name as the third argument when:

- it has another name. Without it only a `_` handler can run (a warning), and with no `_` handler the
  call is a compile error, or a warning if one of the names above is there too, as a plain `string`:

  ```typescript
  type Op = { op: "add"; by: number } | { op: "reset" };

  const next = match(op, { add: (o) => n + o.by, reset: () => 0 }, "op");
  ```

- the tag can be missing or null, and `undefined` or `null` has a handler:
  `match(value, { a: f, undefined: g }, "kind")`
- there is a `_` handler, and an earlier property in the list isn't the discriminant (a warning says so)

With only the handlers `true` and `false`, and none of the listed properties matching, `match` takes the
value's first boolean property. Plain `tsc` needs its name when the type has one of the listed
properties as well.

### Default Case

```typescript
const name = match(shape, {
  circle: () => "circle",
  _: () => "polygon", // matches rectangle, triangle
});
```

## Exhaustiveness and MatchError

Both forms check exhaustiveness at compile time. In the fluent `match().case().then().else()` API (see [Pattern Matching](./pattern-matching.md)), missing cases produce a [TS9226](../errors/TS9226.md) error (e.g. `Non-exhaustive match — missing cases: "green", "blue"`). When the arms can't be shown to cover the value, the generated code ends in a throw of `MatchError` with the unmatched value on `.value` (see [Runtime Safety Net](./pattern-matching.md#runtime-safety-net)).

## Learn More

- [PEP-008: Pattern Matching](https://github.com/typesugar/typesugar/blob/main/peps/PEP-008-pattern-matching.md) — Fluent API, exhaustiveness, MatchError, full pattern catalogue
- [API Reference](/reference/packages#std)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/std)
