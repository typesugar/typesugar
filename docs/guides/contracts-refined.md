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

The refined types in `@typesugar/type-system` carry their facts in the package's published declarations:

| Category      | Types                                                                                                           |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| **Numeric**   | `Positive`, `NonNegative`, `Negative`, `NonZero`, `ValidDivisor`, `Int`, `Byte`, `Port`, `Percentage`, `Finite` |
| **String**    | `NonEmpty`, `Trimmed`, `Lowercase`, `Uppercase`, `Email`, `Url`, `Uuid`                                         |
| **Array**     | `NonEmptyArray`, `MaxLength<T, N>`, `MinLength<T, N>`                                                           |
| **Dependent** | `Vec<T, N>` (length-indexed vectors)                                                                            |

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

| Tag                             | Meaning                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@refinement <predicate>`       | What every value satisfies. `$` is the value; `${N}` is the alias's type parameter `N`, filled in when the argument is a literal (`@refinement $.length === ${N}` on `Vec<T, N>`).                                                                                                                                                                     |
| `@widens A, B`                  | The type is a subtype of the refined types `A` and `B`, named as they are in scope at the declaration (imports included). Their facts hold too, transitively.                                                                                                                                                                                          |
| `@decidable <level> [strategy]` | `compile-time`, `decidable`, `runtime` or `undecidable`, and optionally `constant`, `type`, `algebra` or `linear`. A `compile-time` type makes the prover warn when a condition about it falls back to a runtime check. The decorator form `@decidable("compile-time", "constant")` on the alias (imported from `@typesugar/contracts`) says the same. |

Facts belong to the declaration, not to the brand string: two packages that each declare a `Positive` keep their own facts, and `Refined<number, "Positive">` written inline (with no alias declaration) gives none. A malformed tag or a `@widens` name that resolves to no type alias is reported as a warning on the first parameter that uses the type.

## What `@typesugar/contracts-refined` provides

- `widen()`, `widenTo()`: identity casts to a wider refined type.
- `Vec` (the type) and its constructors as `VecConstructors`; `isVec`, `extractVecLength`, `generateVecPredicate`.
- `propagateRefinement(fn, brand)`, `getRefinementFromCall(fn)`, `hasRefinementFromCall(fn)`, `getAllPropagatedRefinements()`, `clearRefinementPropagation(fn)`: return refinements tracked per function value.

The refinement types themselves (`Positive`, `Byte`, `NonEmpty`, `Refined`, ...) are not re-exported: import them from `@typesugar/type-system`.

The build-time API for tools is in `@typesugar/contracts/macros`: `resolveRefinement(program, type, typeNode?)`, `refinementFacts(program, use, variable)`, `canWidenRefinement(program, from, to)` and `getRefinementDeclaration(program, declaration)`, all cached per `ts.Program`.

## Learn More

- [Contracts Guide](/guides/contracts)
- [Type System Guide](/guides/type-system)
- [API Reference](/reference/packages#contracts-refined)
