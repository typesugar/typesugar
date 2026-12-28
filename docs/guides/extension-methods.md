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
import is the opt-in), and neither does a [typeclass instance](#typeclass-extensions), with an
`/** @impl */` tag or made by `derived<TC<T>>()`: it supplies its methods for its own type.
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

1. **Native method**: If `value` has a callable property `method`, or one of type `any` or `Function`, use it. No import replaces it: with `import { match } from "ts-pattern"` (or typesugar's `match` macro) in scope, neverthrow's `result.match(onOk, onErr)` is still neverthrow's method. A property that can't be called (a `step: number` field) doesn't block an imported function `step(value, n)`.
2. **Type rewrite** (PEP-012): If the receiver's type resolves to an `@opaque` declaration, rewrite to that declaration's companion function
3. **Extension functions in scope**: The file's own `@extension` functions, objects and namespaces, then imported functions named after the method, members of `import * as X` namespaces and of [`@extension`-tagged imports](#extension-objects), whose first parameter accepts the receiver and which can take the rewritten call's arguments (the receiver plus the call's own; any number with a spread argument). A generic first parameter accepts almost any receiver, so the count is what keeps a one-parameter function such as remeda's `isArray(data)` from taking a call that passes arguments. When the imported function is an expression macro, the rewritten call is a call to that macro and expands as one: `shape.match(handlers)` compiles exactly like `match(shape, handlers)`.
4. **Typeclass methods**: Rewritten to a call on the instance that `summon` gives (an `@impl` or `derived<TC<T>>()` instance, or a `@derive`d companion such as `Point.Show`) — `p.show()` → `Point.Show.show(p)`. The method is there if the typeclass's method syntax is active, or if the file imports an instance that has it. If several typeclasses have one, [the best match and then the nearest](#two-typeclasses-with-a-method-of-one-name) is called. Where no instance fits, the value's own method is called, which can be an entry: `lib.load()` on a `Record<string, () => void>` stays as it is. An instance that is only for a union with the type, such as `Record<string, () => void> | undefined`, doesn't fit. For a value without such a method it is an error, as for `summon`. There is no runtime `Show.summon`; `summon<Show<Point>>()` is a compile-time macro.

An entry of the type can be a native method too: `ops.same(1)` calls the entry `same` of `ops: Record<string, (n: number) => number>`, and no extension. A typeclass instance for the type (step 4) comes before any entry. An entry of a `Record<string, any>` leaves the call to the extensions, so they work on untyped data: `row.mapValues(f)`.

The type rewrite (step 2) has highest priority for `@opaque` types because the declaration is authoritative.

A method that only a `declare global { interface T { ... } }` declares is no native method: an extension function or an
instance that has it comes first. Where neither fits, the call stays as it is, for a polyfill.

```typescript
import { clamp } from "@typesugar/std";

(42).clamp(0, 100);
// 1. number has no property 'clamp' (natively)
// 2. Not an @opaque type
// 3. The file imports a function `clamp` that takes a number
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

An import used only through extension calls is used: `n.clamp(0, 100)` is a call of `clamp`. So is one that only
a JSDoc `@derive` tag uses, and a file's own `@extension` function, object or namespace. Under `noUnusedLocals`,
`typesugar check` and the editor report only a name that nothing uses.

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
// Call the one you mean by name (dateA.format(...)), or import only one of them.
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
`default`, `json`, …). Primitives have the methods too: `(42).equals(42)` calls std's `eqNumber`, if
a file of the program imports something from `typesugar` or `@typesugar/std`, such as `Eq`.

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

An instance that you import brings its methods with it, also without the activation module. The import only
says that there is such a method. Which instance the call runs is
[what `summon` gives](./typeclasses.md#which-instance), so a nearer one in the file is used, and
two that fit equally well are an error:

```typescript
import { eqNumber, type Eq } from "@typesugar/std"; // numbers now have .equals()

/** @impl */
const eqRounded: Eq<number> = {
  equals: (a, b) => Math.round(a) === Math.round(b),
  notEquals: (a, b) => Math.round(a) !== Math.round(b),
};

const price: number = 1.1;
price.equals(1.2); // → eqRounded.equals(price, 1.2) → true
eqNumber.equals(price, 1.2); // false
```

To choose the object that is called, call it as here, or put `/** @extension */` on its import.

An instance is used only for the type it is declared for, or [one with exactly the same fields](./typeclasses.md#which-types-an-instance-serves). If you import
`showColor` (an `@impl Show<Color>` for a numeric enum `Color`), `color.show()` becomes
`showColor.show(color)`, but `n.show()` on a `number` is not rewritten to it, even though a
`number` can be assigned to `Color`.

An instance for a union isn't one for its members. If the only instance is a `Describe<Shape>`, a method of
`Describe` on a `Circle` is the error [TS9001](../errors/TS9001.md), as `summon<Describe<Circle>>()` is. A value that
you narrowed from the union still has the method, because it was declared with that type:

```typescript
type Shape = Circle | Square;
/** @impl */ const describeShape: Describe<Shape> = { describe: (s) => s.kind };

function show(s: Shape, c: Circle) {
  if (s.kind === "circle") s.describe(); // → describeShape.describe(s)
  c.describe(); // error TS9001: there is no Describe<Circle>
}
```

### Two typeclasses with a method of one name

The instance is chosen as [among those of one typeclass](./typeclasses.md#which-instance): the best match for the type,
then the nearest. Two that are equal in both are an error, which names the calls to choose from, such as
`semigroupNumber.combine(5, 3)`.

`x.m()` looks at the typeclasses whose methods the file has. `extend(x).m()` looks at more of them: each typeclass that

- the file declares, or a module that it imports exports;
- the file has an instance of, its own or imported;
- the type of `x` has an instance of in its companion, such as one that it derives.

What another file imports changes neither.

So `extend(5).combine(3)` is that error in a file that imports from `@typesugar/std`, which has a `Semigroup`, a `Monoid`
and a `Group` for numbers. In a file that imports only `typesugar`, which exports `Semigroup` and `Monoid` but not
`Group`, it is 8: `Monoid` extends `Semigroup`, so the `Semigroup`'s runs. `extend(7).div(2)` is an error in both files:
`@typesugar/std` has three typeclasses with a `div`, and `typesugar` alone exports none. The message says which instances
you can import by name to choose one, such as `fractionalNumber`.

A method that overrides an inherited one counts as the inherited one. `Monoid` extends `Semigroup`, so where a type has
both, equally near, `p.combine(q)` runs the `Semigroup`'s, even if the `Monoid`'s `combine` does something else.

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

The receiver only has to fit the first parameter by its members. With `contains<T>(self: Iterable<T>, value: T)`, `new Set([1]).contains(1)` works, and so does the call on a class of yours that has a `[Symbol.iterator]`. Write the function call for a parameter such as `Partial<T>` or `Record<K, V>`, whose members depend on a type parameter: typesugar can't tell what fits it.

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

`users.sortBy(byId).chunk(2)` is `chunk(sortBy(users, byId), 2)`. typesugar gives TypeScript the function
calls to check, so each call knows the type that the one before it returns. It is known wherever that
value goes: to an element, a loop variable, a callback's parameter, another variable or another file.

```typescript
users.first()!.pick(["id"]); // → pick(first(users)!, ["id"])
users.mapAll((u) => u.name.shout()); // → mapAll(users, (u) => shout(u.name))
for (const u of users.sortBy(byId)) u.name.shout(); // → shout(u.name)
```

A wrong argument, or a wrong use of the result, is the error that TypeScript reports for the function call.

**The type decides whether a value has the method itself.** `money.pick(["clone"]).clone()` calls the
value's own `clone`, because the type `Pick<Money, "clone">` has one. When the type doesn't show the method,
the extension runs, also on a value that has such a method at run time: `"a".toTeam().owner.label()` calls
an extension `label` for `{ id: number }` if `owner` is declared as that. To call the value's own method,
assert the type that has it: `("a".toTeam().owner as Owner).label()`.

A chain of more than about 300 calls is too deep for TypeScript, which stops with "Maximum call stack
size exceeded".

**Where TypeScript can't be given the function calls,** typesugar works out the types in a chain itself, and
knows less. That is the case:

- in a build with a [ts-patched `tsc`](../getting-started/environments/tsc.md#alternative-a-ts-patched-tsc) and in
  the `@typesugar/playground` package;
- on a value whose type only typesugar knows, such as the result of a typeclass method, or a name that `match` or a
  `seq:` block binds;
- after a `?.` in a JavaScript file.

A call on a value of which it knows nothing is then an error. Examples are a call on a loop variable, or on a
value that another file exports without a type annotation. It is a warning where the value may well have the method
itself: the call stays as written, and fails at run time if the value doesn't have it. Annotate a variable to settle
it:

```typescript
const sorted: number[] = scores.sortBy((s) => s);
sorted.sum(); // → sum(sorted)
```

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

One difference is left. When the value before the `?.` isn't just a name or a property, what it assigns, tests or
asserts isn't known in the call's arguments or after the call:

```typescript
(user = users.get("ann"))?.label(user.name); // TS18048: 'user' is possibly 'undefined'

user = users.get("ann"); // on a line of its own
user?.label(user.name); // no error
```

The same goes for `users.get((key = "ann"))?.label(key)`, `(user && other)?.label(user.name)` and a call in parentheses
that has a `?.` itself. Such an error is a false one: the program runs as it does with a method. The wider type can also
hide an error there, such as TS2367 for a comparison that is never true (`key === "bob"` after that call).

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
instance or an extension, the same as method syntax does. The instance is the one that
`summon` gives for the type, and it needs no activation module:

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

What follows is called on the result, as after `point.show()`: `extend(point).show().length`.
Another extension after a typeclass's method can be an error, as typesugar can't always tell what the
method returns. Call it as a function then: `shout(extend(point).show())`.

Where `summon` gives an error, such as for two instances that fit equally well, `extend(value).method()` gives
the same one. Where no instance and no extension fits, it calls the value's own `method`. If the value has none,
or typesugar can't tell its type (`any`), the call is an error that says what is missing.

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

## Methods of Built-in Types

`(42).clamp(0, 100)` needs only the import of `clamp`. `typesugar check`, `typesugar build`, the bundler plugins and the
editor plugin know that it is a call of that function, so no declaration adds `clamp` to `Number`. Without the import it
is TypeScript's error. If a file of the program already uses the package, the error names the import to add:

```
src/main.ts(1,6): error TS2339: Property 'clamp' does not exist on type '42'.
  = help: Add `import { clamp } from "@typesugar/std"` to call its 'clamp' as a method.
```

The editor's quick fix adds that import, and so does `typesugar fix` in a file that already imports from typesugar. Elsewhere,
`fix` [only offers it](../reference/cli.md#when-a-fix-is-only-offered).

One host can't know: a [ts-patched `tsc`](../getting-started/environments/tsc.md#alternative-a-ts-patched-tsc) checks the
source before typesugar runs. For it, `@typesugar/std/globals` declares std's functions as methods of `Number`, `String`,
`Array`, `Map`, `Promise`, `Date` and `Boolean`, and of std's own `Range`. Only a project that a patched `tsc` builds should list it.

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
