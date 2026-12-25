# Design by Contract

The `@typesugar/contracts` package provides Eiffel/Dafny-style Design by Contract for TypeScript: preconditions, postconditions, and invariants, backed by a multi-layer proof engine that eliminates runtime checks when conditions can be proven at compile time.

## Basic Usage

```typescript
import "@typesugar/contracts/syntax"; // activate requires:/ensures:/assert: block syntax
import { requires, ensures, invariant, old } from "@typesugar/contracts";

function divide(a: number, b: number): number {
  requires: {
    (b !== 0, "divisor must not be zero");
  }
  ensures: {
    (result * b === a, "result * b must equal a");
  }
  return a / b;
}
```

### Activation

The bare block form is import-scoped (PEP-052): `requires:`/`ensures:`/`assert:` blocks
only work in files that import the activation marker,
`import "@typesugar/contracts/syntax";`. Without it the labels are left as
ordinary JavaScript and the compiler warns (TS9224) with a hint naming the
import.

### Block form vs. inline form

A function's contract is its `requires:`/`ensures:`/`assert:` labeled blocks; it needs no tag or
decorator. The block form is the recommended way to write postconditions:

```typescript
import "@typesugar/contracts/syntax";
import { old } from "@typesugar/contracts";
import { Positive } from "@typesugar/type-system";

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
```

Rules for the block form:

- Each statement in a `requires:`/`ensures:`/`assert:` block is one condition — an
  expression statement, optionally `(condition, "message");`. The message must
  be a string literal (anything else is a warning and the default message is
  used). Any other statement (`const`, `if`, ...) is a compile error. A single condition needs no
  braces: `requires: amount > 0;`.
- `requires:` and `ensures:` belong at the top level of the function body. Inside another block
  (an `if`, a loop) they are a compile error; use [`assert:`](#assertions-assert) there.
- A condition of `requires:` or `ensures:` that uses anything declared in the function (a variable, a
  function, a class or an enum) is a compile error. `requires:` is checked before the function's own
  statements run and `ensures:` once it has its result, so neither has it. Write the condition with the
  parameters (and the result), declare the function it calls outside, or use `assert:` after the
  declaration.
- In a function with an `ensures:`, a `var` that declares a parameter again (`var n = n - 1`) is a compile
  error. Assign to the parameter instead.
- Blocks are supported in function declarations and methods (including
  `async` ones — postconditions see the awaited value). In arrow functions,
  function expressions, constructors and accessors the labels are a compile
  error, and so are `requires:` and `ensures:` in a generator function.
- A failed check throws `PreconditionError`, `PostconditionError` or `AssertionError` (all
  extend `ContractError`); `@invariant` throws `InvariantError`. The
  transformer adds the import from `@typesugar/contracts`.

Postconditions (`ensures:`) and `old()` use the block form because the check
must run at function exit and `old()` must be snapshotted at entry. The inline
`ensures(condition)` call form cannot capture pre-state with `old()` — the check
runs where it is written, not at function exit — so use a block for any
postcondition.

### Conditions must be pure

A check disappears when it is proven or when `mode` strips it, and any side effect in its condition
would disappear with it. So a condition that can have one is a compile error, in every form:
`requires:`, `ensures:`, `assert:`, inline `requires()`/`ensures()` and `@invariant`.

```typescript
requires: {
  next() > 0; // ✗ error: next is not declared @pure
  (count += 1) < 10; // ✗ error: assigns to count
  isSorted(xs); // ✓ if isSorted is @pure
}
```

A condition may read, compute and compare. These are errors anywhere in it, functions passed to a
call included:

- assignment, `++`/`--` and `delete`, except of a variable a callback in the condition declares, or of
  an object it creates;
- `new`, except of a built-in value (`new Set(xs)`, `new Date(ms)`; not `new Date()`, which reads the clock);
- `await`, `yield`, `using` and tagged templates;
- using up an iterator: looping over it, spreading it, destructuring it, or passing it to `Array.from`;
- a call to anything but:
  - a function or method with a [`@pure`](/guides/type-system#effect-system-annotations) tag. For a
    method of a union, every member's must be marked;
  - a built-in that only computes a result: `Math` (not `random`), the readers of arrays, strings,
    dates, `Map` and `Set` (`every`, `toSorted`, `match`, `getTime`, `has`, ...), `Number.isFinite` and
    its siblings, `Object.keys`, `JSON.stringify`, `Array.from`, `structuredClone`, the methods of an
    iterator made in the condition (`m.values().every(...)`, but not `flatMap`, whose function may return
    another iterator), and `.test` on a regular expression without the `g` or `y` flag, written in place
    or held in a `const`;
  - `old(...)`, `comptime(...)`, and [`forall`, `exists` and `range`](#every-element-of-an-array-forall-exists), whose
    predicate must be pure too.

```typescript
/** @pure */
function isSorted(xs: readonly number[]): boolean {
  return xs.every((x, i) => i === 0 || xs[i - 1] <= x);
}
```

`@pure` is your promise. In a file that imports `@typesugar/type-system`, the function is checked, be it
a function, a method, a getter, or a function held in a `const`, class field or
object property. The check reports a write to anything but the function's own variables and the
[objects it creates](/guides/type-system#effect-system-annotations), and a call to a function marked
`@effect(...)`. A call to a function marked neither way is allowed, so it is up to you that the function has
no effects.

Reading a property that runs a getter is a warning, unless the getter is marked `@pure`. An extension
method (`x.isShort()`) is reported as an unmarked call; call it as a function instead.

#### Effects that are not found

These run code that the check does not look at. They are the ones we know of; there may be others. If that code has an effect, the program behaves
differently once the check is proven or stripped:

- a `valueOf`, `toString` or `toJSON` method, called by an operator, a template literal, `String(x)`,
  `join` or `JSON.stringify`;
- getters read by `Object.values(o)`, `Object.entries(o)`, `JSON.stringify(o)` or `{ ...o }`;
- a subclass's method that overrides a `@pure` one, or a class's method that implements a `@pure` method of
  an interface;
- a function assigned later to a field or property marked `@pure`;
- the test of a refinement you define, run by its `is()`;
- inside a `@pure` function, a built-in that changes its argument (`xs.sort()`, `it.next()`) or an unmarked
  function;
- a function held in a variable or property whose type is that of a `@pure` function.

## Preconditions (requires)

`requires:` blocks validate inputs before execution:

```typescript
function withdraw(account: Account, amount: number): void {
  requires: {
    (amount > 0, "amount must be positive");
    (amount <= account.balance, "insufficient funds");
  }
  account.balance -= amount;
}
```

### Multiple Conditions

```typescript
function transfer(from: Account, to: Account, amount: number): void {
  requires: {
    (from !== to, "cannot transfer to same account");
    (amount > 0, "amount must be positive");
    (amount <= from.balance, "insufficient funds");
  }
  // ...
}
```

### Inline Style

Inline `requires(...)` calls are a shorthand for simple preconditions (checked
at function entry). Postconditions and `old()` need the [block style](#block-style)
below, because the check must run at function exit and `old()` must be snapshotted
at entry.

```typescript
import { requires } from "@typesugar/contracts";
import type { Positive } from "@typesugar/type-system"; // its declaration says x > 0

function deposit(account: Account, amount: Positive): void {
  requires(amount > 0); // elided when proveAtCompileTime is on (Positive type)
  account.balance += amount;
}
```

## Postconditions (ensures)

`ensures:` blocks validate outputs after execution:

```typescript
function abs(n: number): number {
  ensures: {
    (result >= 0, "result must be non-negative");
    (result === n || result === -n, "result must be |n|");
  }
  return n < 0 ? -n : n;
}
```

### The `result` Variable

Inside `ensures: { ... }`, `result` refers to the return value (unless the
function has a parameter named `result`, which then keeps its meaning — use
`ensures: (r) => { ... }` to name the return value yourself):

```typescript
function double(n: number): number {
  ensures: {
    result === n * 2;
  }
  return n * 2;
}
```

### The `old()` Function

Capture values from before execution:

```typescript
function increment(counter: { value: number }): void {
  ensures: {
    counter.value === old(counter.value) + 1;
  }
  counter.value++;
}
```

The argument runs once, when the function is entered. If it throws then, the error is thrown where the
condition reads the value, so a test around `old()` works as you would expect. Reading a name that exists
only later is an error:

```typescript
ensures: {
  node === null || node.n > old(node.n); // ✓ a null node is never read
  xs.every((x, i) => x >= old(xs[i])); // ✗ i does not exist at entry
  xs.every((x, i) => x >= old(xs.slice())[i]); // ✓
}
```

### Block Style

The `ensures:` block may also be written as an arrow taking the result:

```typescript
import "@typesugar/contracts/syntax";
import { old } from "@typesugar/contracts";

function withdraw(account: Account, amount: Positive): Balance {
  requires: {
    account.balance >= amount;
    !account.frozen;
  }
  ensures: (result) => {
    result === old(account.balance) - amount;
  };

  account.balance -= amount;
  return Balance.refine(account.balance);
}
```

## Assertions (assert)

An `assert:` block states what holds at one point of the body. It can stand in any block of the function:

```typescript
import "@typesugar/contracts/syntax";
import type { Finite } from "@typesugar/type-system";

function clampToByte(n: Finite): number {
  ensures: {
    result >= 0;
    result <= 255;
  }
  if (n < 0) return 0;
  assert: {
    (n >= 0, "negatives are handled above");
  }
  if (n > 255) return 255;
  return n;
}
```

A condition that fails throws `AssertionError`. With `proveAtCompileTime`, a condition that is proven at that
point leaves no code, as all three do here. Either way the statements after it can rely on it, so an
`assert:` is also how you give the prover a step it does not find itself.

`mode` strips assertions together with preconditions. A nested function has its own contract: an `assert:`
in a function declaration belongs to that function, and one in an arrow function or function expression is a
compile error.

## Every Element of an Array (forall, exists)

`forall(xs, predicate)` is true when the predicate holds of every element of an array, and `exists(xs, predicate)` when
it holds of at least one:

```typescript
import "@typesugar/contracts/syntax";
import { forall } from "@typesugar/contracts";

/** The first level at or above `threshold`, or -1. */
function firstAbove(levels: readonly number[], threshold: number): number {
  requires: {
    (forall(levels, (l) => l >= 0 && l <= 100), "level out of range"); // reads every level: O(n)
  }
  ensures: {
    (result >= -1 && result <= 100, "result out of range"); // proven, from the forall
  }
  for (const l of levels) {
    if (l >= threshold) return l;
  }
  return -1;
}
```

**The check costs O(n) on every call**: it runs the predicate on each element until one settles the answer. For 1,000
numbers that is about 1.5 µs (Node, a one-comparison predicate). In a function that itself reads only a few elements,
the check can cost more than the work. Then assert the elements you read instead (`assert: xs[i] >= 0;`), or strip the
check in production with [`mode`](#configuration).

Both also take a range of integers: `forall(range(from, to), (i) => ...)` runs from `from` up to `to`, which it leaves out.

```typescript
forall(range(1, xs.length), (i) => xs[i - 1] <= xs[i]); // sorted
forall(xs, (x, i) => i === 0 || xs[i - 1] <= x); // the same: a predicate may take the index
```

What they do at run time:

- They read every index from 0 up to the length. A hole in a sparse array is `undefined`, as `for…of` reads it;
  `xs.every(...)` skips holes.
- Of an empty array, `forall` is true and `exists` is false.
- The predicate's result counts as an `if` would count it: `(p) => p.name` is false for an empty name.
- They take a `range`, or anything with a length and indexes: an array, a tuple, a typed array or a string. TypeScript
  rejects a `Map` or a `Set`, and where it has no type to go by (`result` in a postcondition), it throws a `TypeError`.
  Spread it: `forall([...set], ...)`.
- `range(2, 2)`, `range(3, 0)` and a range with a `NaN` bound have no integers. Of fractions, `range(0.5, 3)` is 1 and 2.
  A bound that no loop could reach, such as `Infinity`, throws a `RangeError`.

They are ordinary functions, so they work under another name, without the transformer and outside a contract. A failed
check doesn't say which element broke it; for that, use an `assert:` in the loop.

What the prover does with them is under [What a `forall` says of an element](#what-a-forall-says-of-an-element).

## Class Invariants

`@invariant` decorators enforce class-level constraints:

```typescript
import { invariant } from "@typesugar/contracts";

@invariant((self) => self.min <= self.max, "min must be <= max")
class Range {
  constructor(
    public min: number,
    public max: number
  ) {}

  expand(delta: number): void {
    this.min -= delta;
    this.max += delta;
  }
}
```

The invariant is checked:

- After construction (including field initializers; a constructor is
  synthesized when the class has none)
- On every normal exit (any `return`) of each public instance method and
  setter

It is not checked for static members, getters, `private`/`protected`/`#private`
members, or when the method throws (the original exception propagates).

A method of an `@invariant` class can have its own `requires:`/`ensures:` blocks: its preconditions are checked first, then the body
runs and the invariant is checked, then its postconditions.

Another example, guarding a balance:

```typescript
@invariant((self) => self.balance >= 0, "Balance must be non-negative")
class BankAccount {
  balance = 0;

  deposit(amount: Positive): void {
    this.balance += amount;
  }
}
```

## Type Narrowing

Contracts narrow types in subsequent code:

```typescript
function process(value: string | null): string {
  requires: {
    value !== null;
  }
  // value is narrowed to string here
  return value.toUpperCase();
}
```

## Compile-Time Proof Elimination

The prover attempts to discharge each contract condition at compile time. When it
succeeds, the runtime check is eliminated entirely — there is zero runtime overhead
for proven conditions.

### Proof Engine Layers

The prover runs layers in order, stopping at the first success:

1. **Constant evaluation** — Static values, `comptime()` results
2. **Type deduction** — Facts from `Refined<T, Brand>` parameter types and from the
   [function body](#facts-from-the-function-body)
3. **Algebraic rules** — Equational laws (identity, associativity,
   commutativity), only when a fact asserts the property for that exact
   operation (e.g. `commutative(add)`)
4. **Linear arithmetic** — Fourier-Motzkin elimination over order constraints

Proving is opt-in (`proveAtCompileTime: true`) and **experimental**. Because a
proven condition has its runtime check removed, the prover is deliberately
conservative: it only reasons about comparisons between variables and numeric
literals (plus negation and two-term sums/differences, with IEEE floating-point–aware
rules), treats facts from refined parameter types as holding at function
entry, and takes none from a parameter whose value can change after it was
refined (an array or object, unless its refinement
[freezes it](/guides/contracts-refined#values-that-can-change)) or that
[can receive a value its type excludes](/guides/contracts-refined#parameters-that-give-no-facts),
`undefined` included, or that another parameter's default value assigns. Anything else falls back to a runtime check.

### Facts from the function body

A postcondition or an `assert:` is proven from what holds where it runs:

- **branches**: the condition of an `if`, a ternary, a `while` or a `for`, inside it;
- **early exits**: after `if (n < 0) return 0;`, that `n < 0` is false;
- **checks that ran**: a `requires:` or an earlier `assert:`, unless `mode` stripped it;
- **constants**: `const MAX = 100` or `const SIZE = comptime(...)`, declared in the same file;
- **functions called**: after `const v = clamp(x, 0, 100)`, what [`clamp` promises](#what-a-called-function-promises)
  about its result.

A postcondition is proven at every `return`, with the returned expression in place of `result`. If one
`return` can't be proven, the check stays for all of them.

```typescript
function magnitude(n: Finite): number {
  ensures: {
    result >= 0; // proven: -n where n < 0, and n where it is not
  }
  return n < 0 ? -n : n;
}
```

With `n: number` that check stays, because `n` may be `NaN`: neither `NaN < 0` nor `NaN >= 0` is true.
The same goes for every comparison known only to be false. Declare the parameter `Finite`, or test
`Number.isFinite(n)` first.

How long a fact lasts depends on what it is about:

| About                                                         | Lasts until                                                      |
| ------------------------------------------------------------- | ---------------------------------------------------------------- |
| a `const`, or a parameter never assigned, of a primitive type | the end of its scope                                             |
| a `let`, `var` or assigned parameter                          | it is assigned. If a nested function assigns it, it has no facts |
| a property or an element (`box.n`, `xs[i]`)                   | anything runs that could change an object (see below)            |
| the `length` of a string or a `Vec`                           | the string or `Vec` does                                         |
| a variable from outside the function that is not a `const`    | it has no facts                                                  |

Any object may be changed by a call, `new`, `await`, a write to a property, iterating anything but a string, or a `using`
variable when its block, loop or `switch` ends. The only calls that change nothing are the built-in functions a condition may
call, on a primitive or a global object and with primitive arguments: `s.trim()`, `Math.max(a, b)`. `m.get(key)` and
`xs.includes(1)` may run a subclass's own method.

A test of a property's type lasts as long as any other fact about it. In `if (typeof o.n === "number" && o.n > 5)`,
`o.n` is a number until something runs that could change `o`. After that it has the type it is declared with, even
where TypeScript still says `number`. The prover knows `typeof`, comparison with `undefined` or `null`, a test of
the value itself (`if (o.n)`), and a literal tag (`r.kind === "ok"`). It doesn't use `instanceof`, a type guard or
`switch (r.kind)` to narrow a property.

After an `if`, what holds on both paths is kept. Into a loop, a `switch` or a `try`, and out of it, go only the
facts that nothing inside can end. The prover finds no loop invariants.

The body gives no facts at all, and every check in it stays unless the parameter types prove it, when:

- the program is compiled without `strictNullChecks`, or the body uses `eval` or `arguments`;
- the function is a public method of an `@invariant` class, whose body the invariant's check wraps;
- the file activates or declares a typeclass with operators, because `a === b` may then call an instance.

A body that contains another macro which could expand to a `return`, such as a `seq:` block or `match()`, keeps
its postconditions' checks.

### What a `forall` says of an element

A `forall` that ran, or that an `if` tested, gives its predicate for each element read in one of these ways:

- the variable of a loop, `for (const x of xs)`, when nothing in the loop could change an object or assign a variable the
  predicate uses. Any call or `new` in the loop could, even in `throw new Error(...)`;
- `xs[i]`, with `i` proven to be an integer from 0 up to the length.

```typescript
function pick(xs: readonly number[], i: Int): number {
  requires: {
    forall(xs, (x) => x > 0);
  }
  ensures: {
    result >= 0;
  }
  if (i < 0 || i >= xs.length) return 0;
  return xs[i]; // proven: i is in bounds, and every element is above 0
}
```

A constant index works too: `xs[0]` after `if (xs.length === 0) return 0;`. The `i` of `for (let i = 0; ...)` doesn't, because
that takes a loop invariant. Use `for…of`, or start the loop with `assert: { Number.isInteger(i) && i >= 0; }`.

A `forall` is itself proven when its predicate follows, for any element, from:

- another `forall` over the same array: from `forall(xs, (x) => x > 1)`, `forall(xs, (x) => x >= 0)`;
- the type of the elements, when the array is a parameter whose type is [frozen](/guides/contracts-refined#values-that-can-change):
  `xs: Frozen<Positive[]>` proves `forall(xs, (x) => x > 0)`, and so does `v: Vec<Positive, 3>`. It gives `x > 0` for an element read as above, too.

An `exists`, and a `forall` over a `range`, is proven only by the same condition over the same values.

What a `forall` says lasts like any other fact about an element: until something runs that could change an object. What the
type of a frozen array says of its elements lasts for the whole function.

**A `forall` proven from the type of a frozen array is guarded, not removed.** Code that isn't type-checked can pass an
array that isn't frozen, so the check becomes:

```js
if (!Object.isFrozen(xs) && !forall(xs, (x) => x > 0)) throw new PreconditionError("...");
```

- A frozen array skips the loop, and any other gets the full check. The guard takes 5 to 25 ns for an ordinary array of any
  length (Node 22), where the loop takes about 2 µs for 1,000 numbers. An array that was made sparse, or whose elements
  were set with `Object.defineProperty`, takes longer.
- A `forall` that takes a fact from the type of several frozen parameters, as `forall(ks, (k) => xs[k] > 0)` can, is
  skipped only when each of them is frozen.
- The guard says that the array can't change now, not that its elements were ever tested: one that was wrong when the array
  was frozen is not found. Nor is a value that isn't an object, because `Object.isFrozen("ab")` and
  `Object.isFrozen(undefined)` are `true`.
- A condition with no loop, such as `xs[0] > 0` or `i.lo <= i.hi`, is still removed: the guard would cost as much as the
  check. So is the same `forall` again, when nothing ran since that could change an array.
- In a file with an `Object` of its own the guard calls `globalThis.Object`, which needs an ES2020 runtime.

**The type `readonly Positive[]` proves nothing about the elements**, and neither does `Positive[]` or a tuple.
TypeScript lets a caller write to the array through a wider type, with no cast, before the call:

```typescript
function total(xs: readonly Positive[]): number {
  requires: {
    forall(xs, (x) => x > 0); // stays, and throws below
  }
  return xs.reduce((sum, x) => sum + x, 0);
}

const ps = [Positive.refine(1), Positive.refine(2)];
const ns: number[] = ps;
ns[0] = -5;
total(ps);
```

To skip the loop, take a `Frozen<Positive[]>`, and freeze the values once they are checked:
`total(freeze(levels.map((l) => Positive.refine(l))))`, with both names from `@typesugar/type-system`. A `Positive[]` is then
a type error.

The prover reads a predicate that is written in the call and only returns an expression. It keeps the check, and learns
nothing, when the predicate is passed by name or calls a function of yours, `@pure` or not, and when the array is of
a class that extends `Array`. The type may be an array, a tuple, or one that only adds properties to them, such as `Vec`
or `NonEmptyArray`.

### What a called function promises

After `const v = f(a)`, the `ensures:` of `f` holds for `v`:

```typescript
export function clamp(x: Finite, lo: number, hi: number): number {
  requires: {
    lo <= hi;
  }
  ensures: {
    result >= lo;
    result <= hi;
  }
  if (x < lo) return lo;
  return x > hi ? hi : x;
}

export function volume(level: Finite): number {
  ensures: {
    result >= 0 && result <= 100; // proven: clamp promises it for lo = 0 and hi = 100
  }
  const v = clamp(level, 0, 100);
  return v;
}
```

A condition of `f` is used when all of these hold. Otherwise the caller's check stays.

- **The result goes straight into a `const`**: `const v = f(a)`, or `const v = await f(a)` when `f` is `async`.
- **`f` can only be one function**: a function of a module, under its own name, a renamed import or a re-export; or
  a static method called on the class that declares it (`Range.clamp(x)`). A variable or parameter that holds a
  function may hold another one, and a subclass may override an instance method. A call through a namespace import
  (`ns.f(a)`) is not used either.
- **The condition is about the result and the parameters alone**, and they are numbers, strings or booleans. It
  may use literals, operators and the [built-ins a condition may call](#conditions-must-be-pure). One about an
  object, a constant of its module or a parameter that `f` assigns is not used, nor is a `forall` or an `exists`.
- **Each argument it mentions is a literal, a `const` or a parameter never assigned**, declared with the
  parameter's type. In `clamp(level, 0, box.max)`, `result >= lo` is used and `result <= hi` is not.
- **The check of `f` ran or was proven.** One that `mode` or `strip` dropped is not used, so a check in the caller
  still catches a wrong result.
- **`f` doesn't lead back to the caller.** A proof about a recursive function doesn't use what the function itself promises.

A function has no promises for its callers when its file activates or declares a typeclass with operators, or
contains the text `no typesugar`, or when it is a generator or has another macro or decorator on it.

**Other packages.** The `ensures:` block is in the function's body, which a `.d.ts` doesn't have. So
the build writes what callers may use into the JSDoc of each exported function:

```typescript
/**
 * @contractRequires lo <= hi
 * @contractEnsures result >= lo
 * @contractEnsures result <= hi
 * @contractStatus proven refined-parameter
 */
export declare function clamp(x: Finite, lo: number, hi: number): number;
```

`@contractRequires` is for [calls that break a precondition](#calls-that-break-a-precondition). `@contractStatus` is about
all the function's `ensures:` conditions together:

| Status     | Means                                                                                 | Callers use it |
| ---------- | ------------------------------------------------------------------------------------- | -------------- |
| `proven`   | every condition was proven, some perhaps [guarded](#what-a-forall-says-of-an-element) | yes            |
| `checked`  | every condition was proven or is checked at run time                                  | yes            |
| `stripped` | configuration dropped the check of one not proven                                     | no             |

The words after it are what the proofs [trusted](#what-a-removed-check-trusts). With `removeComments: true`,
TypeScript leaves the tags out, and callers keep their checks.

**When a promise changes**, the files that relied on it are built again by `typesugar watch`, the bundler plugins
and the editor. The same goes for the types a file uses, for a `@refinement`, `@widens`, `@decidable` or
`@pure` tag, for a `requires:` that a called function gains, and for an import that now leads to another file. A
workspace package counts as part of the project. For an installed package the bundler plugins and the editor look at its
`package.json`: after editing its files in place, restart them, and delete the folder of the disk cache if you use one.
Restart the bundler too after adding a file that declares a global type which a file already used: until then that type was
an error, and the bundler plugins keep the output they had.

A [ts-patched `tsc`](/getting-started/environments/tsc#alternative-a-ts-patched-tsc) decides by itself what to
build again, and doesn't see such a change. So with `--incremental`, `composite`, `--watch` or `--build` it uses
only the promises of functions in the caller's own file. It can still miss a changed tag of a refined type that a file
imports indirectly: build without `--incremental` after such a change. Don't let `typesugar watch` and a ts-patched
`tsc --incremental` write to the same output folder: `tsc` would leave alone files whose promises have changed.

### Calls that break a precondition

With `proveAtCompileTime`, a call that breaks the `requires:` of the function it calls is an error:

```typescript
export function setVolume(level: Finite): number {
  return clamp(level, 100, 0);
  // ✗ error TS9901: This call breaks a precondition of clamp: it requires lo <= hi,
  //   but lo is 100 and hi is 0
}
```

The error means that the condition is false every time the call runs. What is known at the call decides that: the
arguments, the branch it is in, checks that ran before it, the types of refined parameters and what other functions promise.

```typescript
function percent(n: number): string {
  requires: {
    n >= 0 && n <= 100;
  }
  return `${n}%`;
}

export function show(n: number): string {
  if (n > 100) return percent(n); // ✗ error: n > 100
  if (n < 0) return "none";
  return percent(n); // ✓ no error: the function checks n when it runs
}
```

There is no error when the condition may be true, in code that can't run (after a `return`, or in a branch that a
refined type rules out, such as `if (n < 0)` with `n: Positive`), or for a call that can't be read:

- the arguments that the condition mentions must be literals, `comptime` values, `const`s, or parameters never assigned;
- the condition must be about parameters alone, and they must be numbers, strings or booleans;
- the function must be one that callers can [use the promises of](#what-a-called-function-promises): a function of a
  module or a static method, with no other macro on it.

**If the error looks wrong**, read its notes. They list each fact it relies on that comes from a type, another function or
an object, such as `the type of count, Positive, for count > 0 (refined-parameter)`. A cast in untyped code can make such a fact
false. [What a removed check trusts](#what-a-removed-check-trusts) says how each kind can be wrong. Three more cases have no note:

- **Code that only TypeScript's own types rule out**, such as the `default` of a `switch` that has a `case` for every
  member of a union. The call never runs, but it would fail if it did. Throw there instead, or meet the condition.
- **A function declared to return `never` that does return.** Nothing is expected to get past a call of it, so a later call
  that is right can be reported.
- **A function that a test replaces** (`vi.mock`). The call is judged by the function that is declared.

**A test that breaks a contract on purpose** says so with a comment on the line above the call:

```typescript
it("rejects bounds in the wrong order", () => {
  expect(() =>
    // @ts-expect-error clamp requires lo <= hi
    clamp(5, 100, 0)
  ).toThrow(PreconditionError);
});
```

Check such a file with `typesugar check` or in the editor. Plain `tsc` doesn't run the prover, so it calls the comment
unused, and so do a [ts-patched `tsc`](/getting-started/environments/tsc#alternative-a-ts-patched-tsc) and `typesugar check` without `proveAtCompileTime`.

**Nothing about the output changes.** The function's check stays, whether the call is proven or not. The error doesn't
depend on `mode` or `strip`: a call is as wrong in a build without checks.

`typesugar check --contracts-report` counts the calls of each function that has a `requires:`. A call that never runs, or
can't be read, counts as unknown:

```
Calls, and whether they are proven to meet a precondition:
  src/clamp.ts:3:5  clamp requires lo <= hi  call sites: 4 proven, 1 unknown, 0 violated
```

To see the unknown ones in the build as warnings ([TS9902](/errors/TS9902)), set `contracts.warnOnUnprovenCallSite: "warn"`.

**Other packages.** The build writes the conditions that callers can use into the `.d.ts`, as `@contractRequires` tags. They are
there whatever the package's build did with its checks.

### What a removed check trusts

A removed check is only as good as the facts that proved it, and so is a [guarded](#what-a-forall-says-of-an-element) one
that is skipped. To see them, run:

```bash
typesugar check --contracts-report        # =json for CI
```

```
🧊 Contracts: 2 checks removed by proof, 1 guarded, 1 kept, 0 stripped by configuration

Removed checks, and what each one trusts:
  src/area.ts:6:5  area requires width > 0  [linear]
      refined-parameter width: Positive, so width > 0 && Number.isFinite(width)

1 more removed check trusts nothing outside the code itself (--verbose lists them).

Guarded checks, skipped when the arrays they are about are frozen. That says they can't change now, not that their elements were ever tested, so each one trusts:
  src/area.ts:16:5  total requires forall(xs, (x) => x > 0)  [type]
      refined-element xs: Frozen<Positive[]>, so element > 0 && Number.isFinite(element)
      object-state, so element > 0 && Number.isFinite(element)
```

| Source               | Holds because                                                                                                                | Fails when                                                                                                                                                                                     |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `refined-parameter`  | the value was made by its refinement or by `unsafeRefine`, and cannot have changed (a primitive, or frozen when it was made) | it was made by one of the routes below, it is a copy that isn't frozen (see below), or JavaScript passed it                                                                                    |
| `body`               | a branch, an early exit or a check that ran says so                                                                          | never, if the prover is right                                                                                                                                                                  |
| `object-state`       | reading a property or an element twice, with nothing run in between, gives the same value                                    | the property is a getter behind a type that says it is a field, the object is a `Proxy`, or an array's class has its own iterator behind a type that says it is a plain array                  |
| `refined-element`    | the type of a frozen array says that each element was made by a refinement                                                   | an element was wrong or missing when the frozen array was made, the array is a copy that isn't frozen (see below; a guarded check finds it), or an element was made by one of the routes below |
| `callee-ensures`     | the check of the function that was called ran, or was proven                                                                 | another function ran in its place (see below), what its own proof trusted is wrong, or its package's `.d.ts` doesn't match its code                                                            |
| `custom-rule:<name>` | a rule you registered with `registerAlgebraicRule` says so                                                                   | the rule is wrong                                                                                                                                                                              |
| `plugin:<name>`      | a prover you registered with `registerProverPlugin` says so                                                                  | the plugin is wrong. It doesn't say which facts it used, so the report lists all it was given                                                                                                  |

For `callee-ensures` the report names the function, whether its condition was proven or is checked, what a proof of
it trusted in turn, and the package when it came from a `.d.ts`:

```
      callee-ensures (clamp from geometry: proven, refined-parameter), so v >= 0
```

A check on a constant (`1 < 2`) trusts nothing, and one proven from `body` facts alone trusts nothing outside
the function; the report counts those and lists them with `--verbose`.
Every removal also trusts the prover itself. A fuzz test in the package looks for values that satisfy the
facts and break a proven condition.

**Refined values come from a check.** A refinement's `.refine` (throws), `.from`, `.safe` and `.is` test the
value. The ways around them that TypeScript allows are compile errors, whether or not proving is on:

```typescript
import { Negative, Positive, unsafeRefine, widen } from "@typesugar/type-system";

declare function take(x: Positive): void;

take(5 as Positive); // ✗ error: a cast checks nothing
take(JSON.parse(text).level); // ✗ error: `any` where a refined type is expected
take(widen<Positive>(Negative.refine(-5))); // ✗ error: Negative does not widen to Positive

take(Positive.refine(JSON.parse(text).level)); // ✓ checked
take(unsafeRefine<Positive>(5)); // ✓ not checked, and in the report
```

For a [frozen](/guides/contracts-refined#values-that-can-change) type use `unsafeFrozenRefine`, which freezes the value.

The same goes for a type that holds a refined one: an array, tuple, set, iterable, promise or record of it, or an
object with a property of it. A cast is compared one level deep. An `any` is looked at three levels deep, so
`const rows: Row[] = JSON.parse(s)` is an error when `Row` has a `Positive` in it. A cast is accepted when the
value's own type already says that the part is refined, in every member of a union that has the part: `p as Positive`
from `Positive | undefined`, or `(shape as Circle).radius` where no other shape has a `radius` that is a plain
number. Writing through a cast (`(p as number) = -5`) is an error too.

To take values out of an `any`, check the refined ones as you go:

```typescript
const config: Config = { ...raw, level: Positive.refine(raw.level) }; // ✓ what comes after the spread wins
const rows: Row[] = raws.map((r) => ({ ...r, id: Positive.refine(r.id) })); // ✓

const { level } = raw; // TypeScript narrows a variable of type any, but not raw.level
if (Positive.is(level)) take(level); // ✓
```

`flatMap` and `Array.from` work like `map`, and `.filter(...)` or `.sort(...)` may follow. Give the variable its type:
without `: Row[]`, `rows` is an `any[]`, and passing it on is an error.

The report lists every use of `unsafeRefine` and `unsafeFrozenRefine`, every `Vec.from<T, N>(array)` (which takes the length on trust), and
every refinement you define, whatever name the file uses for them.

These routes are not found, so a value that came through one can break a proven condition. They are the ones we
know of; there may be others.

A value that was right and has changed:

- **A property or element that changes after `.is()` tested it.** TypeScript goes on treating `a.balance` as a
  `Positive` until the function itself assigns it:

  ```typescript
  if (Positive.is(a.balance)) {
    withdraw(a); // subtracts 100
    take(a.balance); // still a Positive to TypeScript, and may be negative
  }
  ```

  Test a copy: `const b = a.balance; if (Positive.is(b)) { withdraw(a); take(b); }`. A call can change the property, and
  so can an `await`, a write through another name for the object, `xs.reverse()`, a getter that gives a new value
  each time, and, for a `let`, a function that assigns it. The same goes for a union told apart by its tag
  (`if (r.kind === "ok") { reset(r); take(r.value); }`).

- **A copy made after the change.** The prover forgets what `typeof o.n === "number"` told it when a call changes `o`,
  but `const a = o.n` after that call still has the type `number`, and the prover believes the type of a variable. Copy
  first, then test the copy.

- **Writing through a wider alias.** `const ns: number[] = positives; ns[0] = -5` changes `positives[0]`, which
  `take(positives[0])` then passes as a `Positive`. So does passing `positives` to a function that takes `number[]`
  and writes to it. A property is the same: `const n: { p: number } = o; n.p = -5`. So is a cast of the object or an
  `any`: `(o as any).p = -5`.
- **An array that already held something else** when a frozen one was made from it. `freeze(positives)` checks nothing and
  `Vec.from(positives, 3)` only the length, so they keep what was written through a wider alias, and holes, whose elements are
  `undefined`: those of `new Array<Positive>(3)`, or of an empty array after `ps[1] = p`.
- **A copy that has a frozen value's type and isn't frozen.** `structuredClone(v)`, `Object.assign({}, v)`, and `{ ...x }`
  where `x` is of a type parameter `T extends Interval`, are errors. Not found: a function that takes any `T` and returns
  a copy as a `T`, such as lodash's `cloneDeep`, or `<T extends object>(x: T) => ({ ...x, hi: -5 })`. Give such a copy to the
  refinement again: `Interval.refine({ ...i })`.
- **A refined value that has changed, frozen by a function that takes any `T`**: `<T extends object>(x: T) => freeze(x)`.
  With `<T extends Freezable>` instead, a refined argument is an error.
- **`Object.assign(o, { level: -5 })`**, and `{ ...s, level: -5 }` where `s` is of a type parameter `S extends Config`:
  TypeScript goes on giving `level` the type it has in `Config`, refined or frozen. `Object.defineProperty`, and spreading a `Partial<Config>` whose
  property is `undefined`, do the same.
- **A getter behind a type that calls it a field**, in a [frozen](/guides/contracts-refined#values-that-can-change)
  value: freezing it doesn't fix what the getter returns.
- **A field that a frozen object inherits**: after `Range.prototype.hi = -5`, a frozen `Range` with no `hi` of its own has
  another one.
- **A class merged with an interface that extends a frozen type** (`interface Fake extends Interval {}`, `class Fake {}`).
- **A length read from a tuple that has grown**: after `t.push(3)`, `Vec.tuple(...t)`, `Vec.from([...t])`, and
  `Vec.from(t)` through a `readonly` alias.

A function that is given, or gives, what its type excludes:

- **A generic function that returns what it is asked for.** `function parse<T>(s: string): T { return JSON.parse(s) }` makes `parse<Positive>("-5")` a `Positive`. So does a cast to a type parameter with no refined
  bound (`x as T`), or to a conditional type.
- **A cast of a function**, or of an object's methods: `(take as (x: number) => number)(-5)`,
  `(f as () => Positive)()`, or a cast from `Box<number>` to `Box<Positive>` where only methods use the type
  parameter.
- **A function given any arguments**: one passed where its argument is `any` (`anys.map(take)`,
  `promise.then(take)`, `const g: (x: any) => number = take`), or called through the type `Function` or by
  `Reflect.apply(take, undefined, [-5])`.
- **A function in a method's place**, where the interface declares a wider parameter: `const s: Scaler = { scale: take }`,
  or an object that becomes a `Scaler` only later, when its class doesn't say `implements Scaler` or the object
  literal has no type written for it.
- **A function whose type is wrong about its result**: one that returns `any` passed where one returning a
  refined type is expected, an overload whose implementation returns `number`, or a type guard of your own that
  returns `true` for the wrong values.

A function other than the one whose promise was used:

- **A function replaced while the program runs**: a module mock (`vi.mock`), or a static method overwritten from a
  third file, through another name for the class or for `Object.assign`, or by a function that is given the class.
  The prover looks for assignments only in the function's file and the caller's.
- **A file that is not the one TypeScript read**: a bundler alias, or a `.d.ts` from another version of the package or
  written by hand.
- **A file the build leaves alone**: one in the plugin's `exclude`, whose `ensures:` is then never checked. Put
  [`import "typesugar/required"`](/errors/TS9705) in it, and the build fails instead.

A type that claims more than was checked:

- **A refinement that says too much**: a test weaker than its `@refinement`, a wrong `@widens`, or two
  refinements that share one brand string.
- **A refined value deeper than the check looks**: `numberRows as Row[]`, where `numberRows` is an
  `{ id: number }[]`, or the values of a `Map`.
- **A value that is missing** where its type says it is there: `list[7]`, `x!`, a variable read before it is
  assigned, or `(shape as Circle).radius` when the shape is a square, with no `radius`.
- **A property that the value's type didn't mention.** With `const mid: { a: number } = raw`, where `raw` also has
  `p: -5`, `mid` is accepted as an `{ a: number; p?: Positive }`.
- **A `number` that holds a string**: `const n: number = JSON.parse(text)`. JavaScript compares two strings as text,
  so `a > b` and `b >= 6` are both true for `"6"` and `"50"`, and the prover concludes `a > 6`.
- **`never`**: `-5 as never` goes anywhere.
- `// @ts-ignore`, `// @ts-expect-error`, a file with `"use no typesugar"`, a wrong declaration file, and
  JavaScript.

### Compile-Time Evaluation with `comptime()`

The `comptime()` macro evaluates expressions at build time:

```typescript
import { comptime } from "typesugar";
import { requires } from "@typesugar/contracts";

// Complex computations at build time
const BUFFER_SIZE = comptime(() => 1024 * 16); // Becomes: 16384
const FACTORIALS = comptime(() => {
  const result = [1];
  for (let i = 1; i <= 10; i++) result.push(result[i - 1] * i);
  return result;
}); // Becomes: [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800]

function allocate(size: number) {
  // Prover can verify this when size is BUFFER_SIZE
  requires(size > 0 && size <= BUFFER_SIZE);
  return new ArrayBuffer(size);
}
```

`comptime()` integrates with the prover's constant evaluation layer, enabling
complex computations (loops, recursion, array methods) while benefiting from
proof elimination.

## Decidability Annotations

A refined type says how its predicate is decided, on its own declaration. The
prover reads it with the type's other facts (see
[Custom Refined Types](/guides/contracts-refined#custom-refined-types)):

```typescript
import type { Refined } from "@typesugar/type-system";

/**
 * @refinement $ === 42
 * @decidable compile-time constant
 */
type Literal42 = Refined<number, "Literal42">;
```

`@decidable("compile-time", "constant")` in the comment says the same. In a file that imports
`@typesugar/contracts`, a wrong level or strategy in that form is an error at the tag.

| Level            | Meaning                           |
| ---------------- | --------------------------------- |
| `"compile-time"` | Always provable at compile time   |
| `"decidable"`    | Decidable, may need SMT solver    |
| `"runtime"`      | Must check at runtime             |
| `"undecidable"`  | Cannot be decided algorithmically |

### Decidability Warnings

A warning means a refined type's own claim did not hold up: a parameter's
declared type says `@decidable compile-time`, the failed condition is one of
the facts that type states (a top-level conjunct of its `@refinement`, or of a
type it `@widens` to), and the prover still could not prove it, so a runtime
check was emitted. In practice that is a predicate the prover does not read,
such as one with an arrow function or a regular expression. A condition
stronger than the type (`x > 10` on a `Positive`) is an ordinary runtime check
and does not warn; nor do types declared `decidable`, `runtime` or
`undecidable`. Each condition warns at most once per parameter, naming the
parameter's own declared type, as a build diagnostic (`warnOnFallback:
"error"` makes it an error).

`ignoreBrands` lists refined type names to stay quiet about. Each name is
resolved where the parameter is declared, through that file's imports, and
compared with the parameter's type by declaration: with `import type {
AllPositive as AP }`, list `"AP"`.

```typescript
// typesugar.config.ts
export default {
  contracts: {
    decidabilityWarnings: {
      warnOnFallback: "warn", // "off" | "warn" | "error"
      warnOnSMT: "info",
      ignoreBrands: ["DynamicCheck"],
    },
  },
};
```

## Subtyping Coercions

A refined type names the refined types it is a subtype of with `@widens` on its
declaration. The prover then knows their facts too, transitively: a `Port`
parameter gives `x >= 1 && x <= 65535`, and through `@widens Positive, Int` also
`x > 0` and `Number.isInteger(x)`.

```typescript
/**
 * @refinement $ > 1
 * @widens Positive
 */
type StrictlyPositive = Refined<number, "StrictlyPositive">;
```

`widen<Target>(value)` and `widenTo(value, Refinement)` from `@typesugar/type-system` are the
matching conversions, with no runtime cost. They follow the same tags: widening to a type that no `@widens`
reaches is an error, and so is one that can't be decided (a type parameter, a type with no tags, or
`widen` passed as a value). Tools can ask the same question with `canWidenRefinement(program, from,
to)` from `@typesugar/contracts/macros`.

## Linear Arithmetic Solver

Proves linear inequalities via Fourier-Motzkin elimination:

```typescript
import { tryLinearArithmetic, trySimpleLinearProof } from "@typesugar/contracts";

// Given: x > 0, y >= 0
// Proves: x + y >= 0
const result = trySimpleLinearProof("x + y >= 0", [
  { variable: "x", predicate: "x > 0" },
  { variable: "y", predicate: "y >= 0" },
]);
// result.proven === true
```

Supported patterns (facts and goals are parsed; only top-level `&&`
conjuncts of the forms below are used, anything else is ignored):

- Order atoms `a op b` with `op ∈ {<, <=, >, >=, ===}` and each side a
  variable (`x`, `s.length`) or numeric literal — transitivity, bounds,
  equality bounds, contradiction detection
- `Number.isFinite(x)` / `Number.isInteger(x)` as finiteness facts
- Two-term sums/differences against a literal: `x >= a ∧ y >= b → x + y >= a + b`
  (with the bound sum computed in floating point), `x > y → x - y > 0`, and
  `x >= y → x - y >= 0` only when one side is known finite
  (`Infinity - Infinity` is `NaN`). Sums of numbers only: a `bigint` sum does not
  round. For facts you pass by hand, `valueTypes: { x: "bigint" }` says so
- A goal variable must appear in some usable fact (otherwise it could be
  `NaN`, for which even `x <= x` is false)

Products (`x * y > 0` fails on underflow), `2 * x > x` (fails for `Infinity`),
`%`, and disjunctions are not proven. (In a function's body, a condition `a || b` is proven when either side is. When only `b` is, the check
stays if reading `a` could throw: `xs[0].n > 0 || ok` does for an empty `xs`, and so does `x.n > 0 || ok` after `const x = xs[0]`.)

## Proof Certificates

Generate structured proof traces for debugging:

```typescript
import {
  createCertificate,
  createStep,
  succeedCertificate,
  formatCertificate,
} from "@typesugar/contracts";

const facts = [{ variable: "x", predicate: "x > 0" }];
let cert = createCertificate("x >= 0", facts);

// createStep(rule, description, justification, usedFacts?, subgoals?)
cert = succeedCertificate(
  cert,
  "linear",
  createStep("positive_implies_nonneg", "x > 0 implies x >= 0", "x > 0 implies x >= 0")
);

console.log(formatCertificate(cert));
// Proof Certificate
// ─────────────────
// Goal: x >= 0
// Status: ✓ PROVEN
// Method: linear
//
// Assumptions:
//   x: x > 0
//
// Proof Steps:
//   1. positive_implies_nonneg
//      x > 0 implies x >= 0
//
// Summary: Proven by linear: x > 0 implies x >= 0
```

## Custom Algebraic Rules

Extend the algebraic layer with your own rules. A matching rule removes the
runtime check, so it must be sound: parse the goal and facts rather than
matching substrings (a check like `predicate.includes("> 0")` also matches
`x * x > 0` or `y > 0 || ...`).

```typescript
import { registerAlgebraicRule } from "@typesugar/contracts";

registerAlgebraicRule({
  name: "percentage_bounds",
  description: "Percentage is 0-100",
  match(goal, facts) {
    const m = /^([A-Za-z_$][\w$]*) <= 100$/.exec(goal.trim());
    if (!m) return false;
    // A fact you register yourself for Percentage-typed variables.
    return facts.some((f) => f.variable === m[1] && f.predicate === `isPercentage(${m[1]})`);
  },
});
```

## Testing Laws of an Instance

`laws(instance, lawGenerator, options)` tests that a value obeys a set of laws. Call it in a test file: it adds a `describe`
block with one test per law.

```typescript
import { laws, defineLaw } from "@typesugar/contracts";

interface Semigroup<A> {
  combine(a: A, b: A): A;
}

const semigroupLaws = <A>(S: Semigroup<A>, equals: (a: A, b: A) => boolean) => [
  defineLaw({
    name: "associativity",
    arity: 3,
    check: (x: A, y: A, z: A) =>
      equals(S.combine(S.combine(x, y), z), S.combine(x, S.combine(y, z))),
  }),
];

const sum: Semigroup<number> = { combine: (x, y) => x + y };

laws(sum, semigroupLaws, {
  eq: (a, b) => a === b,
  arbitrary: { arbitrary: () => Math.floor(Math.random() * 100) },
});
// describe("sum laws") > it("satisfies associativity")
```

| Option       | Meaning                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------- |
| `arbitrary`  | Its `arbitrary()` method makes the values that a law is tested with; it can't be `async`  |
| `eq`         | Passed to the law generator as its second argument; required when the generator takes one |
| `iterations` | How many times each law is tested; 100 by default                                         |

The tests use the `describe` and `it` that the file imports, or else global ones (vitest with `globals: true`, or jest).
Without the transformer they need the global ones, and the title has the law generator's name instead of the instance's.
The call throws when there is nothing to test with: no `describe` or `it`, no laws, or no `arbitrary()`.

`laws(semigroupLaws)` without the instance tests nothing. The transformer reports it as an error, unless the file calls
`laws` through another name (`const check = laws`); without the transformer, nothing does. Call `laws` at the top level or in a `describe`, not in a test or a hook: vitest ignores a
`describe` there.

## Refinement Types

Combine with refinement types for stronger guarantees:

```typescript
import type { Positive, NonEmpty } from "@typesugar/type-system";

// Positive is Refined<number, "Positive">; NonEmpty is Refined<string, "NonEmpty">
function divide(a: number, b: Positive): number {
  // b is guaranteed to be > 0
  return a / b;
}
```

### Integration with `@typesugar/type-system`

The refined types in `@typesugar/type-system` carry their facts on their
declarations (`@refinement`, `@widens`), and the prover reads them through the
type checker, so a condition a parameter's refined type guarantees is
discharged with nothing to import or register:

```typescript
import "@typesugar/contracts/syntax";

import type { Port } from "@typesugar/type-system";

function processPort(port: Port): void {
  requires: {
    port >= 1; // elided with proveAtCompileTime: Port guarantees >= 1
    port <= 65535; // elided: Port guarantees <= 65535
  }
}
```

Install `@typesugar/type-system` alongside `@typesugar/contracts`:

```bash
npm install @typesugar/contracts @typesugar/type-system
```

## Configuration

### Build configuration via `typesugar.config.ts`

The build-time configuration controls which classes of check are emitted and
enables compile-time proving:

```typescript
export default {
  contracts: {
    mode: "full", // "full" | "assertions" | "none"
    proveAtCompileTime: true,
    warnOnUnprovenCallSite: "off", // "warn": report calls not proven to meet a `requires:`
    decidabilityWarnings: {
      warnOnFallback: "warn",
      warnOnSMT: "off",
      ignoreBrands: [],
    },
  },
};
```

| Mode           | `requires:` and `assert:` | `ensures:` | `@invariant` |
| -------------- | ------------------------- | ---------- | ------------ |
| `"full"`       | Emitted                   | Emitted    | Emitted      |
| `"assertions"` | Stripped                  | Stripped   | Emitted      |
| `"none"`       | Stripped                  | Stripped   | Stripped     |

`"assertions"` keeps class invariants only, despite its name. `contracts.strip.preconditions` strips `assert:`
too. A stripped check is never a fact for another proof.

### Via Environment Variable

```bash
TYPESUGAR_CONTRACTS_MODE=none npm run build  # Production: strip all checks
TYPESUGAR_CONTRACTS_PROVE_AT_COMPILE_TIME=1 npm run build  # enable proof elision
```

These map onto `contracts.mode` / `contracts.proveAtCompileTime` in the
unified typesugar config.

## Error Messages

A failed check throws a typed error whose message is the condition's
message, or `Precondition failed: <condition source>` by default:

```typescript
import { PreconditionError } from "@typesugar/contracts";

try {
  withdraw(account, -50);
} catch (e) {
  e instanceof PreconditionError; // true
  e.message; // "amount must be positive"
}
```

## Performance

### Development

All contracts checked at runtime.

### Production

With `mode: "none"` (or `TYPESUGAR_CONTRACTS_MODE=none`), contracts compile away:

```typescript
// Source
function divide(a: number, b: number): number {
  requires: {
    b !== 0;
  }
  return a / b;
}

// Compiled (production)
function divide(a: number, b: number): number {
  return a / b;
}
```

Zero runtime overhead.

## Best Practices

### State what must be true

A contract states what a correct result is, not how the code gets to it. One that repeats the code
holds when the code is wrong, and fails when someone fixes it.

This function splits an amount in cents by percentage. Its contract repeats the rounding in its body:

```typescript
function split(cents: number, percents: readonly number[]): number[] {
  ensures: {
    result.every((part, i) => part === Math.round((cents * percents[i]) / 100));
  }
  return percents.map((p) => Math.round((cents * p) / 100));
}

split(101, [50, 50]); // [51, 51]: a cent too many, and the contract holds
```

What must be true is that the parts add up to the amount:

```typescript
function split(cents: number, percents: readonly number[]): number[] {
  requires: {
    percents.reduce((sum, p) => sum + p, 0) === 100;
  }
  ensures: {
    result.reduce((sum, part) => sum + part, 0) === cents;
  }
  return percents.map((p) => Math.round((cents * p) / 100));
}

split(101, [50, 50]); // throws PostconditionError
```

Write the contract with the function, from what the function is for. One added later tends to be read
off the code, faults included. Leave out what the types already say, and what repeats the line below it.
(Some one-line examples above, such as `double`, do repeat it, to show the syntax.)

### Do

- Use `requires:` for what a public function needs that its parameter types don't say
- Use `ensures:` for a rule the result must meet however the body computes it
- Use `@invariant` for data integrity
- Disable in production after thorough testing

### Don't

- Use contracts for user input validation (use proper validation)
- Rely on contracts for security (they can be disabled)

## Comparison

| Feature             | typesugar | Eiffel  | D   | Ada/SPARK |
| ------------------- | --------- | ------- | --- | --------- |
| Preconditions       | Yes       | Yes     | Yes | Yes       |
| Postconditions      | Yes       | Yes     | Yes | Yes       |
| Invariants          | Yes       | Yes     | Yes | Yes       |
| `old()`             | Yes       | Yes     | Yes | Yes       |
| Static verification | Yes       | Partial | No  | Yes       |
| Zero-cost disable   | Yes       | No      | Yes | Yes       |

## API Reference

### Core Functions

- `requires(condition, message?)` — Precondition check
- `ensures(condition, message?)` — Postcondition check
- `old(expression)` — Capture pre-call value
- `forall(xs, predicate)` — Does the predicate hold of every element of an array, or integer of a `range`?
- `exists(xs, predicate)` — Does it hold of at least one?
- `range(from, to)` — The integers from `from` up to `to`, which is left out
- `comptime(() => expr)` — Compile-time expression evaluation (import it from `typesugar`; `@typesugar/contracts` does not re-export it)

### Construct Reference

| Construct                       | Description                                                                 |
| ------------------------------- | --------------------------------------------------------------------------- |
| `requires:` / `ensures:` block  | Pre/postcondition blocks (requires `import "@typesugar/contracts/syntax";`) |
| `requires(condition, msg?)`     | Inline precondition shorthand — checked at function entry                   |
| `old(expr)`                     | Capture pre-call value (inside an `ensures:` block)                         |
| `laws(instance, laws, options)` | [Law tests](#testing-laws-of-an-instance) for a value                       |
| `@invariant(predicate)`         | Class invariant — checked after public methods                              |

### Prover API

- `tryProve(ctx, condition, fn)` — Attempt compile-time proof
- `tryAlgebraicProof(goal, facts)` — Algebraic pattern matching
- `tryLinearArithmetic(goal, facts)` — Fourier-Motzkin solver
- `trySimpleLinearProof(goal, facts)` — Fast linear patterns
- `registerAlgebraicRule(rule)` — Register a custom algebraic rule

### Decidability API

- `canProveAtCompileTime(level)` — Check decidability level
- `mustCheckAtRuntime(level)` — Check decidability level
- `emitDecidabilityWarning(info)` — Emit configured warning

### Subtyping API

From `@typesugar/contracts/macros` (build time, cached per `ts.Program`):

- `resolveRefinement(program, type, typeNode?)` — The refined type declaration a type resolves to
- `refinementFacts(program, use, variable)` — Its facts, with those of every type it widens to
- `canWidenRefinement(program, from, to)` — Whether `from` widens to `to`

### Certificate API

- `createCertificate(goal, assumptions)` — Start certificate
- `succeedCertificate(cert, method, step)` — Mark proven
- `failCertificate(cert, reason)` — Mark failed
- `addStep(cert, step)` — Add proof step
- `formatCertificate(cert)` — Human-readable output

## Package Structure

```
packages/contracts/src/
  index.ts              # Public API
  config.ts             # Configuration + decidability warnings
  macros/
    requires.ts         # requires() expression macro
    ensures.ts          # ensures() expression macro
    old.ts              # old() capture + hoisting
    contract.ts         # requires:/ensures:/assert: blocks
    invariant.ts        # @invariant attribute macro
    decidable.ts        # @decidable annotation macro
  prover/
    index.ts            # tryProve() orchestration
    type-facts.ts       # Type fact extraction + subtyping
    algebra.ts          # Algebraic proof rules
    linear.ts           # Fourier-Motzkin solver
    certificate.ts      # Proof certificates
    body-facts.ts       # Facts at each point of a function's body
    quantifiers.ts      # Finds calls of forall, exists and range
  parser/
    contract-block.ts   # Parse requires:/ensures:/assert: blocks
    predicate.ts        # Normalize predicates
```

## See Also

- [Refined Contracts guide](/guides/contracts-refined) — refined types in proofs, custom `@refinement` tags, `@typesugar/contracts/refined`
- `@typesugar/type-system` — Refined types (Positive, Byte, etc.)
