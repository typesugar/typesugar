# Pattern Matching (object form)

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
- **Compiles to a conditional chain** — the transformer inlines the dispatch; without it,
  `match` runs as an ordinary function with the same behaviour

A variant with no handler is a compile error, unless there is a `_` handler
([TS9226](../errors/TS9226.md)):

```typescript
match(result, { Ok: ({ value }) => `Got ${value}` });
// error TS9226: Non-exhaustive match — missing variants: "Err" (discriminant: "kind")
```

The check covers every literal in the type of the value or of its discriminant, and `null` and
`undefined` (handlers named `null` and `undefined`). There is no check, and a value with no handler
throws at run time, for:

- a type with no list of values: a `string`, a `number`, `any`, or a type parameter with no constraint
- a mix of objects and primitives
- a discriminant that isn't known at compile time (a third argument that is a union or a `string`)

Add a `_` handler there.

The inlined dispatch reads the discriminant once (`const _k = _m.kind`), calls a handler
with no parameters without an argument, and type-checks under `strict: true`
(expanded-output type checking).

## Usage

### Basic Pattern Matching

Handlers are typed from a `kind` discriminant, and the result is the union of what they return:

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

For a union tagged by another property, pass its name as the third argument. Each handler
receives its variant:

```typescript
type Event = { type: "click"; x: number } | { type: "key"; key: string };

const label = match(event, { click: (e) => `at ${e.x}`, key: (e) => e.key }, "type");
```

Without the third argument, `match` looks for the discriminant itself. For each value it takes the first
of `kind`, `_tag`, `type`, `ok`, `status`, `tag`, `variant`, `action`, `event`, `case`, `state`, `name` and
`nodeType` whose value has a handler, and a `_` handler counts for any value. Missing handlers are still
reported, but the handlers' parameters are `any`.

With only the handlers `true` and `false`, and none of those properties matching, it takes the value's
first boolean property.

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
