# PEP-069: Contract Facts Beyond Parameter Types

**Status:** Draft (D1–D6 decided 2026-12-20)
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

| Wave | Change                                                                                                                        | Size |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- | ---- |
| 1    | Contract conditions must be pure                                                                                              | S    |
| 2    | Every removed check records its assumptions; casts to refined types go through a check or `unsafeRefine`; a report lists them | M    |
| 3    | Facts from the function body: branches, early exits, checks that ran, `assert:` blocks; postconditions proved per `return`    | M    |
| 4    | A callee's `ensures` is a fact at its call sites, in this program and through `.d.ts`                                         | M    |
| 5    | `forall` / `exists` quantifiers over arrays and ranges                                                                        | M    |
| 6    | A call that provably violates the callee's `requires` is a compile error                                                      | S    |

Runtime behaviour is unchanged except where a check is newly proven (it disappears) or a condition
is impure (Wave 1 rejects it). Wave 6 adds compile errors only for calls that are certain to fail
at run time. Proving stays opt-in (`proveAtCompileTime`).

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
  Wave 6 turns a call that provably violates a `requires` into a compile error; skipping the
  callee's check where a call proves it (an unchecked copy of the function) is a follow-up.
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
  - a built-in on a list resolved by declaration in the TypeScript lib files: `Math` except `random`,
    `Number.isFinite` and its siblings, `Array.isArray`, `Object.is`/`keys`/`values`/`entries`,
    `URL.canParse`, the conversions (`Number(x)`, `String(x)`), the non-mutating `Array.prototype`,
    `String.prototype`, `Map` and `Set` readers (`includes`, `every`, `slice`, `trim`, `has`, ...), and
    regular-expression `test` on a literal without the `g` or `y` flag;
  - `old`, `forall`, `exists` from `@typesugar/contracts`.
- a callback argument (`xs.every(cb)`) that is impure by these rules: its body when written inline,
  its declaration when passed by name;
- looping over or spreading a value that may be used up by it (an iterator).

Property reads stay allowed. A getter can run code, so a read whose property resolves to a `get`
accessor not marked `@pure` is a warning; everything else above is an error (D2).

The same check runs on `@refinement` predicates, which the prover treats as facts.

### Wave 2: every removed check names its assumptions

Removing a check trusts everything the proof used. Today the trust is implicit. Each fact gets a
`source`, carried through `ProofStep.usedFacts` (`prover/certificate.ts`):

| Source                                  | Trusted to hold because                                              | Fails when                                                                                         |
| --------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `refined-parameter`                     | the value was built by a checked constructor or `unsafeRefine`       | an `unsafeRefine` site is wrong, a generic `as T` hides the type, or a JavaScript caller passes it |
| `refined-parameter` of a `@frozen` type | the constructor froze the value, so its own properties cannot change | a constructor of the type does not freeze (the tag is the type author's promise)                   |
| `body` (Wave 3)                         | control flow or a check that ran                                     | never, if the prover is right                                                                      |
| `callee-ensures` (Wave 4)               | the callee's check is emitted or proven                              | the callee's build stripped it (`mode`), or the `.d.ts` lies                                       |
| `custom-rule:<name>`                    | a rule from `registerAlgebraicRule`                                  | the rule is unsound                                                                                |
| `plugin:<name>`                         | a `registerProverPlugin` prover                                      | the plugin is unsound                                                                              |

**Mutation.** A refined type describes the value when it was checked. A primitive cannot change
afterwards; an object or array can, with no cast (`xs.pop()` on a `NonEmptyArray`). So a refinement
of a mutable value gives no facts at all, unless its type says `@frozen`: every constructor freezes
its values, as `Vec`'s do. Freezing is shallow, so such a type gives only the facts about the
value's own properties (`$.length`, not `$.items.length`).

Outputs:

- `typesugar check --contracts-report` (and `json` for CI) lists every removed check: file, line,
  condition, method, and the sources it used. Checks proven from `body` facts alone are counted, not
  listed, unless `--verbose`.
- The report also lists every `unsafeRefine` site (below), since those are where `refined-parameter`
  facts can go wrong.
- A "What a removed check trusts" section in the contracts guide: the table above, the prover's own
  code as trusted base, the fuzz test (`tests/prover-soundness.test.ts`) that guards it, and the holes
  that remain (generic `as T`, JavaScript callers).

No new gate: rules and plugins from `node_modules` already pass PEP-055's macro-package approval, and
the repo is the trust boundary (D4).

**Refined values come from a check or an explicit escape (D5).** Today `x as Positive` is the
de facto escape hatch: the 1.0 type-system guide says there is no `unsafeRefine`, so a plain cast is
the only unchecked route, and nothing marks it. This wave closes that:

- A type assertion (`as T`, `<T>x`, including the last step of `as unknown as T`) whose target type
  is refined, or holds a refined type as an array element, tuple member, union member or property
  (one level deep), is an error. The message names the checked routes.
- An expression of type `any` whose contextual type is refined is an error at the places it flows:
  call arguments, variable initialisers and assignments, `return` expressions, and object-literal
  properties. (`JSON.parse(body).level` passed to a `Finite` parameter is the common case.)
- The checked routes are unchanged: a refinement's `.refine` (throws), `.from`, `.safe`, `.is`
  (narrowing), and `widen` between refined types.
- `unsafeRefine<T>(value)` from `@typesugar/type-system` is the one unchecked route: exported as an
  identity function, recognised by symbol, erased by its existing macro (`macros.ts`), and listed in
  the report. The type-system guide's "no `unsafeRefine` in 1.0" line is replaced, and the package's
  own internal casts (`refinement()`, `createVec`) move to it.
- Remaining hole: a cast to a type parameter (`x as T`) that is later instantiated with a refined
  type. It is documented in the threat-model section, not checked.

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

**Use.** At `const y = f(a1, a2)` in a `@contract` function, where every argument for a parameter
the summary mentions is a stable name or a literal, the summary with those parameters replaced by
their arguments and `result` by `y` is a `callee-ensures` fact from that statement on. Other call
shapes give nothing.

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

### Wave 6: a call that violates a `requires` is a compile error

When the caller's facts show that a call's arguments break the callee's precondition, the call is
certain to throw, so it is reported at compile time:

```ts
export function listen(port: Port): void {
  requires: {
    (port >= 1024, "privileged port");
  }
  // ...
}

listen(Port.refine(8080)); // unknown: `.refine` gives a Port, not its value; runtime check as today
clamp(level, 100, 0); // error: clamp requires lo <= hi; here lo = 100, hi = 0
```

- **Summary.** The callee's `requires` conditions that mention only parameters that are stable and of
  an immutable primitive type (the Wave 4 rule). Across packages the macro writes them as `@requires`
  tags beside `@ensures`, read through the checker.
- **Arguments.** Each argument for a parameter the condition mentions must be a literal, a
  `comptime` value, or a stable name. A stable name brings its facts: refined type, `const` literal,
  and Wave 3 body facts at the call. Body facts are collected only for functions that contain such a
  call. Other argument shapes make the call unknown.
- **Query.** Substitute the arguments and ask the prover to prove the condition's negation (the
  linear layer already detects contradictions). Proven negation: an error naming the condition, the
  argument values and the facts used. Proven condition or unknown: nothing changes, and the callee's
  check still runs.
- **Optional warning.** `contracts.warnOnUnprovenCallSite: "off" | "warn"` (default `"off"`) reports
  calls whose precondition could not be proven, the call-site counterpart of `warnOnFallback`.
- **Report.** Each `requires` gets counts: call sites proven, unknown, and violated. These are the
  numbers a follow-up PEP needs before it adds an unchecked copy of the function for proven call
  sites.
- **Methods.** Functions and static methods only, as in Wave 4.

This wave only adds errors. A wrong fact can produce a false error that names the fact, but it
never removes a check.

## No-gos

- Skipping the callee's check at call sites that prove its `requires` (an unchecked copy of the
  function; follow-up PEP, informed by Wave 6's counts).
- Loop invariants and termination measures.
- Instance-method summaries (behavioural subtyping).
- An SMT solver in the default prover; `registerProverPlugin` remains the route.
- Quantifiers over objects, maps or sets; arrays and `range` only.

## Waves

| Wave | Contents                                                                                                         | Size | Depends on |
| ---- | ---------------------------------------------------------------------------------------------------------------- | ---- | ---------- |
| 1    | Purity check on conditions and `@refinement` predicates; guide update                                            | S    | –          |
| 2    | Fact `source`; `--contracts-report`; cast and `any` rules; `unsafeRefine` export; guide threat-model section     | M    | –          |
| 3    | Body facts; per-`return` postconditions; `assert:` label; stability rules                                        | M    | 1, 2       |
| 4    | Callee summaries, call-site facts, `@ensures`/`@ensuresStatus` in `.d.ts`                                        | M    | 2, 3       |
| 5    | `forall`/`exists`/`range` macros, prover quantifier facts and goals                                              | M    | 1, 3       |
| 6    | `requires` summaries and `@requires` tags; negation query at call sites; errors; optional warning; report counts | S    | 3, 4       |

Each wave extends `tests/prover-soundness.test.ts`: for every proof it adds, values that satisfy the
facts must not falsify the goal, including `NaN`, `±Infinity` and `-0`.

## Decisions

Decided by Dean, 2026-12-20:

- **D1. The label is `assert:`**, throwing `AssertionError`.
- **D2. Impure conditions are errors**; reads through an unannotated getter are warnings.
- **D3. A stripped callee check gives no fact.** A fact crosses a function boundary only when
  something guarantees it: the callee's check runs (`@ensuresStatus checked`) or was proven
  (`proven`). A library built with `mode: "none"` or `"assertions"` says `stripped`, so its callers
  keep their own checks and still catch a library bug. Stripping only removes runtime checks; it
  never adds trust. The rejected option, a fact marked stripped in the report, would remove more
  caller checks but leave a library bug caught nowhere.
- **D4. Assumptions are reported, not gated.** PEP-055 already gates macro packages.
- **D5. Refined values come from a check or `unsafeRefine`.** Casts to refined types and `any`
  flowing into refined positions are errors (Wave 2).
- **D6. Waves run in order 1–6.** Wave 6 was added at Dean's request on 2026-12-20.

## Worked example: the end state

One file after all six waves, with `proveAtCompileTime: true` and `mode: "full"`.

```ts
// volume.ts
import "@typesugar/contracts/syntax";
import { forall } from "@typesugar/contracts";
import type { Finite } from "@typesugar/type-system";

export function clamp(x: Finite, lo: number, hi: number): number {
  requires: {
    (lo <= hi, "empty range");
  }
  ensures: {
    result >= lo;
    result <= hi;
  }
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}

export function volumePercent(level: Finite): number {
  ensures: {
    (result >= 0 && result <= 100, "volume out of range");
  }
  const v = clamp(level, 0, 100);
  return v;
}

/** The first level at or above `threshold`, or -1. */
export function firstAbove(levels: readonly number[], threshold: number): number {
  requires: {
    (forall(levels, (l) => l >= 0 && l <= 100), "level out of range");
  }
  ensures: {
    (result >= -1 && result <= 100, "result out of range");
  }
  for (const l of levels) {
    if (l >= threshold) return l;
  }
  return -1;
}
```

What the prover does with each condition:

| Condition                         | Outcome | Why                                                                                                                                                                                         | Sources                     |
| --------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `clamp` requires `lo <= hi`       | runtime | nothing implies it; once checked it is a fact for the rest of the body, and `lo`, `hi` are known not `NaN`                                                                                  | –                           |
| `clamp` ensures `result >= lo`    | removed | proved at each of the three returns: `result === lo`; `result === hi` with `lo <= hi`; `result === x` with `!(x < lo)`, which means `x >= lo` because `x` is `Finite` and `lo` is not `NaN` | `body`, `refined-parameter` |
| `clamp` ensures `result <= hi`    | removed | same three returns                                                                                                                                                                          | `body`, `refined-parameter` |
| `volumePercent` ensures           | removed | `clamp`'s summary with `lo := 0`, `hi := 100`, `result := v` gives `v >= 0` and `v <= 100`; `return v`                                                                                      | `callee-ensures(clamp)`     |
| `firstAbove` requires `forall(…)` | runtime | a check on the input, O(n); once checked it is a fact                                                                                                                                       | –                           |
| `firstAbove` ensures              | removed | `return l`: the `forall` fact gives `l >= 0 && l <= 100` for the `for…of` binding (no call between); `return -1`: constant                                                                  | `body`                      |

The emitted JavaScript keeps two checks:

```js
export function clamp(x, lo, hi) {
  if (!(lo <= hi)) throw new PreconditionError("empty range");
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}

export function volumePercent(level) {
  const v = clamp(level, 0, 100);
  return v;
}

export function firstAbove(levels, threshold) {
  if (!levels.every((l) => l >= 0 && l <= 100)) throw new PreconditionError("level out of range");
  for (const l of levels) {
    if (l >= threshold) return l;
  }
  return -1;
}
```

Today the same file keeps all six checks, and the four postconditions wrap each body so the result
can be checked on the way out.

The declaration file carries the summaries for other packages:

```ts
/**
 * @requires lo <= hi
 * @ensures result >= lo
 * @ensures result <= hi
 * @ensuresStatus proven
 */
export declare function clamp(x: Finite, lo: number, hi: number): number;
/**
 * @ensures result >= 0 && result <= 100
 * @ensuresStatus proven
 */
export declare function volumePercent(level: Finite): number;
```

`firstAbove` gets the same tags; they are omitted here.

The report shows what the removals relied on:

```text
$ typesugar check --contracts-report
volume.ts
  clamp           ensures result >= lo              removed   body, refined-parameter (x: Finite)
  clamp           ensures result <= hi              removed   body, refined-parameter (x: Finite)
  volumePercent   ensures result >= 0 && ...        removed   callee-ensures (clamp, proven)
  firstAbove      ensures result >= -1 && ...       removed   body (counted; listed with --verbose)
  clamp           requires lo <= hi                 call sites: 1 proven, 0 unknown, 0 violated
unsafeRefine sites: none
4 checks removed (2 rely on refined parameters), 2 runtime checks kept
```

The errors the earlier waves add, in a caller:

```ts
import { Finite, unsafeRefine } from "@typesugar/type-system";

let calls = 0;
export function setVolume(raw: string): number {
  requires: {
    calls++ < 1000; // error (Wave 1): a contract condition must not assign (`++`)
  }
  const a = volumePercent(JSON.parse(raw).level); // error (Wave 2): `any` passed where `Finite` is expected
  const b = volumePercent(Number(raw) as Finite); // error (Wave 2): cast to a refined type
  const c = volumePercent(Finite.refine(Number(raw))); // OK: checked at run time
  const d = volumePercent(unsafeRefine<Finite>(Number(raw))); // OK: listed in the report
  const e = clamp(c, 100, 0); // error (Wave 6): clamp requires lo <= hi; here lo = 100, hi = 0
  return c;
}
```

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
