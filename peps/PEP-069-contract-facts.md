# PEP-069: Contract Facts Beyond Parameter Types

**Status:** Accepted (D1–D6 decided 2026-12-20); implemented (all six waves)
**Date:** 2026-12-20
**Author:** Claude (with Dean Povey)
**Related:** [Design by Contract guide](../docs/guides/contracts.md),
[PEP-060](PEP-060-architecture-for-1.0.md) D2 (derive from the declaration, cached per program),
[PEP-055](PEP-055-macro-package-discovery.md) (macro-package trust),
PEP-066 (labels are imported names; in review as [#111](https://github.com/typesugar/typesugar/pull/111) and [#128](https://github.com/typesugar/typesugar/pull/128)),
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
| 2    | Every removed check records its assumptions; casts to refined types go through a check or `unsafeRefine`; a report lists them | L    |
| 3    | Facts from the function body: branches, early exits, checks that ran, `assert:` blocks; postconditions proved at every exit   | L    |
| 4    | A callee's `ensures` is a fact at its call sites, in this program and through `.d.ts`                                         | M    |
| 5    | `forall` / `exists` quantifiers over arrays and ranges                                                                        | M    |
| 6    | A call that provably violates the callee's `requires` is a compile error                                                      | S    |

Runtime behaviour is unchanged except where a check is newly proven (it disappears) or a condition
is impure (Wave 1 rejects it). Waves 2 and 6 add compile errors: for unchecked routes into refined
types, and for calls that provably violate a `requires`. Proving stays opt-in (`proveAtCompileTime`).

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

- an assignment, `++`/`--` or `delete`, unless it writes to a variable declared in the condition (a
  callback's local) or to an object created there and held in a `const`;
- `new`, unless it builds a built-in value (`new Set(xs)`; not `new Date()`, which reads the clock);
- `await`, `yield`, `using`, or a tagged template;
- `instanceof` a class with its own `Symbol.hasInstance`;
- a call, unless the callee resolves (through the checker, by declaration) to:
  - a function, method or accessor declared `@pure` (`@typesugar/type-system`; contracts already
    depends on it). For a method of a union, each member's declaration must be: the value can be any of them;
  - a built-in on a list resolved by declaration in the TypeScript lib files: `Math` except `random`,
    `Number.isFinite` and its siblings, `Array.isArray`/`from`, `Object.is`/`keys`/`values`/`entries`,
    `URL.canParse`, `JSON.stringify`, the conversions (`Number(x)`, `String(x)`), `structuredClone`, the methods of an iterator made in the condition (not `flatMap`), the non-mutating
    `Array.prototype`, `String.prototype`, `Date.prototype`, `Map` and `Set` methods (`includes`, `every`,
    `toSorted`, `trim`, `getTime`, `has`, ...), and regular-expression `test` on a literal without the `g`
    or `y` flag, or on a `const` that holds one;
  - `old`, `forall`, `exists`, `range` from `@typesugar/contracts`, and `comptime`, which runs at build time.
- a callback argument (`xs.every(cb)`) that is impure by these rules: its body when written inline,
  its declaration when passed by name;
- looping over, spreading or destructuring a value that may be used up by it (an iterator), or passing it to a
  built-in that reads it all (`Array.from`, `new Set`).

`result` and `self` have no type in the source, so the checker calls them, and the parameters of a callback
passed to their methods, `any`. The check works those types out from the function's return type or the class,
so `result.every((s) => s.trim() === s)` is accepted.

`old(e)` runs at entry, whatever surrounds it. One that reads a callback's variable or the result is an
error. One that may throw at entry (`x === null || old(x.n) > 0` with a null `x`) is captured together with
its error, `const old_1 = captureOld(() => x.n)`, and the condition reads `old_1()`: the error is thrown
there, or never when the test keeps it from being read. Refusing such an `old()` was tried and dropped,
because whether a test makes it safe can't be decided from types (`m.has(k)`, `d !== 0n`,
`this.closed || old(this.balance) > 0`).

Property reads stay allowed. A getter can run code, so a read whose property resolves to a `get`
accessor not marked `@pure` is a warning; everything else above is an error (D2).

The same check runs on each `@refinement` predicate the prover can parse, since those become facts. A
predicate it cannot parse (`Url`'s calls `new URL($)`) never becomes a fact, so it is left alone.

**`@pure` needs three changes first**, all in `@typesugar/type-system`:

- It is rejected on accessors today ("can only be applied to functions and methods"); allow them.
- It is erased from the `.d.ts`, so another package's `@pure` helper would be an error here. Write a
  `@pure` JSDoc tag into the declaration and read it through the checker. The tag is accepted on any `const`:
  on one that holds a call's result (`memo(...)`) it is a promise the macro cannot check.
- It rejects only calls to `@effect` functions, so `return ++n` passes. Reject assignments to anything but the
  function's own local variables, and every property write but to an object the function created and
  holds in a `const`, or to an object inside one that holds only new objects (`table[i][j] = 1`). The
  JSDoc form is checked on methods, accessors, fields and object properties too. Calls to unannotated functions stay
  allowed, so `@pure` remains a promise the author makes, and the guide says so.

A `@pure` function may still read mutable state, so a condition that calls one can be checked at run
time but never becomes a fact (Wave 3).

### Wave 2: every removed check names its assumptions

Removing a check trusts everything the proof used. Today the trust is implicit. Each fact gets a
`source`, carried through `ProofStep.usedFacts` (`prover/certificate.ts`):

| Source                     | Trusted to hold because                                                                                                                                        | Fails when                                                                                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `refined-parameter`        | the value was built by a checked constructor or `unsafeRefine`, and cannot have changed since: it is a primitive, or `Frozen`, frozen when it was made (below) | one of the unchecked routes below was used, a copy that is not frozen has the type, or a JavaScript caller passes it                                             |
| `object-state` (Wave 3)    | reading a property or element twice with no effect in between gives the same value                                                                             | the property is a getter behind a plain-looking type, the object is a `Proxy`, or (Wave 5) an array's class has an iterator of its own behind a plain array type |
| `refined-element` (Wave 5) | the frozen type of an array parameter says that each element was built by a checked constructor                                                                | an element was changed through a wider alias, or was a hole, before the frozen array was made; one of the unchecked routes below was used                        |
| `body` (Wave 3)            | control flow or a check that ran, about stable names only                                                                                                      | never, if the prover is right                                                                                                                                    |
| `callee-ensures` (Wave 4)  | the callee's check is emitted or proven                                                                                                                        | the callee is replaced at run time (a static method patched from a third file, a module mock), an assumption its own proof used is wrong, or the `.d.ts` lies    |
| `custom-rule:<name>`       | a rule from `registerAlgebraicRule`                                                                                                                            | the rule is unsound                                                                                                                                              |
| `plugin:<name>`            | a `registerProverPlugin` prover                                                                                                                                | the plugin is unsound                                                                                                                                            |

A fact about a property or an element carries `object-state` as well as the source it came from.

**Mutation.** A refined type describes the value when it was checked. A primitive cannot change
afterwards; an object or array can, with no cast (`xs.pop()` on a `NonEmptyArray`), and an alias can
change it before the function is even called. So a refinement of a mutable value gives no facts at all,
and neither does the refined type of an array's elements (Wave 5),
unless its type is `Frozen`, whose values were frozen when they were made, as `Vec`'s are. Freezing is
shallow, so such a type gives only the facts about the value's own properties (`$.length`, not
`$.items.length`), and only where those hold primitives: `r.start.setTime(0)` moves a frozen range's
`Date`, `u.search = "?q"` changes a frozen `URL`, whose `search` is a getter, and an `accessor` field is stored privately.

**Frozen is enforced, not promised** (Dean, 23 Dec 2026). A tag on the type that says its constructors freeze proves
nothing: `refinement()` returns the value as it is, and after `const i = Interval.refine(raw)` a write to `raw.hi`
changes `i`. So the type and what makes its values come together, from `@typesugar/type-system`:

```ts
/** @refinement $.lo <= $.hi */
type Interval = Frozen<Refined<{ lo: number; hi: number }, "Interval">>;
const Interval = frozen(
  refinement<{ lo: number; hi: number }, "Interval">((i) => i.lo <= i.hi, "Interval")
);
```

- `Frozen<T>` is `Readonly<T>` and a class with a private member, for any object or array. In `Frozen<Refined<Base, Brand>>`
  the `Readonly` goes on `Base`, because a mapped type over an array with a brand is not an array. TypeScript drops
  private members from `{ ...i }` and from mapped types (`Required<Interval>`), whose values are not frozen. So a plain
  `refinement` with the same brand, or a `Positive[]`, is an ordinary `tsc` error where a frozen type is expected.
- `frozen(refinement)` tests a value and then freezes it. `.refine`, `.from` and `.safe` freeze the object they are given, and
  only if it passes: a silent copy would cost memory, and drop a class's prototype. `.is` is true only for a value that is
  frozen already, and freezes nothing, since a question should not change its subject.
- `freeze(value)` is `Object.freeze` with that type, in place for the same reasons. It refuses a refined value, which may have
  changed since it was tested, and a spread of one, which keeps the brand. `Freezable`, the bound it puts on its argument,
  excludes both, so a generic function with the same bound passes the refusal on to its callers.
- `Map`, `Set`, `Date`, typed arrays and the like are refused by the symbols they have (`Symbol.toStringTag`,
  `Symbol.toPrimitive`): freezing doesn't reach what they hold.
- The prover asks the checker for the private member and for the package that declares it (`isFrozenType` in
  `@typesugar/core`), so it works through an alias and through a published `.d.ts`.
- `unsafeFrozenRefine` skips the test and still freezes, and the report lists it; `unsafeRefine` takes no frozen type.
  `widen` and `widenTo` make a frozen type only from a frozen one. `composeRefinements` takes no frozen refinement, whose `.is`
  asks for more than its predicate: compose first, then freeze.
- A copy can keep the type and not be frozen: `structuredClone(i)`, `Object.assign({}, i)`, and `{ ...x }` where `x` is of a
  type parameter bound to a frozen type. These are errors, unless a type written for the copy isn't frozen
  (`Interval.refine(structuredClone(i))`). So are a cast and an `any` that reach a frozen type, as for refined ones.
- A `forall` proven from the type of a frozen array is guarded, not removed (Dean, 23 Dec 2026; see Wave 5).

**Who can call it.** TypeScript compares method parameters both ways round, so a method's
`by: Positive` can be reached with any number through the class or interface member it overrides or
implements. Such a parameter gives no facts, nor does any parameter without `strictFunctionTypes`. A
method in an object literal gives facts only when every type the literal is written for declares the
member and takes nothing wider. Where the literal is an argument and the parameter's type is inferred from
it (`register<T extends Sink>({ … })`), it gives none. Nor does a
parameter with a default, or an optional one, give facts: a caller that doesn't know of it may pass anything.
A literal with no type written for it, such as `const kit = { scale(by: Positive) { … } }`, does give facts.
Assigning that object, or one of an unrelated class, to an interface with a wider method later is not seen, and
is a documented hole (below).

Outputs:

- `typesugar check --contracts-report` (and `json` for CI) lists every removed or guarded check: file, line,
  condition, method, and the sources it used. A `callee-ensures` source read from a `.d.ts` names its
  package. Checks proven from `body` facts alone are counted, not listed, unless `--verbose`.
- The report also lists every `unsafeRefine` and `unsafeFrozenRefine` site and every refinement defined in the project,
  since those are where `refined-parameter` facts can go wrong.
- A "What a removed check trusts" section in the contracts guide: the table above, the prover's own
  code as trusted base, the fuzz test (`tests/prover-soundness.test.ts`) that guards it, and the holes
  that remain (listed below).

No new gate (D4): rules and plugins from `node_modules` already pass PEP-055's macro-package approval,
and the repo is the trust boundary. A dependency's `.d.ts` contract tags (Wave 4) do not pass that
approval: they are trusted as its types are, and the report names the package behind each one.

**Refined values come from a check or an explicit escape (D5).** Today `x as Positive` is the
de facto escape hatch: the 1.0 type-system guide says there is no `unsafeRefine`, so people cast, and
nothing marks it. `widen` is another: its type accepts any refined value with the same base, so
`widen<Positive>(Negative.refine(-5))` compiles, and a `requires` on the result is removed. This wave
closes both. Below, a type "holds" a refined type if it is one, or has one as an array element, tuple
member, union member, property, or what an iterable or `ArrayLike` gives. A cast is compared one level
deep; what an `any` is used as is looked at three levels deep, because rows of parsed JSON
(`const rows: Row[] = JSON.parse(s)`) are the most common case.

- A type assertion (`as T`, `<T>x`, including the last step of `as unknown as T`) to a type that holds
  a refined type is an error, unless the operand's type already says so. The two are compared part by part:
  each refined part of `T` must be refined in the operand's type, in every member of a union that has that part.
  Every member counts, whatever its tag: where the tag was tested, TypeScript has left the others out.
  So `(shape as Circle).radius` where no other shape has a plain `radius`, a cast to a subclass that inherits the refined field, and `p as Positive`
  from `Positive | undefined` (which is `p!`) are accepted; `{} as Config` is not. The message names the
  checked routes.
- A write to a refined variable or property through a cast (`(p as number) = -5`, `(p as number)--`) is an error.
- An expression whose type is `any`, or contains it as an array element, tuple member, union member or
  property (`any[]`, `{ level: any }`), and whose contextual type holds a refined type is an error at the places it
  flows: call arguments (those of `f.call`, `f.bind` and tagged templates too), variable initialisers and assignments,
  the variable a `for…of` or `for await` assigns, `return` expressions, object-literal properties, and what an object
  literal or JSX element spreads. A refined property written after the last `any` spread is checked by itself, so
  `{ ...raw, level: Positive.refine(raw.level) }` is accepted, alone or as the result of `raws.map(…)`; so is `new Array(n)`. (`JSON.parse(body).level` passed to a `Finite` parameter, and
  `const c: Config = JSON.parse(s)` where `Config` has a `Port` property.)
- `widen` and `widenTo` are errors unless the source type's `@widens` tags, followed transitively,
  reach the target (`canWidenRefinement` already answers this; a type it cannot decide is an error).
  Using either as a value (`xs.map(widen<Positive>)`) is an error, because the source type is unknown.
- The checked routes are a refinement's `.refine` (throws), `.from`, `.safe` and `.is` (narrowing).
- `unsafeRefine<T>(value)` from `@typesugar/type-system` is the explicit unchecked route: exported as
  an identity function, recognised by symbol, erased by its existing macro (`macros.ts`), and listed in the report
  wherever it is referenced, called or not, and however the file reaches it (a re-export, a namespace, a
  string index, a const key, destructuring, `import =`, an object that holds it, a dynamic `import()`): each use is resolved to its declaration. The type-system guide's "no `unsafeRefine` in 1.0" line is replaced, and the package's
  own internal casts (`refinement()`, `createVec`, the deprecated `Vec.from`) move to it.

**Where the rules run.** They cover every expression, not only macro calls, so they are a per-file
diagnostic pass over project source, beside the one that reports TS9705, in builds, `typesugar check`
and the editor. A file is skipped only when nothing it imports, directly or transitively, reaches the declaration of
`Refined`: a file can pass `any` to a `Finite` parameter without naming a refined type.
The pass's cost and hit count are measured on the case-study forks before it ships.

**Holes that remain**, documented in the threat-model section, not checked. These are the ones we know of:

- a cast to a type parameter (`x as T`) later instantiated with a refined type, or to a conditional type;
- a generic function that returns `any` as its type argument (`parse<T>(s): T { return JSON.parse(s) }`);
- a function passed where its refined parameter is `any` (`anys.map(take)`, `(x: any) => number`), or where its
  `any` result is a refined type, and an overload whose implementation returns less than it declares;
- `Object.assign`, a property written after a spread of a type parameter's value (`{ ...s, level: -5 }`, whose type is
  `S & { level: number }`), and a spread `Partial` whose property is `undefined`;
- a user type predicate (`(x): x is Positive`) that returns true wrongly;
- a `refinement()` definition whose runtime test is weaker than its type's `@refinement` tag, including
  one that reuses a built-in brand;
- an element or property changed through an alias (`const ns: number[] = positives; ns[0] = -9`), when
  it is read as a refined type (`f(positives[0])`);
- a method with a refined parameter reached through an interface its class does not implement, which
  declares the parameter wider;
- a length taken from a tuple's type after `push` changed it, when the tuple is spread into
  `Vec.tuple(...t)` or `Vec.from` gets it through a `readonly` alias (`Vec.from(t)` on the tuple itself
  infers no length);
- a refined type deeper than the check looks (`numberRows as Row[]`, or the values of a `Map`);
- a property, element or `let` that changes after `.is()` tested it, by a call, an `await`, an alias, a getter
  or a closure: TypeScript keeps the narrowed type. Whether such a value should count as proven is an open question;
- a cast of a function (`(take as (x: number) => number)(-5)`) or of an object's methods, a write through `any`
  (`(o as any).p = -5`), and `-5 as never`;
- a cast to a member of a union where another member has no such property (`(shape as Circle).radius` is `undefined`
  for a square);
- an element that is not there: `qs[7]` past the end, or `new Array<Positive>(2)`, gives `undefined`;
- a wrong `@widens` tag on a user's own refined type, which the prover and the `widen` rule both trust.

**False positives to expect.** `JSON.parse(s) as Config` has no one-step checked route: the user refines
the field, validates with a schema library, or writes `unsafeRefine<Config>(…)`. The contracts README
and two end-to-end fixtures use casts of this kind and are updated in this wave.

### Wave 3: facts from the function body

The prover gets a fact set per program point inside a `@contract` function, collected by one
top-down walk of the body. Facts name variables by symbol, not by text, so a shadowing `n` is a
different variable.

**Sources:**

1. `if (c) S1 else S2`: `c` holds in `S1`, `!c` in `S2`. Only conjuncts the prover already parses are
   kept (`prover/expr.ts`); `!(a && b)` gives nothing. A `while (c)` or `for (…; c; …)` condition holds
   at the start of the loop body.
2. Early exit: after `if (c) return/throw/break/continue;` the rest of the block has `!c`.
3. A ternary `c ? e1 : e2`: `c` in `e1`, `!c` in `e2` (for the per-return proof below).
4. A `requires:` check that is emitted or proven: its condition holds from the start of the body.
5. `const x = <literal or comptime value>`: `x === value`, unless the value is `NaN`.
6. `assert:` blocks (D1 for the name), which take the place of Rattle's `prove!`:

   ```ts
   assert: {
     (lo + hi >= 0, "midpoint overflow");
   }
   ```

   Same statement rules as `requires:`. Proven: no code. Otherwise: a runtime check that throws
   `AssertionError` (a new `ContractError`), stripped with preconditions in `mode`. The condition is a
   fact for the statements after it when the check is emitted or proven.

A stripped check never gives a fact (D3): not a `requires:`, not an `assert:`.

**`assert:` placement.** Contract labels are found today only as top-level statements of the function
body; a `requires:` inside an `if` is left as dead code with no message. `assert:` is allowed as a
statement in any block of the function, but not in a nested function, and the walk that collects facts
expands it. A `requires:` or `ensures:` anywhere but the top level becomes an error. The label is
activated as the others are, by importing `@typesugar/contracts/syntax`, and an `assert:` at any depth
makes the function a `@contract` function.

**Which terms a fact may use:**

- A **stable name** is a `const`, or a parameter never assigned in the body, whose type is an immutable
  primitive (the test `collectUnstableParams` in `macros/contract.ts` applies today). Its facts last to
  the end of its scope. A `const` `Date` is not a stable name: `d > e` can change.
- A local `let`, `var` or assigned parameter of an immutable primitive type keeps facts until its next
  assignment. If a nested function assigns it, or it is declared outside the function (a module-level
  `let`), it gets no facts at all.
- A property or element path (`s.n`, `xs[i]`) rooted in one of these, or in an object-typed `const` or
  unassigned parameter, keeps facts until the next **effect**, and its facts carry `object-state`.
  `.length` of a `string` or a `Vec` (frozen by `createVec`) is stable. Another property of a frozen value is
  stable only if it holds a primitive and is stored in the value: not a getter, nor a `Map`'s `size`.
- A condition containing a call gives no fact, except the Wave 1 built-ins applied to stable primitives, and
  `forall` (Wave 5).
- A property or element has its declared type, narrowed only by facts that still hold (`typeof o.n === "number"`,
  `o.n !== undefined`, `r.kind === "ok"`). TypeScript's own narrowing is not used, because it outlasts a call that
  changes the property. The same goes for deciding whether an operand is a primitive.
- A fact ends when any term in it ends: a fact about `xs[i]` ends when `i` is assigned.
- Facts never flow into nested functions; they run later.

**What counts as an effect.** Everything not on this list: literals; reading a name, property or
element (unless it may be a `get` accessor or an `accessor` field, or its key may name one); operators whose operands are all primitives; assigning to a local variable; array and object
literals without spread; creating a function; iterating a string; and the Wave 1 built-ins with
primitive arguments, when they are global functions or called on a primitive or a global object. A method of any other
object may be a subclass's own (`m.get("a")`, `xs.includes(1)`), and so may an array's iterator. So other calls, `new`, `delete`, `await`, `yield`, tagged templates, property writes,
other iteration, and an operator that could call `valueOf` or `toString` are all effects. A labelled
block or macro call the walk does not recognise is an effect too, and a function that contains one gets
no per-exit proofs, because it may hide a `return`.

A condition that contains an effect or an assignment (`if (s.n > 0 && reset(s))`) gives its facts first,
and then the effect or assignment ends the ones it touches.

**Joins.** Where paths meet, a fact survives only if it holds on every path that reaches the point; a
branch that exits does not count. A loop, `switch`, `try` or labelled statement uses one rule: take the
facts from before it, drop every one that anything inside it could end, and use the result both at the
start of each of its blocks (loop body, `case`, `try`, `catch`, `finally`) and after it. A fact found
inside such a block lasts only to the end of that block. This is what keeps a second pass of a loop, or
a `catch` after a failed `assert:`, from relying on something no longer true.

Loop invariants are out of scope.

**Postconditions per exit.** An `ensures` condition is proven when it is proven at every exit: each
`return e`, each bare `return`, and the end of the body if it can be reached. At `return e` the goal is
the condition with `e` substituted for `result`, using the facts that remain after `e` is evaluated. It is substituted, not
added as a fact `result === e`, because that equality is false when `e` is `NaN`. A ternary `e` splits
into two exits. If `e` contains an effect (`return next()`)
or the prover cannot parse it, nothing is known about `result` at that exit, and
the effect has already ended the facts it touches.

The check runs after the function's work is done, so what the proof used must still hold then. A goal
about anything but stable names is not proven per exit when:

- the exit is inside a `try` or `catch` whose statement has a `finally`, in the scope of a
  `using` declaration (in a block, in the head of a `for` or `for…of`, or in any clause of the same `switch`), or
  inside a `for…of` over anything but a string (returning closes the iterator, which can run its code); or
- the function is `async`. There, `result` is the awaited value, so `e` must also have a primitive type.

For `add` above, the goal becomes `a + b > 0`, which `a > 0` and `b > 0` prove. For `abs` the first path
has `n < 0` and the goal `-n >= 0`, which holds. The second has `!(n < 0)` and the goal `n >= 0`, which
does not follow: `abs(NaN)` returns `NaN`, so the runtime check stays, correctly. With `n: Finite` both
paths prove.

**Bodies that give no facts.** A body another macro has rebuilt (a public method of an `@invariant`
class), a body that names `eval` or `arguments`, any body in a file that activates or declares a typeclass with
operators (`a === b` may then call an instance), and any body compiled without `strictNullChecks`.
Constants are looked up only in the file being compiled, because a build does not redo a file when
the value of a constant it imports changes. Prover plugins are not asked about `assert:` or per-exit goals.

**New prover rules.** `a + b > 0` proves today. These do not, and need rules with their own fuzz cases:

- unary minus: `-n >= 0` from `n < 0`;
- negated comparison: `!(a < b)` gives `a >= b` only when other facts show that neither side is `NaN`.

### Wave 4: a callee's `ensures` is a fact at its call sites

**Summary.** For a function `f`, its summary is the `ensures` conditions that mention only `result`,
when it is of an immutable primitive type, and parameters that are stable names (Wave 3); `old(p)` of
such a parameter is `p`. Conditions that call anything but the Wave 1 built-ins are left out. Conditions about object state (`account.balance`) are left out: an alias can change
it between the call and the use.

**Use.** At `const y = f(a1, a2)` in a `@contract` function, or `const y = await f(a1, a2)` for an
`async` callee, the summary becomes a `callee-ensures` fact from that statement on. Parameters are
replaced by their arguments, matched by position, and `result` by `y`, all at once and by symbol, so no
name is captured. The call gives nothing if:

- an argument for a parameter the summary mentions is not a stable name (Wave 3) or a literal. A `let`
  does not qualify: in `f(n, (n = 5))` the fact would use the new `n`;
- such an argument is missing, or could be `undefined` where the parameter has a default;
- the call spreads arguments, or the parameter is a rest parameter;
- an `async` callee is not awaited, or the callee is a generator.

**When the fact holds.** Only if `f`'s `ensures` check is emitted or proven in `f`'s build. A
stripped check gives no fact (D3).

**Resolution.** The callee expression must be a name that resolves, through aliases and renamed imports,
to a function declaration. For a static method it must be `C.m`, where `C` resolves to the class
declaration itself. The type of the callee is not enough: in `function h(g: typeof clamp)`, `g(1, 2, 3)`
has `clamp`'s signature but can be any function, and a value of type `typeof C` can be a subclass that
overrides `m`. The summary is cached per `ts.Program` keyed by declaration identity: the
"derive from the declaration" shape in `CLAUDE.md`, safe here because `ensures` blocks are written by
the user, not synthesised by a macro. The code says so in a comment.

**Rebuilds.** An `ensures` block is in the function body, so TypeScript's builder does not re-emit
callers when it changes: weaken an `ensures` in `watch` and the caller keeps its removed check. The
summary must count as part of the file's declaration for this purpose. The wave adds a watch test that
weakens a callee's `ensures` and expects the caller's check back.

**Across packages.** The `ensures` block is in the function body, which a `.d.ts` drops. The
`@contract` macro writes the summary into the declaration's JSDoc, merged into the existing block as
`@decidable` already is:

```ts
/**
 * @contractEnsures result >= 0
 * @contractStatus checked
 */
export declare function abs(n: number): number;
```

`@contractStatus` is `proven` when every `ensures` was proven, `checked` when the rest have runtime
checks, and `stripped` when any unproven one was stripped. A declaration with no status gives no fact.
After `proven` come the assumptions the proofs used, other than `body` and including those inherited
from callees (`proven object-state`), so a caller's report row shows what the callee relied on.
The names have a prefix because `@requires` and `@ensures` already appear in other projects' JSDoc
(`@requires` means "needs this module"), where they would be misread. A consumer reads the tags through
the checker, so a renamed import keeps them, and parses them the way `@refinement` tags are parsed today
(`prover/refinement-index.ts`). They only become facts; no code is generated from the text.

**Methods.** Functions and static methods only. An instance method can be overridden by a subclass
with a weaker `ensures`, so its summary is unsound without behavioural-subtyping rules; that is a
follow-up.

**Decided while building.** The text above leaves these open. Each choice keeps a check where it could
otherwise be removed wrongly.

_Which functions have a summary._

- Functions declared at the top of a module, and static methods of classes declared there. Not a nested
  function, and not one written in JavaScript.
- Nothing else may have changed the function: no assignment to its name, or to the static method, in its own
  file or the caller's, found by name; no `eval` in either; no decorator or macro on it but `@contract` and
  `@pure`; no static member with a computed name in the class. Overloads are fine in source. In a `.d.ts` they
  give nothing, because nothing says which of them the tags are about.
- A summary takes a condition whole or not at all: `result >= 0 && result < LIMIT` gives nothing, since a module
  constant is not something a caller may see. A parameter with the name of a global gives nothing either.
- No function in a file that activates or declares a typeclass with operators, or that contains the text
  `no typesugar` (an opt-out).
- A call in the function's own file may be replaced by a copy of the body without its checks, when an argument is
  an instance the transformer can read. It goes by the argument, whatever the parameter's type, and takes any `const`
  with a generic type for one. So such a call gives nothing when an argument names an object literal, or is a
  property or a call without arguments that isn't a primitive, or when a parameter's default is a call
  (`= implicit()`). [#210](https://github.com/typesugar/typesugar/pull/210) turns those copies into calls again, and
  then this rule can go.
- A function that its own file replaces (`K.m = traced(K.m)`) gets no tags in the `.d.ts`: a consumer can't see the
  assignment.

_At the call._

- An argument has its declared type. A type TypeScript narrowed on the way to the call may be out of date.
- **Recursion.** A call gives nothing if the callee can call the caller again, directly or through other functions
  with summaries. This also covers the case where the callee's check is emitted. It is stricter than needed: a promise about a
  call that has returned could be used, by induction on the depth of the calls.
- A build that strips postconditions uses no summary of its own functions, even of one it could prove. Its
  `.d.ts` still says `proven` where that holds.

_Packages._ The program's own package is the one whose `package.json` is nearest to the caller. Another
package's function gives facts only through its `.d.ts`, even where the program reads its source: that source
is built with settings of its own. `@contractStatus` counts conditions callers can't use too. The assumptions
follow `checked` as well as `proven`, since some of its conditions may be proven. Tags are ignored, with no error, when there is
not exactly one status, when a word of it is unknown, or, one condition at a time, when the text can't be read.
A condition whose text a comment can't carry (a backtick, `@`, `*/`, a line break) is not written.

_Rebuilds._ While a file expands, the macros record which other files they read (`cross-file-facts.ts` in
`@typesugar/core`): a function's `ensures:`, `requires:` or `@pure`, and the tags of a refined type. A file is
_used_ when the output or an error rests on what it says, and _seen_ when something declared there was looked at and
says nothing yet, such as a called function without a `requires:`, or that a function never returns. The record is a log. Each fact still comes from its declaration.

Types are not recorded one by one, since a macro can ask the checker for any of them: `result > 0` is proven from the
parameter's `size: number`, and falls when that becomes `any` three files away. So a file that a macro changed rests on
every type it can reach. That includes the files that declare something for all files (globals, a script, a part of another
module), with what those import.

- The pipeline (bundler plugins, the editor) depends on the project files a file imports, directly or not, and on those
  that declare something for all. A workspace package's files are the project's own. For an installed package it depends on
  the `package.json`, and for a fact from one also on the declaration files on the way to the fact and those that they
  import. A cached result, in memory or on disk, also names the imports that could lead to another file, and is used
  only while each leads to the same one. If the program itself holds an outdated import, the file is expanded with a new program.
  The key of the disk cache includes the contracts settings.
- `typesugar watch` emits a file again when a used file has changed, when a seen file has changed what it
  declares, or when a name may now come from another file. What a file declares is its text without the bodies of
  functions that state their return type, except for the contract blocks in them. Any file is also
  emitted when a type may have changed in anything it can reach, whether or not a macro changed it: a check that found nothing
  wrong, such as that of a cast from `any`, leaves no record. An edit in the body of a function that doesn't state its return
  type counts only if its signature is another. TypeScript's own builder stops at a re-export whose
  text is the same, and with `isolatedModules` looks at the edited file only. A file that used a
  fact is also emitted when anything it imports, directly or not, has changed what it declares, and when a file that
  imports it back has changed at all, since a promise doesn't hold for a caller that the function itself may call.
- `typesugar watch` prints and counts what the macros reported in a file in every cycle, until the file is expanded again
  or leaves the program. So a file with an error or a used `@ts-expect-error` is also expanded again when anything it
  imports, directly or not, has changed at all: the cause may be gone. With `incremental` or `composite`, the first cycle
  emits every file, because `.tsbuildinfo` doesn't say what a file relied on or what was reported in it. With
  `noEmit` and `emitDeclarationOnly`, for which TypeScript runs no transformers, watch expands the files itself.
  `noEmitOnError` is decided on what the cycle reports: TypeScript's own decision counts errors that only the
  expansion resolves, and no macro errors.
- A ts-patched `tsc` that keeps its output (`--incremental`, `composite`, `--watch`, `--build`) can do neither. It uses
  only the promises of functions in the caller's own file.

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

- **Run time.** Ordinary functions, exported by `@typesugar/contracts`. They read every index from 0 up to
  the length, so a hole in a sparse array counts as `undefined`, as `for…of` reads it. `every` would be wrong:
  it skips holes, so `[, 5].every((x) => x >= 0)` is true. `range(lo, hi)` is the integers from `lo` up to
  `hi`. The predicate must be pure (Wave 1). A check over an array costs O(n) per call; the guide says so
  beside the example.
- **As a fact.** `forall(xs, (x) => P(x))` gives `P(e)` for an element `e` read as:
  - the binding of `for (const e of xs)`;
  - `xs[i]` with `i` proven an integer in `[0, xs.length)`. This covers a `const` index; a counted
    loop's `let i` needs a loop invariant, which is out of scope.

  The fact about `xs` is a path fact: it ends at the next effect, a loop drops it if anything in the
  body has an effect, and it carries `object-state`.

- **As a goal.** `forall(xs, (x) => P(x))` is proven when `P(x)` follows from the facts of `xs`'s
  element type when `xs` is frozen (`Frozen<Positive[]>` gives `x > 0`, with `refined-element`), or from another `forall` fact
  over the same `xs`. One proven from the type is guarded. `exists` as a goal is rarely provable and is usually a runtime check.
- **In the prover.** Facts are strings (`TypeFact.predicate`, parsed by `prover/expr.ts`), so a `forall` is
  recognised from the AST when the fact is collected (resolving the callee symbol). It is stored under a name
  of its own, with what it says of an element, and never matched by its printed name. Quantified conditions are
  not written to the `.d.ts`: summaries cover primitives only (Wave 4).

**Decided while building.**

_Functions, not macros._ A macro would expand to `xs.findIndex(...)`, which a subclass can override with one that lies or
has effects, and the prover would then rely on it. One function gives the meaning the prover assumes, with or without
the transformer. It also works under any name with nothing to expand, and for `result`, which has no type
in the source: the element type is `any` where there is nothing to infer it from. It costs about 1.5 ns per element where `findIndex` or a loop in place costs about 0.95 (1,000 numbers, Node).

_What they accept._ A `range`, or anything with a length and indexes: an array, a tuple, a typed array or a string.
A `Map` that reaches one through the untyped `result` throws a `TypeError`: read as an array of no elements, it would pass every
`forall`. A `range` has only integers (`range(0.5, 3)` is 1 and 2), is empty unless `lo < hi`, and throws a `RangeError` for a
bound past the safe integers, where the loop would never end.

_Which quantifiers give facts._

- The predicate is an arrow function or a function expression written in the call, that only returns an expression. It has at
  most two plain parameters, and is not `async` or a generator (their results are always truthy).
- The array is declared an array or a tuple, or one that a type only adds properties to, such as `NonEmptyArray` or `Vec`.
  A type that declares an iterator or an element of its own (`number[] & { get 0(): number }`) gives nothing.
  One of a class that extends `Array` gives nothing. An array of `any` given to a predicate that says `(x: number)` gives nothing.
- A `forall` over a `range` proves only the same condition again, and so does an `exists`. The opposite of a `forall` gives nothing.
- A `forall` whose predicate has a part the prover can't read (`x.toFixed(2) !== "1.00"`) still gives the other parts.
  One that calls a function of the user's gives nothing, `@pure` or not: such a call is an effect (Wave 3).

_When a `forall` fact ends._ With the next effect, or when a variable that its predicate names is assigned. A predicate
is part of the condition, so one with an effect ends the facts, as any condition does.

_The loop._ `for (const x of xs)` gives `P(x)` only when neither `xs` nor the body of the loop has an effect or assigns a
variable that the `forall` uses. An array's own iterator is an effect in Wave 3. Here it is trusted to give the elements and do
nothing else, because no fact could reach a loop otherwise; the guide lists that with `object-state`. The same holds for a loop
inside the loop. No fact comes from `for await`, from a pattern (`const { n } of xs`), or from a loop over an existing variable. With `let`, the
fact ends when the variable is assigned.

_An index in bounds._ `0 <= i`, `i < xs.length` and `Number.isInteger(i)` must each be proven. A length is never `NaN` or negative, so
`if (i < 0 || i >= xs.length) return` and `if (xs.length === 0) return` count.

_The element type_ is proof only when the array's own type is `Frozen` (Dean, 23 Dec 2026): `Frozen<Positive[]>`, or a `Vec`. `readonly Positive[]` gives
nothing, not even on entry: `const ns: number[] = ps; ns[0] = -5; total(ps)` compiles with no cast, and `total` can't
see it. A type guard does the same the other way round (`ns.every(isPositive)` makes `ns` a `Positive[]`). With the
check removed, such a program would do something else than with proving off. Tracking aliases was rejected because it
can't see through a call, and an error for the widening because it would refuse ordinary code.
What the type of a frozen array says of its elements lasts for the whole function. The proof has a source of its own,
`refined-element`, since freezing the array didn't check them: `freeze(ps)` keeps a wrong element, or a hole
(`new Array<Positive>(3)`). A copy that isn't frozen may have the type too, from a function that copies a `T` and returns it as a `T`; the guide lists both.

_A guard, not a removal_ (Dean, 23 Dec 2026). A `forall` proven from the type of a frozen array becomes
`if (!Object.isFrozen(xs) && !forall(xs, …)) throw …`. The loop is all that the proof saves, and the guard costs 5 to 25 ns
for an ordinary array of any length, so an array that code without type checks passes unfrozen can get its full check. A
condition with no loop is still removed, because the guard costs as much as it does.

- The guard is about the parameters whose frozen type the proof used, and the check is skipped only when each is frozen.
  They need not be the array of the `forall`: `forall(ns, (_, i) => ps[i] > 0)` is about the elements of `ps`, and about
  `ns` too if its type gives the length. Where a name means something else at the condition, as in `ensures: (ps) => …`,
  the check stays whole.
- The guard calls the global `Object`, as `globalThis.Object` where the file has an `Object` of its own. Where it has a
  `globalThis` too, the check stays whole.
- A later proof may use the `forall` as if its check had run. If the array isn't frozen, it did run, and the fact ends at the
  next effect. If it is, the elements are those it was frozen with, and the proof trusts `refined-element`, as it did
  already. So the same `forall` with nothing run in between is removed, and after an effect it is guarded again.
- The report counts and lists these as `guarded`. A caller sees `@contractStatus proven`, with `refined-element`.
- `Object.isFrozen` is true of a string, a number or `undefined`, so a wrong value of those kinds is not checked.

_Two additions to Wave 3._ A goal `a || b` is proven when either side is: a search promises `result === -1 || result >= 0`. And a
`requires:` is tried against the facts of the parameters' element types.

_A proof skips nothing that can throw._ `os[0].n > 0 || ok` throws for an empty `os` even when `ok` is true, because its left side
comes first. So `a || b` is proven from `b` only where reading `a` can't throw. Reading a property of a value that may be missing can
(an element, or the `o` of `o!.n`), and so can `range`, `BigInt`, some methods of a string (`s.repeat(-1)`) and a predicate with a part the prover can't read. A
`forall` over an array that may be missing (`rows[0]`) is proven only from another one over it.

_The message_ of a failed `forall` is that of any condition; it doesn't name the element. Naming it would need a second pass over the
array after a failure, or another form of every check that contains a quantifier.

### Wave 6: a call that violates a `requires` is a compile error

When the caller's facts show that a call's arguments break the callee's precondition, the call violates
the contract every time it runs, whether or not the callee's build kept the check. It is reported at
compile time:

```ts
export function listen(port: Port): void {
  requires: {
    (port >= 1024, "privileged port");
  }
  // ...
}

listen(Port.refine(8080)); // unknown: `.refine` gives a Port, not its value; runtime check as today
clamp(level, 100, 0); // error: it requires lo <= hi, but lo is 100 and hi is 0
```

- **Summary.** The callee's `requires` conditions that mention only parameters that are stable and of
  an immutable primitive type (the Wave 4 rule). Across packages the macro writes them as
  `@contractRequires` tags beside `@contractEnsures`, read through the checker.
- **Arguments.** Each argument for a parameter the condition mentions must be a literal, a
  `comptime` value, or a stable name. A stable name brings its facts: refined type, `const` literal,
  and Wave 3 body facts at the call. Body facts are collected only for functions that contain such a
  call. Other argument shapes, and the call shapes Wave 4 excludes, make the call unknown.
- **Query.** Substitute the arguments and ask the prover to prove the condition's negation (the
  linear layer already detects contradictions). Proven negation: an error naming the condition, the
  argument values and the facts used. Proven condition or unknown: nothing changes, and the callee's
  check still runs. If the facts contradict each other, the call is in code that cannot run by its types
  (`if (n < 0)` with `n: Positive`, a common defensive guard). Anything could be proven there, so
  nothing is reported.
- **Optional warning.** `contracts.warnOnUnprovenCallSite: "off" | "warn"` (default `"off"`) reports
  calls whose precondition could not be proven, the call-site counterpart of `warnOnFallback`.
- **Report.** Each `requires` gets counts: call sites proven, unknown, and violated. These are the
  numbers a follow-up PEP needs before it adds an unchecked copy of the function for proven call
  sites.
- **Deliberate violations.** A test such as `expect(() => clamp(5, 100, 0)).toThrow()` is correct code
  that breaks a contract on purpose. `// @ts-expect-error` above the call accepts it, and the wave tests
  that in builds, `typesugar check` and the editor. Plain `tsc`, which does not run the prover, would
  call the directive unused, so such a file is checked with `typesugar check`.
- **Methods.** Functions and static methods only, resolved as in Wave 4.

This wave only adds errors. A wrong fact can produce a false error that names the fact, but it
never removes a check. The compiled output is that of Wave 5, plus the `@contractRequires` tags.

**Decided while building.**

_When a condition is broken._ When it contradicts what is known at the call: together they can't be true. It is not
enough that nothing supports it. What is known never includes the condition itself, and a call is judged only where the facts agree
with each other.

_Which calls are judged._ The whole file is walked, module code and functions without a contract included, by the
rules for a contract function's body (Wave 3), with these additions:

- A function made in a place knows what is known there of names that nothing assigns, and what its own parameters' types
  say. A hoisted function knows only what holds at the start of its block, since it can be called from there.
- A call is not reached after a `return`, a `throw`, an endless loop or a call of a function that never returns, or
  in a branch that the facts exclude. It counts as unknown.
- Code that another macro may rewrite is not judged: an unknown macro's arguments, a function or class with
  another macro on it. Nor is code the user opted out of typesugar, a JavaScript file, a file with no import or
  export, or one where an operator may be a macro's.

_Which functions never return._ Those declared to return `never`, and those with no return type written whose body nothing
leaves. The type of the call doesn't tell: `last([])` is `never` where `last<T>(xs: T[])` returns a `T`, and it returns.

_What is sure to be there._ A name that takes its value from an element, a record or a `!` (`const s = ss[0]`) may hold
`undefined`, so a proof of `s.length > 0 || ok` from `ok` alone keeps the check (Wave 5's rule, which looked only at
the element itself). A parameter's type is believed. A call is judged as its function sees it, by the parameter's type.

_What a contradiction is looked for in._ The new fact and those connected to it by a variable. The rest agreed before, and
asking again made the time grow with the cube of the length of a `switch`.

_Conditions that throw._ A condition of `o!.n > 0 && lo <= hi` may throw a `TypeError` before it gets to `lo <= hi`. That is not the
callee's `PreconditionError`, so neither a part that can throw nor what follows it is used. A part that the prover
can't read and that can't throw (`Number.isInteger(n)` of an unknown `n`) doesn't stop a later one from being found broken: the
check fails either way.

_Neither the mode nor the callee's build matters._ The error is there with `mode: "none"`, with the preconditions
stripped, and for a package built without checks. Then nothing stops the wrong call at run time, so the error is worth more. It is
also there for a call in the callee's own file, though `specialize` may put a copy without checks in its place (Wave 4 gives no
facts there): the call breaks the contract either way.

_Facts come from what does run._ A check that this build strips says nothing to the calls after it, so
fewer broken calls are found with `mode: "none"`.

_What stays unknown_, and so may be broken without an error:

- an argument that is a `let`, an expression (`lo - 10`), an omitted default or a spread;
- a value that two `case`s of a `switch` share;
- a call through a namespace import (`geometry.clamp(…)`), as in Wave 4;
- an element of a `readonly Positive[]`, whose type proves nothing (Wave 5); one of a `Vec<Positive, N>` is known;
- what only a custom algebraic rule or a prover plugin could tell: neither is asked for a negation.

_The message_ gives the condition as written, the argument for each parameter it names, the facts that contradict it, and
the message the condition carries. Where a fact is trusted, it says so and gives the source (`refined-parameter`), so that the reader
can tell a wrong call from a wrong type.

_`@ts-expect-error` goes above the line of the call itself_, as for TypeScript's own errors. TypeScript doesn't know that
the prover used the directive and reports it as unused (TS2578), so each host that shows TypeScript's errors leaves
that one out: `typesugar build`, `check` and `watch`, the declaration build and the editor. `// @ts-nocheck` accepts every such error in its
file. A build with proving off, and `tsc` with or without `ts-patch`, still call the directive unused.

_Two codes._ TS9901 is the error, TS9902 the optional warning.

_The counts_ cover every call the walk resolves, once per condition. A call that a directive accepts counts as
violated. A condition of this program's is counted where it is written; one of another package's, which has no place in this
program, is listed under the package's name. The text report leaves out a
condition that no call is about; the JSON has it.

_A `requires` that a callee gains_ is found by `typesugar watch` too: the caller has _seen_ the callee's file (Wave 4,
Rebuilds). The pipeline does this for the project's files, and for an installed package when its `package.json` changes.

_What a rebuild can still miss._

- An installed package edited in place, with the same `package.json`, in the pipeline: its declaration files may be hundreds,
  and only those behind a fact are looked at.
- A new refined type with the brand of another, in a file that the reader doesn't import. For a type that has lost its
  alias the check of a `widen` looks through the whole program, so only a fresh build reports it.
- A malformed tag is reported in the first file that reads it. When that file stops reading it, the next reader
  keeps its result without the warning.

Under `watch` a check can also stay in after an edit is undone, until its file is next emitted. That is safe.

## No-gos

- Skipping the callee's check at call sites that prove its `requires` (an unchecked copy of the
  function; follow-up PEP, informed by Wave 6's counts).
- Loop invariants and termination measures.
- Instance-method summaries (behavioural subtyping).
- An SMT solver in the default prover; `registerProverPlugin` remains the route.
- Quantifiers over objects, maps or sets; arrays and `range` only.

## Waves

| Wave | Contents                                                                                                                                 | Size | Depends on |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- |
| 1    | Purity check on conditions and `@refinement` predicates; `@pure` on accessors, in `.d.ts` and rejecting writes; guide update             | S    | –          |
| 2    | Fact `source`; `--contracts-report`; cast, `any` and `widen` rules as a per-file pass; `unsafeRefine` export; guide threat-model section | L    | –          |
| 3    | Body facts by symbol; joins and effects; per-exit postconditions; `assert:` label and placement errors; two prover rules                 | L    | 1, 2       |
| 4    | Callee summaries, call-site facts, `@contractEnsures`/`@contractStatus` in `.d.ts`, watch re-emit                                        | M    | 2, 3       |
| 5    | `forall`/`exists`/`range`, prover quantifier facts and goals                                                                             | M    | 1, 3       |
| 6    | `requires` summaries and `@contractRequires` tags; negation query at call sites; errors; optional warning; report counts                 | S    | 3, 4       |

Each wave extends `tests/prover-soundness.test.ts`: for every proof it adds, values that satisfy the
facts must not falsify the goal, including `NaN`, `±Infinity` and `-0`. From Wave 3 on, a second suite
compiles small programs with proving on and off, runs both, and requires the same result or the same
error. It starts with the cases that shaped the rules above: a mutation late in a loop body, a closure
that assigns a `let`, `finally`, a sparse array, a shadowed name and a function with no `return`.

## Decisions

Decided by Dean, 2026-12-20:

- **D1. The label is `assert:`**, throwing `AssertionError`.
- **D2. Impure conditions are errors**; reads through an unannotated getter are warnings.
- **D3. A stripped callee check gives no fact.** A fact crosses a function boundary only when
  something guarantees it: the callee's check runs (`@contractStatus checked`) or was proven
  (`proven`). A library built with `mode: "none"` or `"assertions"` says `stripped`, so its callers
  keep their own checks and still catch a library bug. Stripping only removes runtime checks; it
  never adds trust. The rejected option, a fact marked stripped in the report, would remove more
  caller checks but leave a library bug caught nowhere.
- **D4. Assumptions are reported, not gated.** PEP-055 already gates macro packages; a dependency's
  contract tags are trusted as its types are, and the report names the package.
- **D5. Refined values come from a check or `unsafeRefine`.** Casts to refined types and `any`
  flowing into refined positions are errors (Wave 2).
- **D6. Waves run in order 1–6.** Wave 6 was added at Dean's request on 2026-12-20.

## Worked example: the end state

One file after all six waves, with `proveAtCompileTime: true` and `mode: "full"`.

```ts
// volume.ts
import "typesugar/required";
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

(TypeScript reports TS2695, "left side of comma operator is unused", on the `(condition, "message")` form
today. That is an existing bug in the documented syntax, not part of this PEP.)

What the prover does with each condition:

| Condition                         | Outcome | Why                                                                                                                                                                          | Sources                                                    |
| --------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `clamp` requires `lo <= hi`       | runtime | nothing implies it; once checked it is a fact for the rest of the body, and `lo`, `hi` are known not `NaN`                                                                   | –                                                          |
| `clamp` ensures `result >= lo`    | removed | proved at each of the three returns: `lo >= lo`; `hi >= lo` from `lo <= hi`; `x >= lo` from `!(x < lo)`, which means `x >= lo` because `x` is `Finite` and `lo` is not `NaN` | `body`, `refined-parameter`                                |
| `clamp` ensures `result <= hi`    | removed | same three returns                                                                                                                                                           | `body`, `refined-parameter`                                |
| `volumePercent` ensures           | removed | `clamp`'s summary with `lo := 0`, `hi := 100`, `result := v` gives `v >= 0` and `v <= 100`, the goal at `return v`                                                           | `callee-ensures` (`clamp`, which used `refined-parameter`) |
| `firstAbove` requires `forall(…)` | runtime | a check on the input, O(n); once checked it is a fact                                                                                                                        | –                                                          |
| `firstAbove` ensures              | removed | `return l`: the `forall` fact gives `l >= 0 && l <= 100` for the `for…of` binding (the loop body has no effect); `return -1`: constant                                       | `body`, `object-state`                                     |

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
  if (!forall(levels, (l) => l >= 0 && l <= 100)) throw new PreconditionError("level out of range");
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
 * @contractRequires lo <= hi
 * @contractEnsures result >= lo
 * @contractEnsures result <= hi
 * @contractStatus proven refined-parameter
 */
export declare function clamp(x: Finite, lo: number, hi: number): number;
/**
 * @contractEnsures result >= 0 && result <= 100
 * @contractStatus proven callee-ensures refined-parameter
 */
export declare function volumePercent(level: Finite): number;
/**
 * @contractEnsures result >= -1 && result <= 100
 * @contractStatus proven object-state
 */
export declare function firstAbove(levels: readonly number[], threshold: number): number;
```

`firstAbove`'s `requires` is about an array, so it is not exported.

The report shows what the removals relied on, and how many calls are proven to meet a `requires`:

```text
$ typesugar check --contracts-report
🧊 Contracts: 4 checks removed by proof, 0 guarded, 2 kept, 0 stripped by configuration

Removed checks, and what each one trusts:
  volume.ts:12:5  clamp ensures result >= lo  [linear]
      body, so x < lo
      body, so lo <= hi
      refined-parameter x: Finite, so Number.isFinite(x)
      body, so !(x < lo)
  volume.ts:13:5  clamp ensures result <= hi  [type]
      ...
  volume.ts:22:6  volumePercent ensures result >= 0 && result <= 100  [type]
      callee-ensures (clamp: proven, refined-parameter), so v >= 0
      callee-ensures (clamp: proven, refined-parameter), so v <= 100
  volume.ts:34:6  firstAbove ensures result >= -1 && result <= 100  [linear]
      body, so forall(levels, (l) => l >= 0 && l <= 100)
      object-state, so forall(levels, (l) => l >= 0 && l <= 100)

Calls, and whether they are proven to meet a precondition:
  volume.ts:9:6  clamp requires lo <= hi  call sites: 1 proven, 0 unknown, 0 violated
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
  const e = clamp(c, 100, 0); // error (Wave 6): it requires lo <= hi, but lo is 100 and hi is 0
  return c;
}
```

## Risks

- **An unsound body fact removes a needed check.** The stability rules are the main risk: a missed
  effect silently drops a check. Mitigation: effects are everything not on a short list, so a construct
  nobody thought of ends facts rather than keeping them; the on/off comparison suite; the Wave 2 report
  makes every removal visible.
- **The Wave 2 rules are noisy.** Code that casts parsed JSON to a type with a refined property now
  fails to compile. The hit count on the case-study forks is measured before release, and
  `unsafeRefine` is a one-line answer.
- **An error on correct code.** A trusted fact that is wrong, or a mistake in the prover, makes a build fail. The
  error names the trusted facts, `// @ts-expect-error` accepts it, and random programs are run on every input to check that
  no call reported as broken ever meets the condition.
- **`.d.ts` tags drift from the code.** A hand-edited or stale `.d.ts` can promise more than the code.
  The `@contractStatus` tag and the report name the source; consumers trust `.d.ts` files as they
  already do for types.
- **Wave 1 breaks existing code.** Conditions that call unannotated helpers become errors. The first
  release can ship D2's warning option if the typesugar case-study forks (Turf, neverthrow, dinero,
  remeda) show many hits.
- **Quantifier checks cost O(n).** A `forall` in a hot function's postcondition can dominate. The
  guide gives the cost beside the example, and says how to strip the check.
