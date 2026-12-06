# @typesugar/contracts-refined

> 📖 **Full documentation:** [Refined Contracts guide](https://typesugar.org/guides/contracts-refined). The microsite is the canonical reference; this README is a quickstart.

Widening helpers, length-indexed vectors and return-refinement tracking for `@typesugar/type-system` refinement types.

The contracts prover needs nothing from this package: a refined type states its facts as JSDoc tags on its own declaration, and the prover reads them through the type checker.

## Installation

```bash
npm install @typesugar/contracts-refined
```

## Quick Start

```typescript
import "@typesugar/contracts/syntax"; // turns on requires: / ensures: blocks
import type { Refined, Positive } from "@typesugar/type-system";

function add(a: Positive, b: Positive): number {
  requires: {
    a > 0 && b > 0;
  } // provable from Positive's declaration
  return a + b;
}

/**
 * @refinement $ > 0 && $ % 2 === 0
 * @widens Positive
 */
type PositiveEven = Refined<number, "PositiveEven">;
```

With the default configuration, conditions are emitted as runtime checks. With
`contracts.proveAtCompileTime: true`, the prover removes those the parameters'
refined types prove; see the
[Refined Contracts guide](https://typesugar.org/guides/contracts-refined).

## Documentation

- [Refined Contracts guide](https://typesugar.org/guides/contracts-refined) — full reference
- [Design by Contract guide](https://typesugar.org/guides/contracts) — the `@contract` system
