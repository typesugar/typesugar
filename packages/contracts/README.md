# @typesugar/contracts

> 📖 **Full documentation:** [Design by Contract guide](https://typesugar.org/guides/contracts). The microsite is the canonical reference; this README is a quickstart.

Eiffel/Dafny-style Design by Contract for TypeScript, with a multi-layer proof engine that eliminates runtime checks when conditions can be proven at compile time.

## Installation

```bash
npm install @typesugar/contracts
```

## Quick Start

```typescript
import "@typesugar/contracts/syntax"; // turns on requires: / ensures: / assert: blocks in this file
import { old } from "@typesugar/contracts";
import { Positive } from "@typesugar/type-system";

interface Account {
  balance: number;
}

function withdraw(account: Account, amount: Positive): number {
  requires: {
    (account.balance >= amount, "Insufficient funds");
  }
  ensures: {
    account.balance === old(account.balance) - amount;
  }
  account.balance -= amount;
  return account.balance;
}

const acc: Account = { balance: 10 };
withdraw(acc, Positive.refine(3)); // 7
withdraw(acc, Positive.refine(100)); // throws PreconditionError: Insufficient funds
```

Without the `@typesugar/contracts/syntax` import, `requires:` and `ensures:` are plain
labels: the checks don't run, and the compiler only warns (TS9224).

`assert:` checks a condition at one point of the body, in any of its blocks. With `proveAtCompileTime` on, a
check that follows from the parameter types, from the branches and checks before it, or from
what a called function's `ensures:` promises, leaves no code.

`forall(xs, (x) => x >= 0)` and `exists` check the elements of an array, in O(n), and tell the prover about each element
that a `for…of` or an index in bounds then reads. The type `Frozen<Positive[]>` proves `forall(xs, (x) => x > 0)`, and the
loop is then skipped for every array that is frozen.

A call that is known to break a `requires:` is then a compile error too: `clamp(level, 100, 0)`, where `clamp` requires
`lo <= hi`. A test that breaks one on purpose has `// @ts-expect-error` on the line above the call.

`laws(instance, lawGenerator, { mode: "property-test", arbitrary })` in a test file becomes one test per law, such as the
associativity of a `combine`.

Conditions must be pure: one that assigns, or calls a function not marked `@pure`, is a compile error.

## Documentation

- [Design by Contract guide](https://typesugar.org/guides/contracts) — full reference
- [Refined Contracts guide](https://typesugar.org/guides/contracts-refined) — refined types in proofs; the `@typesugar/contracts/refined` subpath (`widen`, `Vec` helpers)
