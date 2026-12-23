# Refined Types Integration

The contracts prover uses refinement types: a parameter typed `Positive` gives it the fact `x > 0`, so a check that the fact proves can be removed at compile time.

A refined type states its facts as JSDoc tags on its own declaration. The prover reads them through the type checker at build time, so there is nothing to import or register, and a refined type keeps its facts under a renamed import or a local alias.

## Quick Start

```bash
npm install @typesugar/contracts @typesugar/type-system
```

```typescript
import "@typesugar/contracts/syntax"; // turns on requires: / ensures: blocks
import type { Positive } from "@typesugar/type-system";

function add(a: Positive, b: Positive): number {
  requires: {
    a > 0 && b > 0;
  } // Proven by type (with proveAtCompileTime)
  ensures: {
    result > 0;
  } // Checked at runtime: the prover has no facts about `result`
  return a + b;
}
```

Proof elision is opt-in: set `contracts.proveAtCompileTime: true` (or `TYPESUGAR_CONTRACTS_PROVE_AT_COMPILE_TIME=1`). See the [Contracts Guide](/guides/contracts#activation) for activating the contract syntax.

## Built-in Refined Types

The refined types in `@typesugar/type-system` carry their facts in the package's published declarations. The array types are the exception: they are mutable, so the prover takes no facts from them ([why](#values-that-can-change)).

| Category                      | Types                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Numeric**                   | `Positive`, `NonNegative`, `Negative`, `NonZero`, `ValidDivisor`, `Int`, `Byte`, `Port`, `Percentage`, `Finite` |
| **String**                    | `NonEmpty`, `Trimmed`, `Lowercase`, `Uppercase`, `Email`, `Url`, `Uuid`                                         |
| **Array** (mutable: no facts) | `NonEmptyArray`, `MaxLength<T, N>`, `MinLength<T, N>`                                                           |
| **Dependent**                 | `Vec<T, N>` (length-indexed, frozen vectors)                                                                    |

Widening (`@widens`) between them, which also gives the prover the wider type's facts:

- `Positive` → `NonNegative`, `NonZero`, `Finite`, `ValidDivisor`
- `Negative` → `NonZero`, `Finite`, `ValidDivisor`
- `NonNegative` → `Finite`; `ValidDivisor` → `NonZero`
- `Byte` → `NonNegative`, `Int`
- `Port` → `Positive`, `NonNegative`, `Int`, `NonZero`
- `Percentage` → `NonNegative`

## Custom Refined Types

Put the facts on the type alias:

```typescript
import type { Refined, Positive } from "@typesugar/type-system";

/**
 * An even positive number.
 * @refinement $ > 0 && $ % 2 === 0
 * @widens Positive
 * @decidable compile-time constant
 */
export type PositiveEven = Refined<number, "PositiveEven">;

function half(n: PositiveEven): number {
  requires: {
    n > 0;
  } // Elided with proveAtCompileTime: the predicate gives n > 0
  return n / 2;
}
```

| Tag                             | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@refinement <predicate>`       | What every value satisfies, as one JavaScript expression. The free identifier `$` is the value; `${N}` is the alias's type parameter `N`, filled in when the argument is a literal (`@refinement $.length === ${N}` on `Vec<T, N>`).                                                                                                                                                                                                                            |
| `@frozen`                       | Every constructor of the type freezes its values. Needed for a refinement of an array or object to give facts, which must be about properties that hold primitives (see [Values that can change](#values-that-can-change)).                                                                                                                                                                                                                                     |
| `@widens A, B`                  | The type is a subtype of the refined types `A` and `B`, named as they are in scope at the declaration (imports included). Their facts hold too, transitively. A name must resolve to a refined type (an alias with `@refinement` or `@widens`, or an alias of one).                                                                                                                                                                                             |
| `@decidable <level> [strategy]` | `compile-time`, `decidable`, `runtime` or `undecidable`, and optionally `constant`, `type`, `algebra` or `linear`. A `compile-time` type makes the prover warn when a fact it states falls back to a runtime check (see [Decidability Warnings](/guides/contracts#decidability-warnings)). The decorator form `@decidable("compile-time", "constant")` on the alias (imported from `@typesugar/contracts`) says the same, and the macro turns it into this tag. |

A predicate may name only `$`, `${N}` and standard globals (`Number`, `Math`, `Infinity`, ...). Any other name could mean something else where the type is used: with `@refinement $ <= MAX`, the prover would compare your `MAX` with the caller's. Such a predicate is reported and gives no facts, so write the value out (`$ <= 100`), or leave `@refinement` off and let the check run. A standard global that the caller's file shadows gives no fact there either.

A predicate must also be [pure](/guides/contracts#conditions-must-be-pure), like a contract condition. `$ > Math.random()` is reported and gives no facts.

The predicate is parsed and substituted on its syntax tree, never as text: only a free `$` is the value. A `$` inside a string, regular expression or template literal (`$.startsWith("$")`, `/^\$\d+$/.test($)`), a property named `$` (`$.$`), or a parameter `$` of a nested function (`$.every(($) => $ > 0)`) keeps its meaning. `${N}` is read only where `$` is directly followed by `{` in code; inside a template literal `${...}` is the template's own substitution, so write `` `${${N}}` `` to put the argument there. A predicate that is not a single expression, or a `${X}` naming no type parameter, is reported and gives no facts.

Facts belong to the declaration, not to the brand string: two packages that each declare a `Positive` keep their own facts, and `Refined<number, "Positive">` written inline (with no alias declaration) gives none. A malformed tag, or a `@widens` name that resolves to no refined type (`@widens Lowercase` with nothing imported binds TypeScript's intrinsic `Lowercase<S>`, which is not one), is reported as a warning on the first parameter that uses the type, when the prover runs.

### Values that can change

A refined type describes a value when it was checked. A number or a string cannot change afterwards, but an array or object can: `xs.pop()` is legal on a `NonEmptyArray`. So a refinement of an array or object gives the prover no facts, and its conditions are checked at runtime:

```typescript
import type { NonEmptyArray, Vec } from "@typesugar/type-system";

function first(xs: NonEmptyArray<number>): number {
  requires: {
    xs.length > 0;
  } // Checked: xs may have been emptied since it was refined
  return xs[0];
}

function last(v: Vec<number, 3>): number {
  requires: {
    v.length === 3;
  } // Elided with proveAtCompileTime: a Vec is frozen
  return v[2];
}
```

If every constructor of your type freezes its values, say so with `@frozen`. Freezing an object fixes its own properties and not what they refer to, so only a predicate about properties that hold a number, a string or another primitive gives facts. The others are reported and checked at runtime:

- `$.items.length > 0` reads something inside a property.
- `$.start < $.end` on two `Date`s: `r.start.setTime(0)` works on a frozen object.
- `$.size > 0` on a `Map`: `size` is a getter, and `m.clear()` works on a frozen `Map`. The same goes for your own getters and any property of a standard class, except the `length` of an array or a string.

### Parameters that give no facts

- One that a caller may leave out: it is optional, or has a default. TypeScript accepts `f(x: Positive = one)` as a `() => number`, and `[-5].map` passes its element to one of those.
- One that can be `undefined` or `null`, which is every parameter when `strictNullChecks` is off.
- One that can receive a value its type excludes. TypeScript lets a method take a narrower parameter than the method it overrides, so `scale(by: Positive)` in a subclass can be called with `-5` through a base class that declares `scale(by: number)`. The same goes for an interface the class implements, an index signature, and an overload. A method in an object literal gives facts only if every type the literal is written for declares it with a parameter no wider: not in `Sink | string`, nor as the argument of a `register<T extends Sink>(sink: T)`.
- Any parameter, when `strictFunctionTypes` is off: `(x: Positive) => void` then passes as `(x: number) => void`.

### Ways round a refined type

TypeScript allows these with no cast and no error, and the prover does not see them. A check removed on the strength of the type is then wrong. These are the ones we know of; there may be others:

- **Writing through a wider alias.** `const ns: number[] = positives; ns[0] = -5` changes `positives[0]`, which still has type `Positive`. So does `const n: { p: number } = o; n.p = -5` for a property.
- **A function in a method's place.** A method declared as `scale(by: number)` can be given a function that takes a `Positive`: `const s: Scaler = { scale: take }`, an event handler typed as React types them, or an object that becomes a `Scaler` only later, when its class doesn't say `implements Scaler` or the object literal has no type written for it.
- **A function called with any arguments**: through the type `Function`, or by `Reflect.apply(take, undefined, [-5])`.
- **A property that the value's type didn't mention.** With `const mid: { a: number } = raw`, where `raw` also has `p: -5`, `mid` is accepted as an `{ a: number; p?: Positive }`.
- **`Object.defineProperty(o, "p", { value: -5 })`** and `Object.assign(o, { p: -5 })`.
- **A getter behind a type that calls it a field**, in a `@frozen` type: `{ readonly size: number }` holding a frozen `Map`, or a class with `get n()` that implements `{ readonly n: number }`. Freezing doesn't fix what the getter reads.
- **A length read from a tuple that has grown**: after `t.push(3)`, `Vec.tuple(...t)`, `Vec.from([...t])`, and `Vec.from(t)` through a `readonly` alias.

## Runtime helpers: `@typesugar/contracts/refined`

```typescript
import { widen, widenTo, VecConstructors, isVec } from "@typesugar/contracts/refined";
```

- `widen()`, `widenTo()`: identity casts to a wider refined type.
- `Vec` (the type) and its constructors as `VecConstructors`; `isVec`, `extractVecLength`, `generateVecPredicate`.

These are re-exported from `@typesugar/type-system` (where `VecConstructors` is `Vec`). The deprecated `@typesugar/contracts-refined` package re-exports this subpath unchanged.

The refinement types themselves (`Positive`, `Byte`, `NonEmpty`, `Refined`, ...) are not re-exported: import them from `@typesugar/type-system`.

The build-time API for tools is in `@typesugar/contracts/macros`: `resolveRefinement(program, type, typeNode?)`, `refinementFacts(program, use, variable)`, `canWidenRefinement(program, from, to)` and `getRefinementDeclaration(program, declaration)`, all cached per `ts.Program`.

## Learn More

- [Contracts Guide](/guides/contracts)
- [Type System Guide](/guides/type-system)
- [API Reference](/reference/packages#contracts-refined)
