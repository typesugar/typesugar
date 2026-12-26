# Extension Methods

typesugar supports Scala 3-style extension methods — call methods on types that don't natively have them, with zero runtime cost. This is Uniform Function Call Syntax (UFCS) for TypeScript.

::: tip Try in Playground
**[Open in Playground →](https://typesugar.org/playground#code=eJxLSS1OUcjMK0ktLlFwzCsuycnMS9dRSM7PS0nNK1HIzC3IL0pVyE0syczPAwCfKw0V)** to see extension methods in action.
:::

## How It Works

Any imported function whose first parameter matches the receiver type can be called as a method. Just import and call:

```typescript
import { clamp, abs, capitalize, head } from "@typesugar/std";

// Functions become methods automatically
(-5).abs(); // → abs(-5) → Math.abs(-5) → 5
(42).clamp(0, 100); // → clamp(42, 0, 100) → 42
"hello".capitalize(); // → capitalize("hello") → "Hello"
[1, 2, 3].head(); // → head([1, 2, 3]) → 1

// Direct calls still work
clamp(42, 0, 100); // → 42
```

The transformer detects method calls, looks up matching extension functions from your imports, and rewrites to direct function calls — zero wrapper overhead.

A file gets an extension method only from its own imports (and its own [`@extension`
declarations](#extension-in-the-declaring-file)). What other files or packages declare never
leaks in. The method name is the name the import binds, so a renamed import renames the method:

```typescript
import { clamp as clip } from "@typesugar/std";

(42).clip(0, 10); // → clip(42, 0, 10)
```

## Creating Extensions

### The Simple Rule

Any function whose first parameter type matches the receiver type works as an extension:

```typescript
// my-extensions.ts
export function double(n: number): number {
  return n * 2;
}

export function greet(name: string): string {
  return `Hello, ${name}!`;
}
```

Usage:

```typescript
import { double, greet } from "./my-extensions";

(42).double(); // → double(42) → 84
"Alice".greet(); // → greet("Alice") → "Hello, Alice!"
```

### Namespace Imports

Namespace imports also work — extensions activate for any function accessible in scope:

```typescript
import * as std from "@typesugar/std";

(42).clamp(0, 100); // → std.clamp(42, 0, 100)
"hello".capitalize(); // → std.capitalize("hello")
```

The transformer detects that `std.clamp` exists and has a compatible first parameter type. (The
same function reached through both a named and a namespace import counts once.)

**Trade-off:** Named imports enable better tree-shaking and make dependencies explicit. Namespace imports are convenient but may include unused code in the bundle.

### Extension Objects

An object or namespace that groups extension functions (`EffectExt` from `@typesugar/effect`,
std's `NumberExt`, your own) supplies its members as extension methods only when the import
says so, with a JSDoc `@extension` tag:

```typescript
// logger.ts
export const log = {
  info(msg: unknown): string {
    return `[info] ${JSON.stringify(msg)}`;
  },
};

// app.ts
/** @extension */
import { log } from "./logger";

const user = { id: 1 };
user.info(); // → log.info(user)
```

Without the tag, `user.info()` is the TS2339 error it looks like. An ordinary method is never
an extension (as in Scala 3): `log.info` takes `unknown`, so it accepts every receiver, and
without the opt-in any imported helper object would quietly take over calls that are really
typos. The tag covers every name the import declaration binds, so keep extension objects in
an import of their own. It works on named and default imports; `import * as X` needs none (the namespace
import is the opt-in), and neither does a typeclass instance whose tag names it, `/** @impl Eq<Point> */`
(it supplies its methods for its own type). An instance with the bare `/** @impl */`, or made by
`derived<TC<T>>()`, does need the tag.
An `/** @extension */` tag on the object or namespace in the providing module
does not stand in for the tag on the import: a published `.d.ts` can lose it, so the call would work from
source and stop working from `dist/`. The tag also keeps the decision next to the calls. A type-only import (`import type`, `{ type log }`) never supplies extensions: it is
erased from the output.

### Extensions From Your Own Module

Export the functions. What enables the method syntax in another file is its import:

```typescript
// my-extensions.ts
export function distance(p: Point, other: Point): number {
  return Math.sqrt((p.x - other.x) ** 2 + (p.y - other.y) ** 2);
}

export function midpoint(p: Point, other: Point): Point {
  return { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 };
}
```

Usage:

```typescript
import { distance, midpoint } from "./my-extensions";

p1.distance(p2); // → distance(p1, p2)
p1.midpoint(p2); // → midpoint(p1, p2)
```

### @extension (In the Declaring File)

`@extension` makes a function (or the functions of a `const` object or a namespace) an extension method in the
file that declares it, with no import. Other files use it by importing it, like any other
function:

```typescript
import { extension } from "typesugar";

/** @extension */
export function volume(box: Box): number {
  return box.width * box.height * box.depth;
}

/** @extension */
export function surface(box: Box): number {
  return 2 * (box.width * box.height + box.height * box.depth + box.width * box.depth);
}

box.volume(); // → volume(box), in this file
```

A same-named local (a parameter called `volume`) hides the declaration, and a function without
the marker is never an extension in its own file. Whether a receiver can use it is decided by
the first parameter's type, as for imports.

On a `const` object, every function in it is an extension method:

```typescript
/** @extension */
const NumberOps = {
  double: (n: number) => n * 2,
  clamp(n: number, lo: number, hi: number) {
    return Math.min(hi, Math.max(lo, n));
  },
};

(5).double(); // → NumberOps.double(5)
```

- Only the object's own functions count, not those of an object nested in it.
- When two objects in the file have a member that fits the call, the call is an error
  ([Ambiguity Detection](#ambiguity-detection)).
- The object must be a `const`. A `let`, a `var` or a destructuring pattern is an error.
- `as const`, `satisfies T` and a type that names the members (`const NumberOps: NumOps = …`) all
  work. A type that doesn't name them (`Record<string, …>`) is an error: use `satisfies` instead.
- A call at the top level, above the object, is an error: it would run before the object is initialized.
  A call inside a callback (`xs.map((n) => n.double())`), a named function or a do-notation block
  (`seq: { … } yield: …`) isn't checked: it throws if it runs before the object is initialized.
- To use an exported object in another file, put the tag on the import
  ([Extension Objects](#extension-objects)).

## Built-in Extensions

### Number Extensions

```typescript
import { clamp, abs, ceil, floor, sqrt, isEven, isPrime } from "@typesugar/std";

(-5).abs(); // Math.abs(-5) → 5
(42).clamp(0, 100); // clamp to range → 42
(3.7).ceil(); // Math.ceil(3.7) → 4
(3.7).floor(); // Math.floor(3.7) → 3
(16).sqrt(); // Math.sqrt(16) → 4
(42).isEven(); // true
(7).isPrime(); // true
```

### String Extensions

```typescript
import { capitalize, camelCase, kebabCase, truncate } from "@typesugar/std";

"hello".capitalize(); // "Hello"
"hello world".camelCase(); // "helloWorld"
"hello world".kebabCase(); // "hello-world"
"hello world".truncate(8); // "hello..."
```

### Array Extensions

```typescript
import { head, tail, chunk, unique, groupBy } from "@typesugar/std";

[1, 2, 3].head(); // 1
[1, 2, 3].tail(); // [2, 3]
[1, 2, 3, 4, 5].chunk(2); // [[1, 2], [3, 4], [5]]
[1, 1, 2, 2, 3].unique(); // [1, 2, 3]
[1, 2, 3].groupBy((x) => x % 2); // { 0: [2], 1: [1, 3] }
```

### Range Extensions (Scala/Kotlin-style)

Create ranges with fluent syntax, then chain transformations and queries. Import every
function you call as a method — the import is what enables the method syntax:

```typescript
import {
  to,
  until,
  step,
  toArray,
  reversed,
  contains,
  first,
  forEach,
  map,
  filter,
} from "@typesugar/std";

// Create ranges
(1).to(10); // Range { 1..10 inclusive }
(1).until(10); // Range { 1..<10 exclusive }

// Chain transformations
(0).to(100).step(10).toArray(); // [0, 10, 20, ..., 100]
(1).to(5).reversed().toArray(); // [5, 4, 3, 2, 1]

// Queries
(1).to(100).contains(42); // true
(1).to(10).first(); // 1

// Iteration
(1).to(5).forEach((n) => console.log(n));
(1).to(5).map((n) => n * n); // [1, 4, 9, 16, 25]
(1).to(10).filter((n) => n % 2 === 0); // [2, 4, 6, 8, 10]
```

A `Range` is a plain `{ start, end, stride, inclusive }` object, so it doesn't allocate an array
until you call `.toArray()`, `.map()` or `.filter()`. It is not iterable: use `.forEach()` or
`.toArray()` rather than `for...of`.

## Resolution Order

When the transformer encounters `value.method()`:

1. **Native method**: If `value` has a callable property `method`, use it. No import replaces it: with `import { match } from "ts-pattern"` (or typesugar's `match` macro) in scope, neverthrow's `result.match(onOk, onErr)` is still neverthrow's method. A property that can't be called (a `step: number` field) doesn't block an imported function `step(value, n)`.
2. **Type rewrite** (PEP-012): If the receiver's type resolves to an `@opaque` declaration, rewrite to that declaration's companion function
3. **Global augmentation**: If the method is declared via `declare global { interface T { ... } }`, the type checker sees it, and the transformer rewrites via `forceRewrite`
4. **Extension functions in scope**: The file's own `@extension` functions, objects and namespaces, then imported functions named after the method, members of `import * as X` namespaces and of [`@extension`-tagged imports](#extension-objects), and members of imported `@impl` instances, whose first parameter accepts the receiver and which can take the rewritten call's arguments (the receiver plus the call's own; any number with a spread argument). A generic first parameter accepts almost any receiver, so the count is what keeps a one-parameter function such as remeda's `isArray(data)` from taking a call that passes arguments. When the imported function is an expression macro, the rewritten call is a call to that macro and expands as one: `shape.match(handlers)` compiles exactly like `match(shape, handlers)`.
5. **Typeclass methods**: Rewritten to a call on the instance in scope (an `@impl` or `derived<TC<T>>()` value, or a `@derive`d companion such as `Point.Show`) — `p.show()` → `Point.Show.show(p)`. There is no runtime `Show.summon`; `summon<Show<Point>>()` is a compile-time macro.

The type rewrite (step 2) has highest priority for `@opaque` types because the declaration is authoritative. Global augmentation (step 3) handles built-in type extensions from `@typesugar/std`.

```typescript
import { clamp } from "@typesugar/std";

(42).clamp(0, 100);
// 1. number has no property 'clamp' (natively)
// 2. Not an @opaque type
// 3. Found via global augmentation: Number.clamp()
// → clamp(42, 0, 100)
```

```typescript
import { Some } from "@typesugar/fp";
import type { Option } from "@typesugar/fp";

Some(5).map((n) => n * 2);
// 1. Option has no native property 'map'
// 2. Type rewrite: Option.map → map(receiver, ...args)
// → map(Some(5), n => n * 2)
```

### Unused imports and unused tags

TypeScript doesn't count `n.clamp(0, 100)` as a use of `clamp`, so under `noUnusedLocals` an
import used only through extension calls would be reported unused. `typesugar check` and the
editor hide that report when every name it is about serves an extension call in the file
(the ExtensionImport suppression rule), or a JSDoc `@derive` tag; a name nothing uses is still
reported. The same goes for a file's own `@extension` function, object or namespace.

An `@extension` tag that enables nothing gets a warning: no call in the file goes through a
member of that import (the import only binds functions, which need no tag; it is an
`import * as X`, which needs none either; or its object is only called directly). A file that
turns typesugar off with `"use no typesugar"` is not transformed at all, so its tags get no
warning.

## Ambiguity Detection

If multiple extension functions match the same receiver type and method name, the transformer emits a compile error. For imports:

```typescript
import * as dateA from "./date-utils-a";
import * as dateB from "./date-utils-b";

date.format(pattern);
// Error: Ambiguous extension method 'format' for type 'Date'. Multiple extensions match:
//   - dateA.format (from "./date-utils-a")
//   - dateB.format (from "./date-utils-b")
// Use an explicit qualifier or rename one of the imports to disambiguate.
```

Fix by using qualified calls:

```typescript
dateA.format(date, pattern); // Explicit choice
```

The same goes for a file's own `@extension` declarations. A declaration matches when its first
parameter takes the receiver and it can be called with that number of arguments. So two objects may
share a method name when they take different types:

```typescript
/** @extension */
const Numbers = { label: (n: number) => `#${n}` };
/** @extension */
const Strings = { label: (s: string) => `"${s}"` };
/** @extension */
const Anything = { show: (x: unknown) => String(x) };
/** @extension */
const Dates = { show: (d: Date) => d.toISOString() };

(5).label(); // → Numbers.label(5)
new Date().show();
// Error: Ambiguous extension method 'show' for type 'Date'. Several extensions
// declared in this file match:
//   - Anything.show
//   - Dates.show
```

One function under two names is one extension: `{ tag }` or `{ tag: First.tag }` beside the
declaration it names, `{ ...First }`, `Object.freeze(First)`, or `const Second = First`. typesugar
reads this from the code as written, not from the types. What a call or a condition gives
(`Object.assign({}, First)`, `wrap(First)`) is an extension of its own, and so is an object of a
declaration file. A copy of a method that reads `this` is one too, since each object gives it another
`this`.

A matching `@extension` declaration in the file is used before any import, so the two never clash.

## Typeclass Extensions

Typeclass methods also work as extension methods on types that have an instance — a
`@derive`d companion, an `@impl` value, or a `derived<TC<T>>()` const for a type you don't
own. For the standard typeclasses, the method syntax is
off until you import the typeclass's activation module (PEP-052):

```typescript
import type { Eq } from "typesugar";
import "@typesugar/std/syntax/eq"; // enables .equals() / .notEquals()

/** @derive(Eq) */
interface Point {
  x: number;
  y: number;
}

point.equals(other); // → Point.Eq.equals(point, other)
```

The activation modules are `@typesugar/std/syntax/<typeclass>` (`eq`, `ord`, `clone`, `debug`,
`default`, `json`, …). Method sugar is not provided for primitives: `(42).equals(42)` is not
rewritten.

When you define a typeclass and an instance in your own code, its methods become callable as
extensions with no activation import:

```typescript
/** @typeclass */
interface Printable<A> {
  print(a: A): string;
}

interface Money {
  cents: number;
}

/** @impl Printable<Money> */
const printableMoney: Printable<Money> = {
  print: (m) => `$${(m.cents / 100).toFixed(2)}`,
};

const price: Money = { cents: 1999 };
price.print(); // → printableMoney.print(price) → "$19.99"
```

An instance is used only for the type it is declared for, or [one with exactly the same fields](./typeclasses.md#which-types-an-instance-serves). If you import
`showColor` (an `@impl Show<Color>` for a numeric enum `Color`), `color.show()` becomes
`showColor.show(color)`, but `n.show()` on a `number` is not rewritten to it, even though a
`number` can be assigned to `Color`.
An instance for a union type serves a value narrowed to its members too: with
`@impl Describe<Shape>` and `type Shape = Circle | Square`, `t.describe()` inside
`if (t.kind === "circle")` becomes `describeShape.describe(t)`.

## Generic Extensions

Extensions work with generic types:

```typescript
export function first<T>(arr: T[]): T | undefined {
  return arr[0];
}

export function mapTo<T, U>(arr: T[], value: U): U[] {
  return arr.map(() => value);
}
```

Usage:

```typescript
import { first, mapTo } from "./generic-ext";

[1, 2, 3].first(); // 1
["a", "b"].first(); // "a"
[1, 2, 3].mapTo("x"); // ["x", "x", "x"]
```

An extension can take a typeclass instance that is [filled in at each call](./typeclasses.md#generic-functions-implicit). The method call gets the instance that the function call gets:

```typescript
export function uniq<A>(self: readonly A[], E: Eq<A> = implicit()): A[] {
  return self.filter((x, i) => self.findIndex((y) => E.equals(x, y)) === i);
}

users.uniq(); // uniq(users, User.Eq)
```

### Type guards

An extension that is a type guard or an assertion narrows the value it is called on, as the function call does:

```typescript
export function isCat(self: Cat | Dog): self is Cat {
  return self.kind === "cat";
}

if (pet.isCat()) pet.lives; // a Cat here
```

### Chains through generic extensions

A chain such as `users.sortBy(byScore).groupBy(byGroup)` is rewritten from the inside out:
`groupBy(sortBy(users, byScore), byGroup)`. To pick the extension for `.groupBy`, the
transformer needs the type `sortBy(...)` returns, and it cannot instantiate a generic
signature. A return type that is a mapped or conditional type over the signature's type
parameters (remeda's `ReorderedArray<T>`, `Chunk<T, N>`) is therefore read with the
parameters at their constraints: the shape is kept (an array, an object) and the element
type is not. Among overloads, only those taking the rewritten call's argument count are
considered, so a library's data-last overload is not mistaken for the data-first one.

The same goes for what is read from such a result before the next call: a property, an element,
an awaited promise, or what a method of its own returns.

```typescript
[3, 1, 2]
  .sortBy((n) => n)
  .slice(1)
  .chunk(2); // → chunk(sortBy([3, 1, 2], (n) => n).slice(1), 2)
```

If the next call in the chain then matches neither a member nor an extension (an
extension that needs `number[]` after a call whose result is known only as an array), the
transformer reports an error instead of leaving a call that would fail at run time.

**A value keeps its own methods.** After a `!`, a property, an element or an `await`, the value may be
what the calls before it were given, and have a method of the extension's name itself. The call then
stays as written, so the value's own method runs. typesugar reads the declared type of the result where it
has a plain form: a type without type parameters, `T`, `T | undefined`, `T[]` or `{ v: T }`. Of any other
form, such as the conditional type that remeda's `first` returns, it knows no more than whether the value
is an array. If the value can then have the method, the call stays as written with a warning, as it fails
at run time if the value has none. An annotation settles it:

```typescript
import { chunk, first, pick, take } from "remeda";

users.first()!.pick(["id"]); // left as written, with a warning
(users.first() as User).pick(["id"]); // → pick(first(users) as User, ["id"])

users.chunk(2)[0].take(1); // left as written, with a warning
const page: User[] = users.chunk(2)[0];
page.take(1); // → take(page, 1)
```

The same goes for a result that is declared as a type parameter: `items.firstOf()`, which returns
`A | undefined`.

A field that isn't a function is no such method: `chart.omit(["id"]).values()` calls the extension,
though `chart` has a field `values`.

**The result of an extension call itself goes by its declared type,** as it does for TypeScript. The
extension runs, without a warning, on a value that has a method of that name at run time, when the
declared type doesn't show the method:

- `Omit<T, K>`, `Pick<T, K>` or another mapped or conditional type: `new Money(5).pick(["clone"]).clone()`
  and `order.prop("price").clone()` with remeda's `prop` call the extension. After a `!` the call stays as
  written and warns.
- a wider type than the value has. A property, an element or an awaited promise of the result goes by its
  declared type too: when `"a".toTeam().owner` is declared as `{ id: number }`,
  `"a".toTeam().owner.label()` calls an extension `label` for that type, though the owner may have a
  `label` of its own.
- the type parameter of a function or class around the call: in `function f<T extends HasId>(v: T[])`,
  `v.firstOf()!.label()` calls the extension.
- what a callback returns when its parameter has no type and it calls an overloaded function with that:
  the first overload counts for `parse` in `texts.mapAll((x) => parse(x))[0]!.label()`.
- another overload than the first one that fits, or a callback that returns an object with that method
- a variable set from such a call and then given another kind of value (`st = { ...st, name }` keeps the
  type)

To call the value's own method, annotate it: `const copy: Money = money.pick(["amount", "clone"])`.

**Where the type can't be told,** the call stays as written too, with a warning when an extension of
that name is in scope. That is the case for:

- one element of a generic result: `[1, 2].mapAll(inc)[0]`
- a loop variable, and many destructured ones
- the parameter of a function passed to an extension call: `users.mapAll((u) => u.name.shout())`
- a part of a result of a function whose overloads return different types
- a variable that starts as a part of a result (`let name = "a".toTeam().name`) and is given another value
- a value that another file exports without a type annotation: `export const team = "a".toTeam()`

There is no warning here for a name that a built-in type (an array, a string, a number, a map, a set or
a promise) has a method of, such as `map` or `values`: most likely, the value has it itself. Nor for a
class field that is only set in the constructor, or for what a generator yields.

Two more things keep a call as written:

- An object with a field of the method's name, when the type of that field is made of type parameters
  (`Record<"clone", T[K]>`; in a `Record<string, Partial<T>>`, a field can have any name) and what the call was
  given has a method or holds a function: the field may be that function, so the call stays as written, with a
  warning.
- A chain of more than a few hundred calls, which is too deep for the stack. The limit is about 150 calls
  when many of them have a `!` or an index after them, or nest the type deeper. Near the limit the type
  can't be told, which is a warning; beyond it there is an error.

**Two extensions of one name** can both fit, and which one is meant can depend on the part of the type
that isn't known: a `total(self: number[])` declared in the file and an imported
`total<A>(self: readonly A[])`, on the result of `[1, 2].mapAll(inc)`. typesugar calls the one that
fits what is known (here the import), and warns, naming both.

To settle any of these, annotate a variable; for a loop variable or a destructured one, annotate what
it is taken from. Call that step as a function only if the value has no method of that name:

```typescript
const sorted: number[] = scores.sortBy((s) => s);
sorted.sum(); // → sum(sorted)
```

An import used only through method syntax is used: `typesugar check` and `typesugar build`
don't report it under `noUnusedLocals`.

## Optional Chaining

`?.` before an extension call means what it means before an ordinary method. When the value is
missing, nothing after the `?.` runs, the arguments included, and the whole chain is `undefined`:

```typescript
/** @extension */
export const label = (u: User, suffix: string): string => u.name + suffix;

const text = users.get("ann")?.label(readSuffix()).trim(); // string | undefined
// → (_it = users.get("ann")) == null ? undefined : label(_it, readSuffix()).trim()
```

`users.get("ann")` runs once. TypeScript narrows by the result, as it does for a method:
in `if (user?.label("!") === "Ann!")`, `user` is there. The same goes for typeclass methods and for
the methods of [`@opaque` types](#opaque-type-macros-pep-012).

One difference is left, in `check --strict`, the editor, and a file with a call that has an instance
[filled in](./typeclasses.md#generic-functions-implicit) or is a [type guard](#type-guards). When the value before the `?.` isn't just a name or a
property, what it assigns, tests or asserts isn't known in the call's arguments or after the call:

```typescript
(user = users.get("ann"))?.label(user.name); // TS18048: 'user' is possibly 'undefined'

user = users.get("ann"); // on a line of its own
user?.label(user.name); // no error
```

The same goes for `users.get((key = "ann"))?.label(key)`, `(user && other)?.label(user.name)` and a call in parentheses
that has a `?.` itself. Such an error is a false one: the program runs as it does with a method. The wider type can also
hide an error there, such as TS2367 for a comparison that is never true (`key === "bob"` after that call). `check` and
`build` report it.

An extension is always there, so `user.label?.("!")` is `user.label("!")`. One that takes a missing
value itself isn't run after a `?.` either. Call it as a function:

```typescript
/** @extension */
export const nameOr = (u: User | undefined, other: string): string => u?.name ?? other;

user?.nameOr("nobody"); // undefined when there is no user
nameOr(user, "nobody"); // "nobody"
```

Where the test can't be written, the call is an error ([TS9233](../errors/TS9233.md)): a missing value that
is the same as one that is there (an `Option<User> | null`, whose `None` is `null`), or a method called through
parentheses around the chain. typesugar knows the first from the types, so `strictNullChecks` has to be on.

## When to Use `extend()`

`extend(value).method(args)` is rarely needed. It calls `method` on `value` through a typeclass
instance or an extension, the same as method syntax does:

```typescript
import "@typesugar/std/syntax/eq";
import { extend } from "typesugar";

// Explicit typeclass method access
extend(point).equals(other); // → Point.Eq.equals(point, other)

// Common: just call methods directly (same effect, cleaner syntax)
point.equals(other);
```

`extend(value).method(args)` is a call form, not a wrapper: it compiles to a direct call on the
instance or extension (`Point.Eq.equals(point, other)`), and no object exists at run time that
could stand for `extend(point)`. So `extend()` must be followed by the method call in the same
expression. `const e = extend(point); e.equals(other)` is an error that says what to write
instead: `extend(point).equals(other)`, method syntax `point.equals(other)`, or the instance
itself, `const E = summon<Eq<Point>>(); E.equals(point, other)`.

What follows is called on the result: `extend(point).show().length`. TypeScript has no type for the
result, so typesugar doesn't call another extension on it as a method, and warns. Call it as a function:
`shout(extend(point).show())`.

It works on concrete types only. On an unconstrained type parameter (`function f<T>(x: T)`)
there is no instance to choose, and `extend(x).show()` is an error. Take the instance as a
parameter instead (`S: Show<T> = implicit()`; see [Generic Functions](./typeclasses.md#generic-functions-implicit)).

Use `extend()` when you want the typeclass dispatch to be explicit at the call site, for example
in documentation or teaching.

## Removed Spellings

`"use extension"`, `registerExtension()` and `registerExtensions()` were removed
([TS9232](../errors/TS9232.md)). Import the function, or put `/** @extension */` on the declaration or on the import of
an [extension object](#extension-objects).

## Best Practices

### Do

- Keep extension functions in modules of their own
- Keep extension functions pure
- Document extensions in your package README
- Use descriptive names that won't conflict

### Don't

- Shadow built-in methods unintentionally (check `Object.prototype`, `Array.prototype`, etc.)
- Create extensions with side effects
- Export functions that aren't meant to be called as methods

## Comparison to Other Languages

| Feature           | typesugar    | Scala 3    | Kotlin       | C#           |
| ----------------- | ------------ | ---------- | ------------ | ------------ |
| Syntax            | `x.method()` | `x.method` | `x.method()` | `x.Method()` |
| Import-scoped     | Yes          | Yes        | Yes          | Yes          |
| Typeclass-derived | Yes          | Yes        | No           | No           |
| Zero-cost         | Yes          | Yes        | Yes          | Yes          |

## @opaque Type Macros (PEP-012)

For types you define with `@opaque`, methods are resolved from the value's type, through the checker, to the `@opaque` declaration and its companion functions. No import of individual extension functions is needed, nor of the type itself:

```typescript
import { Some, None } from "@typesugar/fp";
import type { Option } from "@typesugar/fp";

// Before PEP-012: namespace imports required
// import * as O from "@typesugar/fp/data/option";
// O.map(Some(5), n => n * 2);

// After PEP-012: dot syntax works directly
Some(5).map((n) => n * 2); // → map(Some(5), n => n * 2)
Some(3).flatMap((n) => Some(n * 10)); // → flatMap(Some(3), n => Some(n * 10))
Some("hi").getOrElse(() => ""); // → getOrElse(Some("hi"), () => "")
```

Chain operations fluently:

```typescript
const result = Some(5)
  .map((n) => n * 2)
  .filter((n) => n > 5)
  .getOrElse(() => 0);
// Compiles to: getOrElse(filter(map(5, n => n * 2), n => n > 5), () => 0)
```

`Either` is not `@opaque`, so it has no dot syntax: `Right(42).map(...)` is a type error and
a runtime `TypeError`. Use the functions from `@typesugar/fp/data/either`:

```typescript
import { Right, Left, type Either } from "@typesugar/fp";
import * as E from "@typesugar/fp/data/either";

E.getOrElse(
  E.flatMap(
    E.map(Right<string, number>(42), (n) => n * 2),
    (n): Either<string, number> => (n > 50 ? Right(n) : Left("too small"))
  ),
  () => -1
); // 84
```

### How @opaque Works

The `@opaque` JSDoc macro on an interface tells the system:

1. **TypeScript sees**: The interface with all its methods (IDE completions, type inference)
2. **Runtime uses**: The underlying type (`A | null` for Option, tagged union for Either)
3. **Transformer rewrites**: `.method(args)` → `standaloneFn(receiver, args)`

```typescript
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  getOrElse(defaultValue: () => A): A;
  // ...
}
```

Within the defining module nothing is rewritten, so an implementation works on the underlying value. The type checker still sees the interface there, so convert first:

```typescript
export function map<A, B>(o: Option<A>, f: (a: A) => B): Option<B> {
  const v = o as unknown as A | null;
  return (v === null ? null : f(v)) as unknown as Option<B>;
}
```

A constructor call is erased only when the constructor does nothing but return its argument:
`Some(5)` is `5`, and a constructor that validates is called. A read of `value` is erased unless
the underlying type has a `value` of its own:
[the rule for each](./authoring-libraries.md#what-is-erased).

### Converting to and from the representation

An `Option<number>` and a `number | null` are the same value at runtime, but not the same type:
assigning one to the other is a type error. Convert explicitly:

```typescript
import * as O from "@typesugar/fp/data/option";

const nullable: number | null = getFromDatabase();
const opt: Option<number> = O.fromNullable(nullable);
const raw: number | null = O.toNullable(opt);
```

## Global Augmentation (Built-in Types)

For methods on built-in types (`Number`, `String`, `Array`, etc.), `@typesugar/std` uses global augmentation:

```typescript
// In @typesugar/std (behind the scenes):
declare global {
  interface Number {
    clamp(min: number, max: number): number;
    isEven(): boolean;
    abs(): number;
    // ...
  }
  interface String {
    capitalize(): string;
    camelCase(): string;
    // ...
  }
  interface Array<T> {
    head(): T | undefined;
    chunk(size: number): T[][];
    // ...
  }
}
```

TypeScript sees the methods; the transformer rewrites to function calls. No prototype mutation.

## Zero-Cost Guarantee

Extension methods compile away completely:

```typescript
// Source
import { clamp } from "@typesugar/std";
(42).clamp(0, 100);

// Compiled output
clamp(42, 0, 100);
```

No runtime wrappers, no prototype pollution, no indirection.
