# PEP-069: Contract Facts Beyond Parameter Types

**Status:** Draft (decisions D1–D6 open)
**Date:** 2026-12-20
**Author:** Claude (with Dean Povey)
**Related:** [Design by Contract guide](../docs/guides/contracts.md),
[PEP-060](PEP-060-architecture-for-1.0.md) D2 (derive from the declaration, cached per program),
[PEP-055](PEP-055-macro-package-discovery.md) (macro-package trust),
[PEP-066](PEP-066-labeled-block-expressions.md) (labels are imported names),
`packages/contracts/TODO.md` ("Cross-function contract propagation"),
Anthropic's [Rattle](https://github.com/anthropics/rattle) (research preview, 17 Dec 2026).
**Flow diagram:** [PEP-069-contract-facts-flow.html](PEP-069-contract-facts-flow.html)
(open it in a browser; click a box for today vs this PEP).

## Summary

The contracts prover removes a check only when the function's own **parameter types** imply it.
Nothing else is a fact: not an `if` the check sits under, not a check that already ran, not what a
called function promises. This PEP adds those facts, makes the conditions that feed them safe to
reason about, and makes every removed check say what it trusted:

| Wave | Change                                                                                                                     | Size |
| ---- | -------------------------------------------------------------------------------------------------------------------------- | ---- |
| 1    | Contract conditions must be pure                                                                                           | S    |
| 2    | Every removed check records its assumptions; a report and a threat-model section list them                                 | S    |
| 3    | Facts from the function body: branches, early exits, checks that ran, `assert:` blocks; postconditions proved per `return` | M    |
| 4    | A callee's `ensures` is a fact at its call sites, in this program and through `.d.ts`                                      | M    |
| 5    | `forall` / `exists` quantifiers over arrays and ranges                                                                     | M    |

Runtime behaviour is unchanged except where a check is newly proven (it disappears) or a condition
is impure (Wave 1 rejects it). Proving stays opt-in (`proveAtCompileTime`).

## Context

### What the prover sees today

`tryProve` (`packages/contracts/src/prover/index.ts`) gets facts from `extractTypeFacts`
(`prover/extract.ts`), which reads only the refined types of the function's parameters. Two
examples from the guide that fail for that reason:

```ts
function add(a: Positive, b: Positive): number {
  ensures: {
    result > 0;
  } // runtime check: no fact about `result`
  return a + b;
}

function abs(n: number): number {
  ensures: {
    result >= 0;
  } // runtime check: `n < 0` on the taken branch is not a fact
  return n < 0 ? -n : n;
}
```

A caller fares no better: after `const d = abs(x)`, a check on `d >= 0` in the caller cannot use
`abs`'s promise, so the same fact is checked twice.

### What Rattle does differently

Rattle (a Rust-like verified language from Anthropic) uses the same `requires`/`ensures` words, the
other way round. A `requires` is proved by every caller and never runs; an `ensures` is proved once
in the callee and is a fact for callers. Facts include the branch taken (`known.if-x-y.branch`) and
intermediate claims (`prove! { … }`). Contract clauses are pure propositions that cannot call
program code. Axioms are listed in the build file and printed on every verification, beside a threat
model naming the trusted base.

This PEP takes four of those ideas: facts from the body, callee `ensures` as facts, pure conditions,
and a named trusted base. Quantifiers (Wave 5) come from Rattle's contracts over mathematical
values, kept to what JavaScript can check at run time.

### What this PEP does not take from Rattle

- **Preconditions that never run.** JavaScript callers, `any` and `as` casts bypass TypeScript's
  types, so a callee cannot drop its own `requires` check on the strength of its typed callers.
  Proving a `requires` at call sites (warnings, or an unchecked fast entry) is a follow-up.
- **Proof terms and dependent types.** TypeScript's checker is unsound by design (bivariance,
  `any`, casts) and has no proof objects, so types cannot carry proofs that justify removing checks.
  typesugar's value-indexed types (`Vec<T, N>`, the `Add`/`Mul` type macros, `${N}` in
  `@refinement`) work when the index is a literal type; this PEP keeps facts in the prover, where
  they are checked, rather than in types.
- **A second specification language.** Conditions stay JavaScript expressions that run.

## Design

### Wave 1: contract conditions are pure

Today any expression is a condition (`parser/predicate.ts` checks only the statement shape and the
message). An impure condition is wrong twice: it behaves differently when a check is proven and
removed, or stripped by `mode`, and a fact like `f(x) > 0` means nothing if `f` has effects.

A condition in `requires:`, `ensures:`, `assert:` (Wave 3), `@invariant` and inline
`requires()`/`ensures()` is rejected (TS diagnostic, error) if it contains:

- an assignment, `++`/`--`, `delete`, `new`, `await`, `yield`, or a tagged template;
- a call, unless the callee resolves (through the checker, by declaration) to:
  - a function or method declared `@pure` (`@typesugar/type-system`; contracts already depends on it);
  - a built-in on a short list resolved by declaration in the TypeScript lib files: `Number.isFinite`,
    `Number.isInteger`, `Number.isNaN`, `Math.abs`/`min`/`max`/`floor`/`ceil`/`trunc`/`sign`,
    `Array.isArray`, `Object.is`, the non-mutating `Array.prototype` and `String.prototype` readers
    (`includes`, `indexOf`, `every`, `some`, `startsWith`, `endsWith`, `at`, `slice`, `charCodeAt`), and
    regular-expression `test` on a literal without the `g` or `y` flag;
  - `old`, `forall`, `exists` from `@typesugar/contracts`.
- a callback argument (`xs.every(cb)`) whose body is itself impure by these rules.

Property reads stay allowed. A getter can run code, so a read whose property resolves to a `get`
accessor not marked `@pure` is a warning, not an error (D2).

The same check runs on `@refinement` predicates, which the prover treats as facts.

### Wave 2: every removed check names its assumptions

Removing a check trusts everything the proof used. Today the trust is implicit. Each fact gets a
`source`, carried through `ProofStep.usedFacts` (`prover/certificate.ts`):

| Source                    | Trusted to hold because                               | Fails when                                                               |
| ------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ |
| `refined-parameter`       | the value was built by the type's checked constructor | a caller casts (`x as Positive`), passes `any`, or calls from JavaScript |
| `body` (Wave 3)           | control flow or a check that ran                      | never, if the prover is right                                            |
| `callee-ensures` (Wave 4) | the callee's check is emitted or proven               | the callee's build stripped it (`mode`), or the `.d.ts` lies             |
| `custom-rule:<name>`      | a rule from `registerAlgebraicRule`                   | the rule is unsound                                                      |
| `plugin:<name>`           | a `registerProverPlugin` prover                       | the plugin is unsound                                                    |

Outputs:

- `typesugar check --contracts-report` (and `json` for CI) lists every removed check: file, line,
  condition, method, and the sources it used. Checks proven from `body` facts alone are counted, not
  listed, unless `--verbose`.
- The report also lists casts to refined types in the project (`as T` or `<T>x` where `T` carries a
  `Refined` brand), since those are where `refined-parameter` facts go wrong (D5).
- A "What a removed check trusts" section in the contracts guide: the table above, the prover's own
  code as trusted base, and the fuzz test (`tests/prover-soundness.test.ts`) that guards it.

No new gate: rules and plugins from `node_modules` already pass PEP-055's macro-package approval, and
the repo is the trust boundary (D4).

### Wave 3: facts from the function body

The prover gets a fact set per program point inside a `@contract` function, collected by one
top-down walk of the body.

**Sources:**

1. `if (c) S1 else S2`: `c` holds in `S1`, `!c` in `S2`. Only conjuncts the prover already parses are
   kept (`prover/expr.ts`); `!(a && b)` gives nothing.
2. Early exit: after `if (c) return/throw/break/continue;` the rest of the block has `!c`.
3. A ternary `c ? e1 : e2`: `c` in `e1`, `!c` in `e2` (for the per-return proof below).
4. A `requires:` check that is emitted or proven: its condition holds in the whole body. A stripped
   check (`mode`) gives no fact.
5. `const x = <literal or comptime value>`: `x === value`.
6. `assert:` blocks (D1 for the name), which take the place of Rattle's `prove!`:

   ```ts
   assert: {
     (lo + hi >= 0, "midpoint overflow");
   }
   ```

   Same statement rules as `requires:`. Proven: no code. Otherwise: a runtime check that throws
   `AssertionError` (a new `ContractError`), stripped with preconditions in `mode`. Either way the
   condition is a fact from there on. Activated like the other labels, by importing
   `@typesugar/contracts/syntax` (PEP-066).

**Which names a fact may mention.** A fact is only as stable as its terms:

- `const` bindings and parameters never assigned in the body (the rule `collectUnstableParams` in
  `macros/contract.ts` already applies at exit) keep their facts to the end of their scope.
- A `let` binding's facts are dropped at any assignment to it, and at the start of any loop that
  assigns it.
- A property path (`s.length`, `a.b`) is dropped at the next call, `await`, `yield`, or property
  assignment, except `.length` of a `string` and of a `Vec` (frozen by `createVec`).
- Facts never flow into nested functions; they run later.

**Postconditions per `return`.** An `ensures` condition is proven when it is proven at every
`return e`, with the facts at that point plus `result === e`; a ternary `e` splits into two returns.
For `add` above, `result === a + b` with `a > 0` and `b > 0` proves `result > 0` (the linear layer's
two-term sum rule). For `abs`, path 1 has `n < 0` and `result === -n`, which proves `result >= 0`.
Path 2 has `!(n < 0)` and `result === n`, which does not: `abs(NaN)` returns `NaN`, so the runtime
check stays, correctly. With `n: Finite` both paths prove. This relies on the prover's existing IEEE
rules (`prover/linear.ts`), not new trust.

Loop invariants are out of scope; facts about variables a loop assigns end at the loop.

### Wave 4: a callee's `ensures` is a fact at its call sites

**Summary.** For a function `f`, its summary is the `ensures` conditions that mention only `result`
and parameters that are stable (Wave 3 rule) and of an immutable primitive type; `old(p)` of such a
parameter is `p`. Conditions about object state (`account.balance`) are left out: an alias can change
it between the call and the use.

**Use.** At `const y = f(a1, a2)` in a `@contract` function, with each `ai` a stable name or a
literal, the summary with parameters replaced by arguments and `result` by `y` is a `callee-ensures`
fact from that statement on. Other call shapes give nothing.

**When the fact holds.** Only if `f`'s `ensures` check is emitted or proven in `f`'s build. A
stripped check gives no fact (D3).

**Resolution.** The callee is resolved through the checker to its declaration (aliases and renamed
imports included), and the summary is cached per `ts.Program` keyed by declaration identity: the
"derive from the declaration" shape in `CLAUDE.md`, safe here because `ensures` blocks are written by
the user, not synthesised by a macro. The code says so in a comment.

**Across packages.** The `ensures` block is in the function body, which a `.d.ts` drops. The
`@contract` macro writes the summary into the declaration's JSDoc, merged into the existing block as
`@decidable` already is:

```ts
/**
 * @ensures result >= 0
 * @ensuresStatus checked
 */
export declare function abs(n: number): number;
```

`@ensuresStatus` is `checked` (runtime check emitted), `proven`, or `stripped`. A consumer reads the
tags through the checker, so a renamed import keeps them.

**Methods.** Functions and static methods only. An instance method can be overridden by a subclass
with a weaker `ensures`, so its summary is unsound without behavioural-subtyping rules; that is a
follow-up.

### Wave 5: `forall` and `exists`

```ts
import { forall, exists, range } from "@typesugar/contracts";

function normalise(weights: readonly number[]): number[] {
  requires: {
    (weights.length > 0, "no weights");
    forall(weights, (w) => w >= 0 && Number.isFinite(w));
    exists(weights, (w) => w > 0);
  }
  ensures: {
    result.length === weights.length;
    forall(range(0, result.length), (i) => result[i] >= 0 && result[i] <= 1);
  }
  // ...
}
```

- **Run time.** Expression macros, recognised by symbol (imported from `@typesugar/contracts`,
  renames allowed). `forall(xs, p)` expands to `xs.every(p)`, `exists` to `xs.some(p)`, and
  `range(lo, hi)` forms to a counted loop built with `ts.factory`. The predicate must be pure (Wave 1).
  A check over an array costs O(n) per call; the guide says so beside the example.
- **As a fact.** `forall(xs, (x) => P(x))` gives `P(e)` for an element `e` read as:
  - the binding of `for (const e of xs)`;
  - `xs[i]` with `i` proven an integer in `[0, xs.length)`.

  Both end where a fact about `xs` ends (Wave 3: `xs` stable, no call or assignment in between).

- **As a goal.** `forall(xs, (x) => P(x))` is proven when `P(x)` follows from the facts of `xs`'s
  element type (`readonly Positive[]` gives `x > 0`), or from another `forall` fact over the same
  `xs`. `exists` as a goal is rarely provable and is usually a runtime check.
- **In the prover.** Facts are strings today (`TypeFact.predicate`, parsed by `prover/expr.ts`), so a
  `forall` fact is recognised from the AST when the fact is collected (resolving the callee symbol) and
  stored as a quantifier node in the parsed form, never matched by its printed name.

## No-gos

- Proving `requires` at call sites or skipping the callee's check (follow-up PEP).
- Loop invariants and termination measures.
- Instance-method summaries (behavioural subtyping).
- An SMT solver in the default prover; `registerProverPlugin` remains the route.
- Quantifiers over objects, maps or sets; arrays and `range` only.

## Waves

| Wave | Contents                                                                                   | Size | Depends on |
| ---- | ------------------------------------------------------------------------------------------ | ---- | ---------- |
| 1    | Purity check on conditions and `@refinement` predicates; guide update                      | S    | –          |
| 2    | Fact `source`; `--contracts-report`; refined-type cast listing; guide threat-model section | S    | –          |
| 3    | Body facts; per-`return` postconditions; `assert:` label; stability rules                  | M    | 1, 2       |
| 4    | Callee summaries, call-site facts, `@ensures`/`@ensuresStatus` in `.d.ts`                  | M    | 2, 3       |
| 5    | `forall`/`exists`/`range` macros, prover quantifier facts and goals                        | M    | 1, 3       |

Each wave extends `tests/prover-soundness.test.ts`: for every proof it adds, values that satisfy the
facts must not falsify the goal, including `NaN`, `±Infinity` and `-0`.

## Decisions for Dean

- **D1. The `assert:` label name.** `assert` (recommended: reads as intended, matches
  `AssertionError`), `check`, or `prove` (Rattle's word, but it runs when unproven).
- **D2. Severity of impure conditions.** Error for assignments, `++`/`--`, `delete`, `new` and calls to
  unannotated functions, warning for getters (recommended); or warning throughout for one release.
- **D3. Stripped callee checks.** Give no fact (recommended); or give a `callee-ensures` fact marked
  stripped in the report.
- **D4. Gate assumptions from `node_modules`.** Report only (recommended, as PEP-055 already gates
  macro packages); or require rules and plugins used for removal to be listed in config.
- **D5. Casts to refined types.** List in the report (recommended); or a lint warning at each cast.
- **D6. Wave order.** 1–2–3–4–5 (recommended: each later wave adds its facts to the Wave 2 report);
  or Wave 5 before Wave 4 if quantifiers matter more to current users.

## Risks

- **An unsound body fact removes a needed check.** The stability rules are the main risk: a missed
  invalidation (a call that mutates a property path) silently drops a check. Mitigation: invalidate on
  any call; soundness fuzz per wave; the Wave 2 report makes every removal visible.
- **`.d.ts` tags drift from the code.** A hand-edited or stale `.d.ts` can promise more than the code.
  The `@ensuresStatus` tag and the report name the source; consumers trust `.d.ts` files as they
  already do for types.
- **Wave 1 breaks existing code.** Conditions that call unannotated helpers become errors. The first
  release can ship D2's warning option if the typesugar case-study forks (Turf, neverthrow, dinero,
  remeda) show many hits.
- **Quantifier checks cost O(n).** A `forall` in a hot function's postcondition can dominate. The
  guide shows `mode: "assertions"` beside the example.
