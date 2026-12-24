# typesugar Philosophy

**Zero-cost abstractions through compile-time transformation.**

This document captures the design principles that guide typesugar development, distilled from building real systems and learning what works.

---

## Core Principle: Zero-Cost Abstractions

The central philosophy: **abstractions should have no runtime cost**.

TypeScript developers often face a choice between expressive, type-safe code and fast, minimal code. typesugar eliminates this trade-off. Write beautiful, abstract code; the macro system compiles it down to what you would have written by hand.

### What "zero-cost" means

- **No dictionary lookup** -- An operator or method resolves to one instance at compile time: a direct call on it, or its method body inlined where the body is in the program
- **No wrapper types** -- HKT encoding exists only in the type system; at runtime, `Kind<OptionF, number>` is just `Option<number>`
- **No indirection** -- Generic code compiles to direct calls, not chains of `.map()` and `.flatMap()` on wrapper objects
- **No closure allocation** -- Comprehension macros emit flat code, not nested callbacks

### What it looks like in practice

```typescript
import type { Eq } from "typesugar";
import "@typesugar/std/syntax/eq/ops"; // === means Eq in this file

/** @derive(Eq) */
interface Point {
  x: number;
  y: number;
}

const p1: Point = { x: 1, y: 2 };
const p2: Point = { x: 1, y: 2 };

// You write:
p1 === p2;

// Compiles to:
Point.Eq.equals(p1, p2); // Point.Eq.equals is (a, b) => a.x === b.x && a.y === b.y
```

No `Eq` instance was written by hand. One annotation asked for it; the compiler read the type's fields, generated the structural comparison, and rewrote `===` to a direct call on it. The typeclass abstraction exists at author-time. At runtime, what's left is the function you would have written.

The same applies to generic code:

```typescript
// You write:
/** @impl Ord<number> */
const numberOrd: Ord<number> = { compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0) /* , ... */ };

function sortWith<T>(items: T[], ord: Ord<T> = implicit()): T[] {
  return items.slice().sort((a, b) => ord.compare(a, b));
}
sortWith([3, 1, 2]);

// Compiles to a copy of sortWith for numbers, with compare's body in place of the call:
const __typesugar___sortWith_number_0__ = (items: number[]): number[] => {
  return items.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
};
__typesugar___sortWith_number_0__([3, 1, 2]);
```

The `Ord` dictionary and the `compare` call are gone. What remains is the comparison you would have written by hand. (An instance that only exists as a declaration, from a package's `.d.ts`, has no body to inline, so a call with one keeps passing it; see [Auto-specialization as the default](#auto-specialization-as-the-default).)

---

## Compile-Time Over Runtime

Macros can do things that runtime code cannot:

1. **Read the type system** -- `ctx.typeChecker` gives access to TypeScript's full type information
2. **Generate optimal code** -- Different code paths for different types, with no runtime branching
3. **Eliminate impossible states** -- Catch errors before the code ever runs
4. **Inline everything** -- No function call overhead for hot paths

### When to use a macro vs runtime code

| Use a macro when...                      | Use runtime code when...              |
| ---------------------------------------- | ------------------------------------- |
| The information is known at compile time | The information comes from user input |
| You're eliminating boilerplate           | You're implementing business logic    |
| You need to inspect types                | Types don't affect behavior           |
| Performance is critical                  | Readability trumps performance        |

---

## Native TypeScript Over Encoding Tricks

TypeScript's type system is more capable than it appears. Before reaching for complex encodings, ask: "Does TypeScript already do this?"

### The HKT lesson

TypeScript lacks higher-kinded types. `Option` is `* -> *` (a type constructor that takes one type argument), but TypeScript has no way to express "a type parameter that itself takes type arguments." You can't write `F<A>` where `F` is a type parameter.

Or can you?

### The key insight: `F<A>` is valid syntax

`F<A>` where `F` is a type parameter **parses correctly** in TypeScript. It produces a clean AST with zero parse errors. TypeScript's type checker will later reject it with TS2315 ("Type 'F' is not generic"), but by then the AST is fully formed.

The type error IS the signal. If a `TypeReferenceNode`'s identifier matches a type parameter of any enclosing scope and has type arguments, it's an HKT usage. The transformer rewrites it before the type checker sees it.

This means users write natural code:

```typescript
/** @typeclass */
interface Functor<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}
```

The transformer rewrites `F<A>` to `Kind<F, A>` -- the internal encoding. Users never see or think about `Kind`.

### The encoding underneath

The encoding has evolved through three generations, each fighting TypeScript less:

1. **URI branding** (fp-ts style) -- Registry interfaces, module augmentation, `as unknown as` casts everywhere. Complex and fragile.

2. **Indexed access** -- `type Kind<F, A> = (F & { readonly _: A })["_"]`. Simpler, but forced TypeScript to eagerly compute result types. Slow on large codebases.

3. **Phantom kind markers** (current) -- `type Kind<F, A> = F & { readonly __kind__: A }`. Just an intersection type. No computation, no recursion, no registry. TypeScript stores it lazily.

The current encoding is the simplest possible: an intersection type that tags the type constructor with its argument. Nothing computes it: `Apply<F, A>` gives the concrete type where one is needed (`Apply<OptionF, number>` is `Option<number>`), and `@impl` expands an instance's own signatures.

### The tier system

HKT usage falls into tiers, from most automatic to most manual:

| Tier | What you write                                          | What happens                                                           |
| ---- | ------------------------------------------------------- | ---------------------------------------------------------------------- |
| 0    | `F<A>` in typeclass bodies                              | Transformer rewrites to `Kind<F, A>` (pure syntax, no TypeChecker)     |
| 1    | `@impl Functor<Option>`                                 | Macro resolves `Option` via TypeChecker, generates encoding internally |
| 2    | `/** @hkt */ type OptionF = Option<_>`                  | Macro generates the `TypeFunction` interface from a one-liner          |
| 3    | Manual `interface OptionF extends TypeFunction { ... }` | Full control, escape hatch                                             |

Most users stay at Tier 0 and 1. They write `F<A>` in typeclass definitions and `@impl Functor<Option>` for instances. No `OptionF`, no `TypeFunction`, no `Kind`, no `_` marker. The machinery is invisible.

Tier 2 and 3 exist for library authors who need to define type-level functions for new types. Even there, the `@hkt` macro reduces it to a single line.

**Lesson**: The encoding matters (it determines type-checking performance), but the user should never see it. Each tier is an escape hatch that progressively reveals the machinery -- but the default is full automation.

### The build-tooling trade-off

typesugar's HKT workflow requires build tooling -- the `F<A>` rewriting and `@impl` resolution happen in the transformer. Libraries like fp-ts and Effect-TS work in vanilla TypeScript with no preprocessing.

However, the setup cost is minimal for production codebases with existing build systems (Vite, esbuild, webpack). And the ergonomic payoff is significant -- compare:

```typescript
// typesugar: just write it
/** @typeclass */
interface Functor<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}

/** @impl Functor<Option> */
const optionFunctor = { map: (fa, f) => fa === null ? null : f(fa) };

// fp-ts: manual URI branding + module augmentation
declare module "fp-ts/HKT" { interface URItoKind<A> { Option: Option<A> } }
const URI = "Option";
type URI = typeof URI;
interface Functor<F extends URIS> { map: <A, B>(fa: Kind<F, A>, f: (a: A) => B) => Kind<F, B> }
const Functor: Functor1<URI> = { URI, map: (fa, f) => ... };
```

The `F<A>` rewrite runs wherever typesugar reads the source before TypeScript does: the editor plugin, the bundler plugins, `typesugar build`/`check` and the Node loader. A plain or ts-patched `tsc` type-checks the source as written, so there, write `Kind<F, A>` directly.

---

## Reflection Over Boilerplate

With compile-time type checker access, the macro can figure out what the programmer would otherwise have to specify manually.

### Pattern matching without tags

Traditional discriminated unions require manual tags:

```typescript
type Shape = { kind: "circle"; radius: number } | { kind: "rect"; width: number; height: number };
```

With reflection, the macro can:

1. Inspect the union type via `type.isUnion()` and `type.types`
2. Find distinguishing features (unique properties, class constructors, literal types)
3. Generate optimal dispatch (`instanceof`, `in`, `typeof`, `===`)

The programmer writes:

```typescript
match(shape, {
  Circle: s => ...,
  Rect: s => ...,
});
```

The macro figures out how to discriminate.

### `@adt` -- Zero-cost algebraic data types

TypeScript's discriminated unions require manual boilerplate: tag fields, constructor functions, type guards. The `@adt` macro eliminates all of it.

```typescript
interface Paid {
  amount: Money;
}
interface Pending {}
interface Failed {
  reason: string;
}

/** @adt */
type Status = Paid | Pending | Failed;
```

The macro:

1. **Analyzes distinguishability** -- builds a matrix of which variant pairs can be told apart by field presence alone
2. **Injects `_tag` only where needed** -- if variants are structurally distinguishable (unique fields), no tag is added
3. **Generates constructors** -- `Paid(amount)`, `Pending()`, `Failed(reason)`
4. **Generates type guards** -- `isPaid()` uses `"amount" in value`, `isPending()` uses `!("amount" in value) && !("reason" in value)`

The key insight: most ADTs in practice **are** structurally distinguishable. `@adt` avoids the Haskell/Rust pattern of always adding tags. When tags are genuinely needed (two variants with identical fields), they're injected automatically via intersection types -- the programmer never writes `_tag` by hand.

This composes with `match`:

```typescript
function describe(s: Status): string {
  return match(s)
    .case({ amount: a })
    .then(`Paid ${a}`)
    .case({ reason: r })
    .then(`Failed: ${r}`)
    .else("Awaiting payment");
}
```

No runtime wrapper. No tag boilerplate. Just types and field presence.

### Deriving is one annotation away

In Haskell and Scala 3, deriving a typeclass instance takes an explicit annotation (`deriving` clauses, `derives` keywords). typesugar works the same way: instances are never ambient. `p1 === p2` on a `Point` with no `Eq<Point>` in scope stays JavaScript's `===`; it doesn't quietly become a structural comparison because the compiler could have derived one.

What reflection removes is the work, not the annotation. One line asks for an instance, and the type checker writes it from the type's structure:

```typescript
import type { Clone, Eq, Show } from "typesugar";
import "@typesugar/std/syntax/eq/ops"; // === means Eq in this file
import "@typesugar/std/syntax/clone"; // .clone() means Clone

/** @derive(Eq, Show, Clone) */
interface Point {
  x: number;
  y: number;
}

p1 === p2; // Point.Eq.equals(p1, p2): p1.x === p2.x && p1.y === p2.y
Point.Show.show(p1); // `Point(x = ${p1.x}, y = ${p1.y})`
p1.clone(); // Point.Clone.clone(p1): each field cloned through its own Clone
```

For a type you can't annotate, one from a library, `derived<TC<T>>()` runs the same derivation once, in a module of your own, and the `const` it initializes is the instance:

```typescript
export const cloneFeature = derived<Clone<Feature>>();
```

Resolution then looks in scope: the type's own `@derive` companion, an `@impl` or typed instance `const` (hand-written, or `derived`) declared in the file or in a module it imports. If none is found, it reports an error with a resolution trace. (`summon` and `= implicit()` still derive an instance in place when none is in scope, but that fallback is deprecated and warns with TS9009.)

This is the Scala 3 Mirror model: the type checker sees the structure of a type, and when all its constituent parts have the required instances, it writes the instance for you. You decide where it exists.

---

## Implicit Resolution Over Explicit Dictionary Passing

The most ergonomic FP code doesn't require manually threading typeclass dictionaries.

### The problem with explicit dictionaries

```typescript
function double<F>(F: Monad<F>, fa: Kind<F, number>): Kind<F, number> {
  return F.map(fa, (x) => x * 2);
}

// Every call site must provide the dictionary:
double(optionMonad, Some(21));
double(arrayMonad, [1, 2, 3]);
```

### Implicit resolution + auto-specialization

```typescript
import { implicit } from "typesugar";
import type { Ord } from "@typesugar/std";

function sortWith<T>(items: T[], ord: Ord<T> = implicit()): T[] {
  return items.slice().sort((a, b) => ord.compare(a, b));
}

// The transformer infers T = number from the argument and fills in the instance in scope:
sortWith([3, 1, 2]); // Compiles to: sortWith([3, 1, 2], ordNumber)
```

The `= implicit()` default parameter marker is typesugar's equivalent of Scala 2's `implicit` keyword on individual parameters. TypeScript doesn't support multiple parameter lists (Scala 3's `using` clauses), so `= implicit()` is the natural encoding -- it's valid TypeScript, self-documenting, and the transformer resolves it at compile time. Callers can always override by passing the argument explicitly.

The dictionary parameter exists for the type checker. The macro fills it in with the instance in scope, and the completed call is then specialized like any call that passes an instance (below) when the function's body allows it. The type parameter must be inferable from the other arguments: for a higher-kinded `F` (`double(fa: Kind<F, number>, F: Monad<F> = implicit())`) it isn't yet, so pass the instance explicitly, as in `double(optionMonad, Some(21))`.

### Auto-specialization as the default

Instance resolution answers "where does the instance come from?" Auto-specialization answers "what happens to it at the call site?"

In a traditional dictionary-passing FP system, even after resolving the correct instance, the runtime still calls methods through an object: `Point.Eq.equals(p1, p2)`. The object allocation exists. The method dispatch is indirect. The abstraction has a cost.

typesugar's default is to **call the resolved instance directly, and inline its method body where the body is visible**. No dictionary is looked up at run time: an operator or method resolves to one specific instance at compile time. With a `@derive(Eq)` instance, `p1 === p2` becomes a direct call on the generated companion; with a hand-written instance in your source, the method body itself is substituted:

```typescript
// @derive(Eq) on Point:
p1 === p2; // emits: Point.Eq.equals(p1, p2)

// /** @impl Eq<Point> */ const eqPoint: Eq<Point> = { equals: (a, b) => a.x === b.x && a.y === b.y, ... }
p1 === p2; // emits: p1.x === p2.x && p1.y === p2.y
```

This is the zero-cost guarantee made concrete. The typeclass system is a compile-time organizational tool -- it determines _what_ code to generate. The generated code calls the function you would have written, or contains its body. No dictionary objects. No method lookups through a registry.

The same principle applies to generic code: a call that passes an instance to a generic function (`sortWith(xs, ordNumber)`, or one that `= implicit()` filled in) is specialized when the function's body is simple enough and the instance's body is in the program, with the instance's methods substituted into a copy of the function (`sortWith([3, 1, 2])` with a `/** @impl Ord<number> */` of your own becomes a call to a `number` copy of `sortWith`). Otherwise the call keeps passing the dictionary: an instance from a package's `.d.ts` (like `ordNumber` above) has no body to substitute, and a function body with loops, `try` or mutable `let` can't be inlined. For a call that passes the instance itself, the transformer says which with [TS9602](https://typesugar.org/guides/error-messages#auto-specialization-skipped-ts9602). See the [specialization guide](https://typesugar.org/guides/specialize).

This is what Rust calls monomorphization, applied to typeclass dispatch. The abstraction is real at author-time and gone at run-time.

### Progressive disclosure

The defaults (one-line derives, auto-specialization, implicit resolution) mean most users never think about the machinery. But for library authors or performance-sensitive code, every layer is accessible:

| Level                     | What you write                                    | Who it's for           |
| ------------------------- | ------------------------------------------------- | ---------------------- |
| Just use it               | `@derive(Eq)` + `p1 === p2` (with its activation) | Everyone               |
| Explicit instance         | `/** @impl Eq<T> */ const eq: Eq<T> = {...}`      | Custom behavior        |
| Instance for a library    | `export const eqT = derived<Eq<T>>()`             | Types you don't own    |
| Manual dictionary passing | `double(optionMonad, x)`                          | Full control, no magic |

Each level adds visibility into what the compiler is doing. None of them are required -- the system defaults to the most automatic option and lets you take control when you want to.

---

## Extension Methods: UFCS for TypeScript

Scala 3's extension methods let you call `xs.second` instead of `second(xs)`. typesugar brings this to TypeScript with zero overhead.

### The rule is simple

Any function whose first parameter matches the receiver type can be called as a method:

```typescript
import { clamp, isEven } from "@typesugar/std";

// These are just functions: clamp(n: number, min: number, max: number): number
// But you can call them as methods:
n.clamp(0, 100); // → clamp(n, 0, 100)
(7).isEven(); // → isEven(7)
```

The transformer rewrites `n.clamp(0, 100)` to `clamp(n, 0, 100)` -- a direct function call. No method lookup, no prototype pollution, no monkey patching.

### "use extension" for library authors

Mark a file so all its exports become extension methods:

```typescript
"use extension";

export function distance(p: Point, other: Point): number {
  return Math.sqrt((p.x - other.x) ** 2 + (p.y - other.y) ** 2);
}

// Users can now write: p1.distance(p2)
```

This is opt-in at the module level. The directive says "all functions here are designed to be called as methods on their first parameter."

### Resolution order

When you write `x.foo()`:

1. **Native property** -- If `x` has a property `foo`, use it
2. **Extension functions** -- If an imported function `foo` takes `x`'s type as its first param, rewrite to `foo(x)`
3. **Typeclass methods** -- If a typeclass provides `foo` for `x`'s type, use the derived instance

Extensions take priority over typeclasses because concrete functions (like `head(arr: A[])`) are more specific than generic typeclass versions (like `head(s: S, SQ: Seq<S, A>)`).

### Why this matters

JavaScript has a tradition of extending prototypes:

```javascript
Array.prototype.head = function () {
  return this[0];
};
```

This is dangerous -- it modifies globals, breaks encapsulation, and causes conflicts between libraries. typesugar's extension methods achieve the same ergonomics without these problems:

- **Scoped** -- Extensions only work where imported
- **Conflict-free** -- Two libraries can define `head` differently
- **Zero-cost** -- Compiles to direct function calls
- **Type-safe** -- The type checker verifies the first parameter matches

This is Scala 3's `extension` syntax, adapted to TypeScript's module system.

---

## Scoping: What's Visible and Why

typesugar's power features — typeclasses, extensions, operator overloading, type rewrites — all share a fundamental question: **when does a feature activate?** The answer is scoping, and getting it right is critical to making the system predictable.

Different features use different scoping models, but they all follow one unifying principle: **you never need to import what you define**.

### The unifying principle

Every feature in typesugar falls into one of two scoping categories:

| Category               | Scope model                                   | Features                                             |
| ---------------------- | --------------------------------------------- | ---------------------------------------------------- |
| **Import-gated**       | Activated by imports, suppressed without them | Typeclasses, operators, do-notation                  |
| **Registration-gated** | Active once the macro executes                | Extensions (`@extension`), type rewrites (`@opaque`) |

Import-gated features are the most sensitive — they change the meaning of operators and method calls. Registration-gated features are less dangerous because they require explicit annotation (`@extension`, `@opaque`) to opt in.

Both categories share the rule: **defining something in the current file makes it available in the current file**. No exceptions.

### Typeclasses: import-scoped with local override

Since PEP-052 there are no resolution modes and no ambient registry. Two things decide what a typeclass does in a file, and both are visible in the file:

- **Instances come from scope.** An instance exists where it was declared: the type's `@derive` companion, an `/** @impl */` const, or a `derived<TC<T>>()` const, in this file or in a module it imports. Nothing is registered globally, and nothing is derived because it could be.
- **Syntax is activated by an import.** Operators (`===`, `<`, `+`) and method sugar (`p.clone()`) for a typeclass rewrite only in a file that imports that typeclass's activation module, the way Scala's cats activates `import cats.syntax.eq.*`:

```typescript
import "@typesugar/std/syntax/eq/ops"; // === and !== mean Eq in this file

p1 === p2; // rewrites to Point.Eq.equals(p1, p2), for a Point with an Eq instance in scope
```

Without the activation import, `===` is plain JavaScript identity comparison, and when the operands' type has an `Eq` instance the transformer warns ([TS9804](https://typesugar.org/errors/TS9804)) with the import to add. This is the Scala 3 model: **imports are activation**. No surprise behavior from features you didn't ask for.

But if you define a typeclass in the current file, its syntax works there without an activation import:

```typescript
/** @typeclass */
interface Addable<A> {
  /** @op + */
  add(a: A, b: A): A;
}

/** @impl Addable<Money> */
const addableMoney = { add: (a, b) => new Money(a.cents + b.cents, a.currency) };

price + tax; // Works — Addable is defined here, no import needed
```

This covers its operator syntax (`@op`) and its method syntax (`p.describe()` for a locally defined `Describe`). The rationale: requiring you to import from yourself would be absurd. This also makes single-file compilation (playground, scripts, tests) work naturally.

### Extensions: two mechanisms, two scoping models

Extension methods have two distinct resolution paths, and understanding the difference matters:

**1. Import-resolved extensions** — The primary path for user code.

When you write `n.clamp(0, 100)`, the transformer scans the current file's import declarations. If it finds an imported function named `clamp` whose first parameter accepts `n`'s type, it rewrites to `clamp(n, 0, 100)`.

```typescript
import { clamp } from "@typesugar/std";

n.clamp(0, 100); // Found via import scan → clamp(n, 0, 100)
```

No import, no extension. This is pure import-scoped resolution — the safest model.

An imported object or namespace that groups extension functions (`EffectExt`) supplies its
members only when the import opts in, with a JSDoc tag on the import (PEP-064):

```typescript
/** @extension */
import { EffectExt } from "@typesugar/effect";

eff.map((x) => x + 1); // → EffectExt.map(eff, (x) => x + 1)
```

An ordinary method is never an extension, as in Scala 3. Without that rule, any imported
helper with a member taking `unknown` or a bare `T` (`log.info(msg: unknown)`) took over calls
that should have been errors (`user.info()`), silently. The opt-in is at the import, not in the
providing module, because the import is in the file that reads the call, and because a
directive in the module's source is not in its published `.d.ts`.

**2. Registry-based extensions** — For `@extension`-decorated functions and `@typesugar/std` built-ins.

The `@extension` decorator registers a function in a global compile-time registry, keyed by method name and receiver type. The rewrite injects no import, so a registered extension is used only where its callee is in scope: the function itself (imported, or declared in the file), or the namespace that holds it. A namespace or object reached through an import supplies members only under the import rule above (tagged, or `import * as X`):

```typescript
// extensions.ts
@extension
export function head<A>(arr: readonly A[]): A | undefined { return arr[0]; }

// any-file.ts
import { head } from "./extensions";
[1, 2, 3].head(); // Found via registry → head([1, 2, 3])
```

The registry is what lets a same-file `@extension` function serve calls below it, and it records the receiver type for the editor. For user extensions, the import-resolved path is preferred.

**3. `"use extension"` directive** — Marks all exports of a file as extension-eligible for consumers who import from it. This is a library authoring pattern:

```typescript
// string-utils.ts
"use extension";

export function capitalize(s: string): string {
  return s[0].toUpperCase() + s.slice(1);
}

// consumer.ts
import { capitalize } from "./string-utils";
"hello".capitalize(); // Works — capitalize is extension-enabled via its source file's directive
```

Within the defining file, you call the function directly. The extension syntax is for consumers.

### Type rewrites: found from the value's type

An `@opaque` type's method sugar needs no import and no registration order. When the transformer sees `x.map(f)`, it asks the checker for `x`'s type, follows it to the declaration that made it opaque, and derives the rewrite from that declaration (its `@opaque` tag and the companion functions next to it). Two packages that each declare an `@opaque Option` stay separate, and a file that only receives an `Option` from a function call still gets the rewrite:

```typescript
// option.ts — @opaque declares the rewrite
/** @opaque A | null */
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>; /* ... */
}

// any-file.ts — no import of Option needed
x.map(f); // Rewrites to map(x, f) if x's type is option.ts's Option
```

There's one special scope: **transparent scope**. Inside the file that defines the `@opaque` type, method rewrites are suppressed — the companions there implement the methods on the underlying representation, converting to it explicitly. This is Scala 3's opaque type companion semantics. Outside the defining file, the type is opaque and methods are rewritten.

### Expression macros: resolved by name

`comptime()`, `staticAssert()`, `pipe()`, `match()` and other expression macros are resolved by matching a call expression's name against the macro registry. They activate when the function is imported (the transformer checks that the symbol resolves to a known macro module).

These have no scoping subtlety — if you import `match` from `@typesugar/std`, it works. If you don't import it, the call is left as-is.

### No prelude

No typeclass's syntax is on by default, not even `Eq`'s. `p1 === p2` with a derived `Eq` and no activation import stays `===` (with a TS9804 warning), and `p1.clone()` stays a method call. The activation imports for std's typeclasses:

| Syntax                     | Activation import                               |
| -------------------------- | ----------------------------------------------- |
| `===`, `!==`, `==`, `!=`   | `import "@typesugar/std/syntax/eq/ops";`        |
| `<`, `>`, `<=`, `>=` (Ord) | `import "@typesugar/std/syntax/ord/ops";`       |
| `a + b` (Semigroup)        | `import "@typesugar/std/syntax/semigroup/ops";` |
| `p.clone()`                | `import "@typesugar/std/syntax/clone";`         |
| `let:` / `par:` blocks     | `import "@typesugar/std/syntax/do";`            |

### Resolution order

When you write `x.foo()` or `a + b`, the compiler resolves in a fixed order:

1. **Native property/operator** — If TypeScript already handles it, do nothing
2. **Type rewrite methods** — If `x` is an `@opaque` type with a rewrite for `foo`, apply it
3. **Extension functions** — If an imported or registered function matches the receiver type
4. **Typeclass instances** — If an in-scope typeclass provides the method/operator
   Each step is more specific than the next. Native properties always win. Type rewrites are explicit (you defined the `@opaque` type). Extensions require import or `@extension`. Typeclasses require scope resolution: an instance exists only where you declared one (`@derive`, `@impl`, or `derived<TC<T>>()` for a type you don't own).

### Why scoping matters

Without scoping, every `+` in your codebase would trigger a typeclass lookup. Every method call would search the extension registry. This would be:

- **Slow** — The transformer would do unnecessary work on every expression
- **Surprising** — A library you imported could change the meaning of `+` in your code
- **Fragile** — Instance conflicts between packages would be silent and confusing

Scoping makes the system predictable: you opt in to features by importing them, and you get what you define for free.

### Summary: scoping cheat sheet

| Feature                         | Scope model                          | Same-file?                  | Cross-file?                 |
| ------------------------------- | ------------------------------------ | --------------------------- | --------------------------- |
| Operators (`@op`), method sugar | Activation import                    | ✅ Typeclass defined here   | Import its `syntax` module  |
| `@impl` / `@derive` / `derived` | In scope where declared              | ✅ Always                   | Import the declaring module |
| `let:` / `par:` (do-notation)   | Activation import + FlatMap in scope | ✅ With the import          | FlatMap instance in scope   |
| `@extension` functions          | Registration-gated                   | ✅ Always                   | Global after registration   |
| Import-resolved extensions      | Import-gated                         | N/A (import-only)           | Must import the function    |
| `"use extension"` exports       | Import-gated                         | Defining file uses directly | Consumers import            |
| `@opaque` type rewrites         | Registration-gated                   | ✅ (transparent scope)      | Global after registration   |
| Expression macros               | Name-based                           | ✅                          | Must import the function    |

---

## Diagnostic Suppression Rules

typesugar's macro system rewrites code at compile time, but TypeScript's type checker runs on the original source. This creates a gap: the type checker reports errors that the transformer will resolve. These are phantom errors -- valid from TypeScript's perspective, invalid from typesugar's.

(This mechanism was originally named after C++'s SFINAE -- "Substitution Failure Is Not An Error" -- on the loose analogy that both let something that looks like an error through. The names describe different things, though: SFINAE is a template _overload-resolution_ rule, while this is _diagnostic suppression driven by a deferred-macro-expansion check_ -- using a compiler error as a trigger to look up whether a macro will resolve it, then hiding the diagnostic if so. PEP-054 renamed it for that reason; the mechanism is unchanged.)

typesugar applies a simple principle: when TypeScript reports an error at a site where the macro system has a valid rewrite, the error is suppressed:

```typescript
import { clamp } from "@typesugar/std";

// TypeScript: "Property 'clamp' does not exist on type 'number'" (TS2339)
// typesugar:  clamp(n, ...) is imported and its first param matches → not an error
n.clamp(0, 100);
```

### What makes this principled

This isn't blanket diagnostic suppression. Each suppression is justified by a specific rewrite rule:

1. **Extension methods** -- A function with matching first parameter is in scope → TS2339 suppressed
2. **Opaque type boundaries** -- Source matches the opaque type's underlying representation → TS2322/TS2345 suppressed
3. **Labeled-block syntax** -- A comprehension (`let:`/`par:`), a `match: switch` or a contract's `ensures:` declares names and removes labels when it expands → the reserved-word, unused-label and "Cannot find name" errors on exactly those labels and names suppressed
4. **Fluent `match()` chains** -- The chain's methods and the names its patterns bind exist only after the macro consumes the chain → suppressed for that chain
5. **Operator overloading** -- An `@op` instance for the left operand is in scope → TS2365 suppressed, and the rewritten result type-checked as the instance type
6. **Derived declarations** -- A `@derive` companion (`Point.Eq`) or a derived value (`@derive(Destructure)`'s constructor) used before expansion creates it → suppressed for exactly what that derive declares
7. **Macro decorators** -- A typesugar macro decorator on an interface or type alias → TS1206 suppressed
8. **Macro-generated code** -- Diagnostic position doesn't map to original source → suppressed

(Newtypes need no rule: `@typesugar/type-system`'s `wrap` and the newtype constructors type-check as written.)

If no rule matches, the error stands. The system is auditable: `--show-suppressed-diagnostics` prints every suppressed diagnostic with its justification.

### Why not just fix the types?

For some cases, we can. Global augmentations (`interface Number { clamp(): number }`) make TypeScript happy about extension methods on concrete types. Type macros (`@opaque`) make TypeScript happy about methods on FP types.

But there will always be edges where the type checker and the transformer disagree. Diagnostic suppression rules are the general safety net that bridges those edges without ad-hoc workarounds.

---

## Type Macros: Rich Types, Cheap Runtime

typesugar's existing macros operate on expressions and declarations. Type macros extend this to types themselves: define how a type appears to the type checker while controlling its runtime representation.

### The problem

Zero-cost types face a fundamental tension. `Option<A> = A | null` is zero-cost at runtime (no wrapper allocation), but it loses all methods -- you can't write `x.map(f)` because `null` has no properties. Making `Option` a class gives you methods but costs a wrapper allocation for every value.

Other languages resolve this:

- **Scala 3** -- `opaque type` aliases are transparent inside the companion, opaque outside, with extension methods adding the API surface
- **Rust** -- `newtype` pattern with `Deref` and trait implementations
- **Haskell** -- `newtype` with automatic coercions

### The solution

A type macro annotates a type definition and registers a rewrite:

```typescript
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  getOrElse(defaultValue: () => A): A;
  // ...
}
```

TypeScript sees an interface with methods. Type inference works. IDE completions work. But the transformer erases everything:

- `x.map(f)` → `map(x, f)` (standalone function call)
- `Some(5)` → `5` (constructor erasure)
- `None` → `null` (constant erasure)

A constructor that does more than return its argument is called, and a constant built by a call is imported. From a library's `.d.ts`, which has no bodies, a constructor call is erased only if its author marked it `@opaque-identity`.

The runtime representation is `A | null`. The methods exist only at author-time.

### Transparent scope

Within the file that defines the `@opaque` type, its methods are not rewritten and its constructors are not erased -- Scala 3 semantics: the companions there implement the methods on the representation. The type checker sees the interface as declared everywhere, so an implementation converts to the representation explicitly:

```typescript
// Inside option.ts -- transparent scope
export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  const v = o as unknown as A | null;
  return (v === null ? null : f(v)) as unknown as Option<B>;
}
```

Outside the defining file, `Option<A>` is opaque -- you interact through its methods.

### Conversions are explicit

Only the JavaScript erases an opaque type: `Some(5)` runs as `5`, and is still `Some(5)` in the code that is type-checked, against the types as declared. Your own conversions between an opaque type and its representation are explicit too:

```typescript
import { fromNullable, toNullable } from "@typesugar/fp/data/option";

const nullable: number | null = fetchValue();
const opt: Option<number> = fromNullable(nullable);
const back: number | null = toNullable(opt);
```

At runtime, all three variables hold the same value: `toNullable` returns its argument, and `fromNullable` maps only `undefined` to `null`. `typesugar check --check=expanded` (the default from 1.0) reports `const opt: Option<number> = nullable` as an error; today's default check still accepts it, through the TypeRewriteAssignment suppression rule, which is removed when the expanded check becomes the default. Inside `match`, `let:` and contracts the default check reads the expanded code, so it can report one there.

### Beyond Option

The infrastructure is general. Any "rich interface, cheap runtime" pattern benefits:

```typescript
/** @opaque number */
interface Meters {
  add(other: Meters): Meters;
  scale(factor: number): Meters;
  toFeet(): number;
}

/** @opaque () => A */
interface IO<A> {
  map<B>(f: (a: A) => B): IO<B>;
  flatMap<B>(f: (a: A) => IO<B>): IO<B>;
  run(): A;
}
```

Newtypes get methods. Effect types get fluent APIs. Methods compile to function calls, and a constructor that only returns its argument compiles away.

---

## Drop What Doesn't Deliver

Not every abstraction earns its keep. Be willing to remove code that:

- Claims to do something it doesn't actually accomplish
- Duplicates functionality that exists elsewhere
- Adds complexity without proportional value

### The GADT lesson

The `gadt.ts` module claimed to provide Generalized Algebraic Data Types. GADTs are valuable because they narrow type parameters when you match on variants -- when you see `tag: "Num"` in an `Expr<A>`, the type system should know `A = number`.

The implementation:

- Did not actually narrow type parameters
- Required wrapper types and manual registration
- Duplicated the `match` macro from `@typesugar/std`
- Was strictly less capable than native TypeScript discriminated unions

**Decision**: Drop it entirely. Document real GADTs (with type-parameter narrowing via type-checker integration) as a future project worth doing properly.

The lesson isn't "don't build ambitious features." It's "be honest about what you've built, and delete what doesn't work."

---

## Design Heuristics

### Before adding a feature, ask:

1. **Can TypeScript do this natively?** If yes, use TypeScript.
2. **Does this have runtime cost?** If yes, can a macro eliminate it?
3. **Does this require boilerplate?** If yes, can reflection generate it?
4. **Is the abstraction zero-cost?** If no, reconsider the design.
5. **Does this actually work?** If no, don't ship it.

### The ideal macro:

- **Invisible when correct** -- Users write natural code; the macro handles the rest
- **Loud when wrong** -- Compile-time errors with clear messages, not runtime surprises
- **Zero runtime footprint** -- All the magic happens before the code runs
- **Composable** -- Works with other macros and TypeScript features

---

## Summary

typesugar exists to prove that TypeScript developers don't have to choose between expressiveness and performance. Through compile-time transformation:

- **Little ceremony** -- One `@derive` (or `derived<TC<T>>()`) and one activation import, and `p1 === p2` compiles to a direct call on the generated instance; auto-specialization inlines it where the body is visible.
- **Abstract code becomes concrete** -- Generics resolve, dictionaries inline, method bodies are substituted at call sites. The abstraction exists at author-time and is gone at runtime.
- **Type information drives code generation** -- The compiler reads your types and generates optimal code from their structure. Reflection replaces boilerplate.
- **The type system does more work** -- Native encodings over complex tricks. If TypeScript already handles it, don't build machinery around it.
- **Types have two faces** -- Type macros let types appear rich to the type checker (with methods, constraints, APIs) while erasing to cheap representations at runtime. Diagnostic suppression rules handle the seams.
- **What runs is what you'd write by hand** -- If you had infinite patience and perfect knowledge of every type in your program.

Zero-cost abstractions aren't a feature. They're the philosophy.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     TypeScript Source                        │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                      typesugar Transformer                         │
│  ┌─────────────────────────────────────────────────────────┐│
│  │  1. Identify macro invocations (calls, decorators,      ││
│  │     tagged templates)                                   ││
│  │  2. Look up macro in registry                           ││
│  │  3. Expand macro (AST → AST transformation)             ││
│  │  4. Report diagnostics through TS pipeline              ││
│  └─────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                  TypeScript Compiler (tsc)                   │
│  (via a bundler plugin, the typesugar CLI, or ts-patch)     │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                     JavaScript Output                        │
└─────────────────────────────────────────────────────────────┘
```

## Core Components

### MacroContext

Provides access to compilation context:

```typescript
interface MacroContext {
  // Source information
  sourceFile: ts.SourceFile;
  typeChecker: ts.TypeChecker;
  factory: ts.NodeFactory;

  // Code generation
  createIdentifier(name: string): ts.Identifier;
  parseExpression(code: string): ts.Expression;
  parseStatements(code: string): ts.Statement[];

  // Type utilities
  getTypeOf(node: ts.Node): ts.Type;
  isAssignableTo(source: ts.Type, target: ts.Type): boolean;

  // Compile-time evaluation
  evaluate(node: ts.Node): ComptimeValue;

  // Diagnostics (fed into TS diagnostic pipeline)
  reportError(node: ts.Node, message: string): void;
  reportWarning(node: ts.Node, message: string): void;
}
```

### Macro Registry

Four macro categories with type-safe definition helpers:

```typescript
// Expression macro
const myMacro = defineExpressionMacro({
  name: "myMacro",
  module: "my-macros",
  expand(ctx, callExpr, args) { ... },
});

// Tagged template macro (first-class, not shoehorned through expression macros)
const sql = defineTaggedTemplateMacro({
  name: "sql",
  module: "my-macros",
  validate(ctx, node) { ... },  // optional compile-time validation
  expand(ctx, node) { ... },
});

// Derive macro
const Eq = defineDeriveMacro({
  name: "Eq",
  module: "my-macros",
  expand(ctx, target, typeInfo) { ... },
});

// Attribute macro
const reflect = defineAttributeMacro({
  name: "reflect",
  module: "my-macros",
  validTargets: ["class"],
  expand(ctx, decorator, target, args) { ... },
});
```

### Error Handling

- Diagnostics are reported through the TypeScript diagnostic pipeline (not just console.log)
- Failed macro expansions emit `throw new Error(...)` expressions so failures are loud at runtime
- Compile-time evaluation has a configurable timeout to prevent infinite loops

## Safety Guarantees

1. **Type Safety**: All macro expansions are type-checked by tsc after expansion
2. **Determinism**: Same input always produces same output (vm sandbox has no I/O)
3. **Sandboxing**: Compile-time evaluation runs in a restricted vm context with timeout
4. **Debugging**: Source maps point back to original macro invocations
5. **Loud Failures**: Failed expansions emit runtime throws, not silent broken code
6. **Diagnostics**: Errors feed into the TypeScript diagnostic pipeline

## Limitations

1. No runtime side effects in comptime (sandboxed — no fs, net, process)
2. Compile-time evaluation has a 5-second timeout
3. Decorators only work on classes (not interfaces or type aliases) — use expression macros for those
4. Needs a typesugar-aware build (a bundler plugin, `typesugar build`, or the `typesugar/register` Node loader); a plain `tsc` doesn't expand macros
