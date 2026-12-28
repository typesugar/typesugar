# Typeclasses

typesugar provides Scala 3-style typeclasses with zero-cost specialization.

::: tip Try in Playground
**[Open in Playground →](https://typesugar.org/playground#code=eJxljkEOgjAQRfc9xeyABOLGjRsP4NrFGMUJNLQlnQ6JMdy9tAWJrl7%2Fy0z%2BdKgVHC4kKSvI2yC8oUZiaYZLFdheOvBYQy%2BKkS19g0BsrXIMOwhYi0vCWBj6Ux9BcfR7JtCi6cgzKs/O2rgZ8D9LYDaMGDIxh94%2BCQAhfZpPmdpOTPoPeQgP5ILY3J2ZRf2GZhwNvZ%2B9N17hDn8rWPP0lwlnFKj)** to see typeclasses in action.
:::

## What Are Typeclasses?

Typeclasses enable ad-hoc polymorphism — adding behavior to types without modifying them. Unlike inheritance, typeclasses:

- Work with types you don't control
- Support multiple implementations per type
- Enable generic programming without runtime overhead

## Defining a Typeclass

```typescript
import { summon } from "@typesugar/typeclass";

/** @typeclass */
interface Show<A> {
  show(a: A): string;
}
```

<details>
<summary><strong>Try it</strong></summary>

<PlaygroundEmbed
  code="import { summon } from &quot;typesugar&quot;;
/** @typeclass */
interface Show&lt;A&gt; {
  show(a: A): string;
}
/** @impl Show&lt;number&gt; */
const showNumber: Show&lt;number&gt; = {
  show: (n) =&gt; String(n),
};
const showN = summon&lt;Show&lt;number&gt;&gt;();
console.log(showN.show(42));"
  mode=".ts"
  height="220px"
  title="Typeclass basics"
/>

</details>

This generates:

- A namespace `Show` with helper methods
- Type-level machinery for instance resolution

## Creating Instances

Tag each instance with `/** @impl */`, and annotate it:

```typescript
/** @impl */
const showNumber: Show<number> = {
  show: (n) => n.toString(),
};

/** @impl */
const showString: Show<string> = {
  show: (s) => `"${s}"`,
};

/** @impl */
const showBoolean: Show<boolean> = {
  show: (b) => (b ? "true" : "false"),
};
```

The tag reads the typeclass and the type from the annotation. **Without a tag, nothing uses a value by itself**, whatever its annotation says. It can still be called, passed to a function, or used to build another instance:

```typescript
const showHex: Show<number> = { show: (n) => `0x${n.toString(16)}` };

showHex.show(255); // "0xff"
summon<Show<number>>().show(255); // "255": showNumber has the tag
```

So a type can have several instances, and the tag says which one is the default. `@derive(…)` and `derived<…>()` ask for an instance already, and need no tag.

The long form, `/** @impl Show<number> */`, names the instance in the tag. Use it where there is no annotation that says it, as for a type constructor (`@impl Functor<Option>`). It has to agree with the annotation, if there is one ([TS9012](/errors/TS9012)). The typeclass it names must be a type in scope there (declared or imported, `import type` included), or written as `import("module").Name`: the tag means that declaration, not any typeclass of that name.

## Using Typeclasses

### Summoning Instances

```typescript
const showNum = summon<Show<number>>();
showNum.show(42); // "42"

const showStr = summon<Show<string>>();
showStr.show("hello"); // "\"hello\""
```

An instance is found in the file, in what it imports, and last in the package that declares the typeclass. So with
`import type { Ord } from "typesugar"`, which is `@typesugar/std`'s `Ord`,
`summon<Ord<number>>()` finds std's `ordNumber` and imports it, though the file never imported that package.
[Which instance is used](#which-instance) has the order. That includes instances a package exports
inside a namespace (`@typesugar/fp` exports its instances as `TC.ShowOps.showNumber`
and so on); `summon` then imports the namespace. The
typeclass is compared by identity: a renamed import (`Eq as Equal`) or a re-export is the
same typeclass, and another module's typeclass that is also called `Eq` is a different
one, whose instances never fill this one's.

### Generic Functions: `= implicit()`

In a generic function, mark typeclass parameters with `= implicit()` to have
them filled in at each call site. (`= summon<Show<A>>()` does not work here: `A`
can be any type, so there is no instance to find. That is TS9001, which says to write
`= implicit()`.)

```typescript
import { implicit } from "@typesugar/typeclass";

function print<A>(value: A, S: Show<A> = implicit()): void {
  console.log(S.show(value));
}

// S is filled automatically
print(42); // "42"
print("hello"); // "\"hello\""

// Or pass explicitly to override
print(42, { show: (n: number) => `#${n}` }); // "#42"
```

`= implicit()` is a default parameter marker — you can see from the signature which params are implicit, and override any of them by passing an argument explicitly. It's valid TypeScript even without the transformer (it just throws at runtime).

Inside a function with `= implicit()` parameters, a nested call that needs the same
typeclass for the same type gets that parameter, so a caller's instance flows through:

```typescript
function printTwice<A>(value: A, S: Show<A> = implicit()): void {
  print(value); // compiles to print(value, S)
  print(value);
}
```

The typeclass and the type are compared through the checker, as for any instance. Where
a local of the same name shadows the parameter (`const S = ...` in a nested callback),
the parameter is not passed: the instance is resolved from scope instead, with a warning.

A value of type `A` that you narrowed or awaited still gets the parameter for `A`:
`value ? print(value) : …`. So does a value that has no `A` in it (`[]`, `null`), and a name
that a `seq:` block binds to an `A` (`b << xs` for a list, a promise or another type with one type argument).

A value of type `any` passed by itself (`print(JSON.parse(text))`) needs an instance for `any`.
Inside another value (`printItem({ v: x })`) it gets the enclosing parameter, with a warning, because
nothing says that it is an `A`. When something else could be meant too (a second parameter
`Show<B>`, or an instance `Show<any>` in scope), the call is an error, and you pass the instance.

The type is the one TypeScript infers for the call, wherever it comes from: an argument, a property of one (`f<A>(o: { v: A }, S: Show<A> = implicit())`), a callback's return type, or the type the result is assigned to. `S` can also ask for a type built from the parameter, such as `Show<A[]>`.

An [extension](./extension-methods.md#generic-extensions) gets its instance too when you call it as a method: `x.f(y)` always means `f(x, y)`. typesugar gives TypeScript the function call to check, so the inferred type, the instance and the errors are the ones of the function call. That includes a method of an [`@opaque` type](./extension-methods.md#opaque-type-macros-pep-012) and a call after a `?.`. With an extension `same<A>(self: A, other: A, E: Eq<A> = implicit())` and an `Admin` that extends `User`:

```typescript
user.same(admin); // same(user, admin, User.Eq)
admin.same(user); // same(admin, user, User.Eq): TypeScript infers User for A
maybeUser?.same(user); // same(maybeUser, user, User.Eq) if there is one
```

Where TypeScript can't be given the function call, the method call is an error that says what to write instead:

- a build with a [ts-patched `tsc`](../getting-started/environments/tsc.md#alternative-a-ts-patched-tsc), or the `@typesugar/playground` package: the function call;
- a value whose type only typesugar knows, such as the result of a typeclass method (`user.clone().same(user)`): a variable for it with a type annotation, `const copy: User = user.clone()`;
- after `extend()`: the function call;
- after a `?.` in a JavaScript file: the function call.

When TypeScript infers a literal type from the arguments (`max(3, 7)` with `max<A>(a: A, b: A, O: Ord<A> = implicit())` makes `A` the type `3 | 7`), the instance is looked up for its base type, so `Ord<number>` fills `O`.

A typeclass can have several type parameters. The first type finds the instances, so put the one that the others follow from first. The other types choose between several instances. For `convert<A, B>(a: A, C: Convert<A, B> = implicit()): B`, `const n: number = convert(date)` uses a `Convert<Date, number>` and not a `Convert<Date, string>`. [Which instance is used](#which-instance) decides between those that agree.

#### Types that only the instance says {#deciding-instances}

Nothing in `nodeList(links)` says what the nodes of a `Links` are. The instance does, and TypeScript gives the call its types:

```typescript
/** @typeclass */
interface GraphLike<G, N> {
  nodes(graph: G): Iterable<N>;
}
function nodeList<G, N>(graph: G, GL: GraphLike<G, N> = implicit()): N[] {
  return [...GL.nodes(graph)];
}

class Links {
  constructor(readonly to: Map<number, number[]>) {}
}
/** @impl */
const linksGraph: GraphLike<Links, number> = { nodes: (g) => g.to.keys() };

const links = new Links(new Map([[1, [2]]]));
nodeList(links).map((n) => n + 1); // number[]: TypeScript checks nodeList(links, linksGraph)
```

So a second parameter such as `E: Eq<N>` gets the instance for `number`, and in a callback `(n) => …` `n` is a `number`. The parameters can be in any order.

An argument of another type than the instance has is an error, [TS9014](/errors/TS9014). If your graph has another type of node, pass its instance by hand: `nodeList(links, otherGraph)`.

A generic instance is held to your value's type in the same way. With `setSink<A>(): Sink<Set<A>, A>` and a set of numbers, `put(numbers, "a")` is checked as `put(numbers, "a", setSink<number>())`. That needs a type which the file can name. For one that it can't, such as a type that its module doesn't export or a class expression, and in a JavaScript file, TypeScript works out the `A` from all the arguments and can take a wider one, as it does for `put(numbers, "a", setSink())` by hand. So give the type a name, and export it.

An editor without typesugar's plugin shows `unknown` for such a type: `nodeList(links)` is an `unknown[]` there. Pass the instance by hand, and it shows the right types too:

```typescript
nodeList(links, linksGraph).map((n) => n + 1); // number[] in every editor
```

Where typesugar itself can't write the instance into the call, the type stays `unknown` as well, and you get a warning, [TS9015](/errors/TS9015). Where an argument has the type in it, say so in the parameter, and every editor knows it: `sum<S, A>(s: S & Iterable<A>, …)`.

An `@impl` tag is a comment, and only names and literals are read from it (`Show<Item>`, `Unit<number, "km">`). Annotate an instance for any other type:

```typescript
/** @impl Show<Item[]> */
const showItems: Show<Item[]> = { show: (items) => `${items.length} items` };
```

Without the annotation, the instance's own members have to agree with the tag. For `@impl Show<Item[]>`, a `show` that takes an `Item[]`, `readonly Item[]` or `any` does. One that takes a `number` doesn't, and the instance isn't used.

A constructor's parameter is filled in at `new` and at `super(…)`: `new Walker(graph)`.

Where a parameter can't have a default, its type says that calls fill it in: `Implicit`, in an overload, an interface or a function type.

```typescript
import type { Implicit } from "typesugar";

type Print = <A>(value: A, S?: Implicit<Show<A>>) => void;
```

The `.d.ts` that `typesugar build` writes for a library has it too, so the calls in a project that uses the library are filled in. See [Authoring libraries](./authoring-libraries.md) if something else writes yours.

You can import `implicit` under another name or re-export it. By itself it only throws, so a place where no call can fill it in is an error:

- A default that does more than call it (`cfg.show ?? implicit()`), one inside a destructured parameter (`{ S = implicit() }`), and one that an overload or the function's type doesn't show: [TS9016](/errors/TS9016), where the function is declared.
- `undefined` as the argument for `S`: [TS9017](/errors/TS9017). It is a warning for a value that may be `undefined` (`S?: Show<A>` passed on).
- The function as a value of a type without `S`, such as `const p: (n: number) => void = print` or `[1, 2].map(print)`: [TS9018](/errors/TS9018), with the fix `(value) => print(value)`. So is a value that has the function in it: `const table = { print }`, and then `const api: { print: (n: number) => void } = table`.

In these places nothing says so, and a default that is left out throws when it runs:

- `print.apply(…)`, `print.bind(…)()` and a tagged template;
- what another function makes of `print`, such as `traced(print)`, where that takes any arguments;
- a value that goes to `any`, `unknown`, `object` or `Function`, or to a type parameter: its type no longer has the function;
- a method that is called by way of an interface or a type parameter's bound which doesn't show `S`;
- an overloaded function of which only some overloads have `S`;
- what `yield*` or `for (value of …)` gives on, and a tuple or a `Set` that is spread into a call;
- what is deep inside a type that has itself in it, or inside two big generic types;
- a value with a cast to the function's own type: `x as typeof print`;
- a value with a `satisfies`, which an async function gives or which goes into a union that has another member;
- a default that TS9016 is about, in a package: only the package's own build reports it.

### Lists of Mixed Types {#mixed-lists}

To put values of unrelated types in one list, pair each value with its instance and return
a plain interface:

```typescript
import { implicit, type Show } from "typesugar";

/** @derive(Show) */
interface Point {
  x: number;
  y: number;
}

interface Shown {
  show(): string;
}

function shown<A>(value: A, S: Show<A> = implicit()): Shown {
  return { show: () => S.show(value) };
}

const p: Point = { x: 1, y: 2 };
const row: Shown[] = [shown(42), shown("hello"), shown(p)];

row.map((item) => item.show()); // ["42", "\"hello\"", "Point(x = 1, y = 2)"]
```

`shown` picks the instance while the value's type is still known, so the list needs no
union and no methods on the values. This works for operations on one value. Don't wrap
`equals` or `compare` this way: they need two values of the same type, and items of the
list no longer say what type they hold.

## Deriving Instances

Nothing is ambient (PEP-052): a type gets an instance only when you ask for
one: with `@derive` on a type you own, with `derived<TC<T>>()` for a type you
don't ([below](#external-types)), or by writing an `@impl` instance by hand.
There is no "the compiler noticed a typeclass operation on a `Point` and
synthesized an instance from its fields" behavior — that would mean a type's
behavior depended on which files happen to import which typeclasses, which is
exactly the non-local, order-dependent resolution typesugar is designed to
avoid.

> **Deprecated: `summon` deriving in place.** When no instance is in scope,
> `summon<TC<T>>()` and `= implicit()` still derive one from the type's
> structure at the call site, a new copy at every call, and warn with
> [TS9009](/errors/TS9009). A later release makes them find instances only;
> declare the instance once with `@derive` or `derived<TC<T>>()` instead.

### `@derive` (Required)

`@derive` generates an instance for every typeclass you list:

```typescript
import { Eq, Ord } from "@typesugar/derive";
import { summon } from "typesugar";

/** @derive(Eq, Ord) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}

summon<Eq<Point>>().equals(new Point(1, 2), new Point(1, 2)); // true
```

## Generic Instances {#generic-instances}

An instance can be written once for every `Set<A>`. It is a function with the tag. Its parameters are the instances that it needs:

```typescript
/** @impl */
export function showSet<A>(S: Show<A>): Show<Set<A>> {
  return { show: (set) => `{${[...set].map((x) => S.show(x)).join(", ")}}` };
}
```

typesugar then builds the one a type needs, at any depth. `@typesugar/std` has them for arrays, tuples, `Set`, `Map`, `Record` and the readonly forms, so a type with such fields derives with nothing to declare or import:

```typescript
/** @derive(Eq) */
interface Money {
  cents: number;
}

/** @derive(Eq) */
interface Order {
  lines: Map<string, Set<Money>>; // eqMap(eqString, eqSet(Money.Eq))
}
```

The output keeps each instance that is built in a variable, and fills it on first use: `(eqSet_Money ??= eqSet(Money.Eq)).equals(…)`. A file builds each one once.

`summon`, `= implicit()`, an instance's method and the fields of a derived `Eq` or `Clone`, and of sql's `Read`, `Write` and `Codec`, use them. An operator doesn't yet, and nor do the fields of other derives.

**What can be one.** Each parameter is a typeclass applied to one of the function's own type parameters, the return type is written, and each type parameter is part of the type that it makes an instance for. One that asks for a value, such as `eqBy<A>(key: (a: A) => string)`, can't: typesugar can only pass instances. A tag on a function that can't work is an error, [TS9012](/errors/TS9012), which says why. A generic instance can always be called by hand, `showSet(showNumber)`.

**For several types.** A typeclass can be applied to more than one type, and so can its generic instance. The first type is what it is found by, so it has to mention every type parameter:

```typescript
/** @typeclass */
interface Lookup<M, K, V> {
  get(m: M, key: K): V | undefined;
}

/** @impl */
export function mapLookup<K, V>(): Lookup<Map<K, V>, K, V> {
  return { get: (m, key) => m.get(key) };
}
```

The first type finds the instance, and TypeScript checks the others at the call. If an instance makes an `A[]` from a `Set<A>`, a `Set<number>` gives a `number[]` or a `readonly number[]`, but no `string[]`. Where several instances are for the first type, the one that can give what the call needs is used: one that makes a `Map` isn't used for a list. If only the types in their functions differ, as for a `Promise<A>` and a `Promise<A[]>`, that is TS9052, and you pass the one you mean.

`summon` has no call for TypeScript to check, so write the instance's own types there: `summon<Convert<Set<number>, number[]>>()`, not `readonly number[]`. A type parameter inside an object type without a name can't be compared: for an instance that makes a `{ run(): A }`, `summon` finds nothing. A type that is worked out from the first, such as `keyof R`, is taken as you write it.

**For every type under a bound.** `Parser<S, …>` for each `S` that extends `ZodType`, whichever of Zod's classes it is:

```typescript
/** @typeclass */
interface Parser<S, A> {
  parse(schema: S, value: unknown): A;
}

/** @impl */
export function zodParser<S extends ZodType>(): Parser<S, output<S>> {
  return { parse: (schema, value) => schema.parse(value) };
}
```

`@typesugar/validate` has [one like it](./validate.md#schemas) for the schemas of every library.

The bound has to say something. `S` alone and `S extends {}` would fit nearly every type, so they are TS9012. So is a bound with `null` or `undefined` in it, such as `S extends string | null`. A value of type `any` or `never` meets no bound.

An instance for a bound covers its types, as `Eq<string>` covers `"a"`. So one for the type itself comes before it, and a narrower bound comes before a wider one. A bound can also be narrower than the type of another instance: for a `UserId`, which is a string, `S extends UserId` comes before `Eq<string>`.

A bound is met by what a type has, as everywhere in TypeScript, not by its class. If `class NotFound extends HttpError {}` adds no members, an instance for `S extends NotFound` also serves an `HttpError`. A private member or a brand keeps others out. TypeScript is laxer in two places where typesugar isn't: a branded string doesn't meet `S extends object`, and a plain `number` doesn't meet an enum.

Another instance can't ask for one of several types yet: `K` of a `Map<K, V>` can need an `Eq<K>`, but not a `Lookup<…>`.

**What is missing is shown at the end of the chain**, and only that needs an instance:

```
error TS9001: No instance found for `Eq<Map<string, Set<Money>>>`
  = note: Eq<Map<string, Set<Money>>> uses eqMap, which needs Eq<Set<Money>>
  = note: Eq<Set<Money>> uses eqSet, which needs Eq<Money>
  = note: Eq<Money> — no instance in scope
```

**Generic types of your own** can't have a derived instance yet: `@derive(Eq)` on `Box<T>` is [TS9106](/errors/TS9106). Write a generic instance for it.

## Which Instance Is Used {#which-instance}

`summon`, `= implicit()`, an instance's method (`a.equals(b)`) and the fields of a derived `Eq` or `Clone` choose by one rule. For a method it also holds [between typeclasses](./extension-methods.md#two-typeclasses-with-a-method-of-one-name) that both have one of that name.

1. **The best match for the type.** One for the type itself comes before one for a wider type. A more specific one comes before a more general one. With several types, `Convert<A, B>`, one is better if it is at least as good for every type and better for one.
2. **Then the nearest**: one in the file, one that the file imports by name (a default import too), one that comes with another import, and last those of the package that declares the typeclass. A type's own `Money.Eq` is as near as the name `Money` is. If `Money` is declared in a function, `Money.Eq` is used only where that name can be read.
3. **Two that are equal in both are an error**, [TS9052](/errors/TS9052), which names them.

The one that wins is final. If it needs another instance that is missing, that is an error, and the next one isn't tried.

**The best match**: an exact instance comes before a generic one.

```typescript
/** @impl */ const eqTags: Eq<Set<string>> = {
  equals: (a, b) => a.size === b.size,
  notEquals: (a, b) => a.size !== b.size,
};

summon<Eq<Set<string>>>(); // eqTags
summon<Eq<Set<number>>>(); // eqSet(eqNumber)
```

It does so from anywhere: an exact `Eq<Set<string>>` that comes with an import made for something else beats a generic one in the file. As you may not know that it is there, [TS9053](/errors/TS9053) warns.

**A wider type**: an instance for a primitive also serves an enum, a literal or a brand of it, if the typeclass only takes values and never returns one, as `Eq`, `Ord`, `Hash`, `Show` and `Debug` do.

```typescript
type Size = "s" | "m";
enum Level {
  Low,
  High,
}
/** @impl */ const eqLevel: Eq<Level> = {
  equals: (a, b) => a === b,
  notEquals: (a, b) => a !== b,
};

summon<Eq<Set<Size>>>(); // eqSet(eqString)
summon<Eq<Level>>(); // eqLevel
```

**The nearest**: your own instance comes before the package's.

```typescript
/** @impl */ const caseless: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};

summon<Eq<string>>(); // caseless
summon<Eq<string[]>>(); // eqArray(caseless)
```

**Why this order?** How an import is written shouldn't replace an instance that somebody wrote for exactly this type. Otherwise importing `eqSet` by name, to call it by hand, would replace `eqTags`. The typeclass's own package comes last because its instances are defaults, and yours override them.

### Getting the Instance You Want {#choosing-an-instance}

| To                                       | Do this                                                       |
| ---------------------------------------- | ------------------------------------------------------------- |
| Settle it for one type                   | Declare the instance for that type in the file                |
| Choose between two that are equally good | Import one of them by name                                    |
| Keep one from being used                 | Leave off the tag                                             |
| Decide for one use only                  | Call the instance, or pass it to the `= implicit()` parameter |

To settle it for one type, build the instance from the one that you want. `caseless` has no tag here, so only `eqNames` uses it:

```typescript
const caseless: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};
/** @impl */ const eqNames: Eq<Set<string>> = eqSet(caseless);

summon<Eq<Set<string>>>(); // eqNames
summon<Eq<string>>(); // eqString
```

To decide for one use only:

```typescript
/** @impl */ const byName: Eq<Item> = {
  equals: (a, b) => a.name === b.name,
  notEquals: (a, b) => a.name !== b.name,
};
const byPrice: Eq<Item> = {
  equals: (a, b) => a.price === b.price,
  notEquals: (a, b) => a.price !== b.price,
};
function same<A>(a: A, b: A, E: Eq<A> = implicit()): boolean {
  return E.equals(a, b);
}

same(tea, coffee); // same(tea, coffee, byName)
same(tea, coffee, byPrice); // same(tea, coffee, byPrice)
```

### Three Limits

- **A generic instance in the file loses to an exact one that comes with an import.** TS9053 warns, and declaring the exact one in the file settles it.
- **Generic code chooses before it knows the type.** In a function with an `Eq<A>` parameter, two `A`s are compared with that parameter, even if the file has an instance for the type that a caller passes.
- **An operator on primitives stays native.** `a === b` on two strings compares them as JavaScript does, whatever `Eq<string>` the file has. An `Eq<string>` is itself written with `===`, and would call itself.

## Instances for Types You Don't Own {#external-types}

A type from a library, such as `Feature` from `@types/geojson`, can't carry
`@derive`, but its instances can live in a module of your own, exported like
any other value. Declare them once, in one file, and import that file where
you use them; `summon`, `= implicit()` and method syntax all find them there.

`derived<TC<T>>()` derives an instance from the type's structure: the same
code `@derive(TC)` generates for a type you own, emitted once, where you
write it. Or write the instance by hand.

```typescript
// geo-instances.ts
import type { Feature } from "geojson";
import type { Clone, Eq } from "@typesugar/std";
import { derived } from "typesugar";

// Derived from Feature's structure, as @derive(Clone) would derive it:
export const cloneFeature = derived<Clone<Feature>>();

// Written by hand:
/** @impl */
export const eqFeature: Eq<Feature> = {
  equals: (a, b) => a.id === b.id,
  notEquals: (a, b) => a.id !== b.id,
};
```

```typescript
// use.ts
import type { Feature } from "geojson";
import type { Clone } from "@typesugar/std";
import { summon, implicit } from "typesugar";
import "@typesugar/std/syntax/clone"; // f.clone()
import "./geo-instances"; // or: import { cloneFeature } from "./geo-instances";

declare const f: Feature;
function dup<A>(a: A, C: Clone<A> = implicit()): A {
  return C.clone(a);
}

summon<Clone<Feature>>(); // → cloneFeature (the import is added if needed)
dup(f); // → dup(f, cloneFeature)
f.clone(); // → cloneFeature.clone(f)
```

`export const cloneFeature = derived<Clone<Feature>>();` compiles to the
derivation, in place of the call (shortened):

```typescript
export const cloneFeature = (() => {
  function cloneGeometry(a: Feature["geometry"]): Feature["geometry"] {
    switch (a.type) {
      case "Point":
        return {
          ...a,
          coordinates: a.coordinates.slice(),
          ...(a.bbox && { bbox: a.bbox.slice() as typeof a.bbox }),
        };
      // ... a case per geometry type; a GeometryCollection's geometries.map(cloneGeometry)
    }
  }
  return {
    clone(a: Feature): Feature {
      return {
        ...a,
        geometry: cloneGeometry(a.geometry),
        properties: a.properties && { ...a.properties },
        ...(a.bbox && { bbox: a.bbox.slice() as typeof a.bbox }),
      };
    },
  };
})();
```

- **The const is the instance.** You don't write an `@impl` tag: the initializer
  says what the instance is, and the output and the `.d.ts` get the tag. If you
  add one, it must agree with that ([TS9012](/errors/TS9012)).
- **Field instances come from scope.** A field whose type has an instance
  where `derived` is written goes through it, so a hand-written
  `Clone<GeoJsonProperties>` (say, a deep copy) declared above
  `cloneFeature` is used for `properties`, and a `derived<Clone<Geometry>>()`
  for `geometry`. A field with no instance that can't be derived is an error at
  the `derived` line that names the field and its type
  ([TS9107](/errors/TS9107)): `derived<Eq<Feature>>()` needs an `Eq` for
  `Geometry` and one for `GeoJsonProperties` in scope.
- **Every typeclass `@derive` supports**: `Eq`, `Ord`, `Clone`, `Debug`,
  `Hash`, `Default`, `Json`, `TypeGuard`, `Show`, `Semigroup`, `Monoid`.
- **Concrete types only.** `derived<Clone<Feature<Point>>>()` is one instance
  for `Feature<Point>` (and not for `Feature`); a type with free type
  parameters, `derived<Clone<Feature<G>>>()`, is not supported yet
  ([TS9011](/errors/TS9011)).
- **A top-level `const` only** ([TS9010](/errors/TS9010)), so that there is a
  declaration for other files to find.
- **One instance per type and file.** Two that are equally near are an error where
  one is needed ([TS9052](/errors/TS9052)).
- **The published `.d.ts`** types the const as its instance type, with no
  import of `typesugar` (only of the typeclass's type, here from
  `@typesugar/std`). TypeScript writes an inferred type out in full, so for a
  generic with defaults the declaration spells out the defaults:
  `Clone<Feature<Geometry, GeoJsonProperties>>`, the same type. To publish it
  as written, annotate the const and leave out the type argument:
  `export const cloneFeature: Clone<Feature> = derived();`.
- The `Clone` that `typesugar` exports is both the `@derive` marker (a value)
  and `@typesugar/std`'s `Clone` typeclass (a type alias of it), so
  `Clone<Feature>` works with either import.
- `@derive(Clone)` on a local alias (`export type MyFeature = Feature`)
  generates `MyFeature.Clone`, and files that import the alias's module find
  it as the `Clone<Feature>` (the alias is the same type). `derived` says what
  it is more plainly, and needs no alias.
- `summon<Clone<Feature>>()` with nothing in scope still derives a copy in
  place at that call, with a [TS9009](/errors/TS9009) warning that suggests
  the `derived` declaration; that fallback will be removed.

## Extension Methods

Typeclass methods are available as extension methods (`a.equals(b)` instead of
`Point.Eq.equals(a, b)`) — but, like operators, method syntax is import-scoped
(PEP-052): it activates only in files that import the typeclass's
`@syntax-methods` marker, or that declare the typeclass themselves. A file that
imports an instance by name also gets its methods, for the instance's own type
([Typeclass Extensions](./extension-methods.md#typeclass-extensions)). std ships
the markers for every typeclass it defines:

```typescript
import { Eq } from "typesugar";
import "@typesugar/std/syntax/eq"; // activates .equals() / .notEquals()

/** @derive(Eq) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}

new Point(1, 2).equals(new Point(1, 2)); // true
```

Without the `@typesugar/std/syntax/eq` import, `.equals()` stays a plain
(missing) method call — sugar is never ambient. The louder operator form
(`@typesugar/std/syntax/eq/ops`, enabling `===` and `==`) implies the method form (tier
3 ⊇ tier 2). See [Operator Syntax](#operator-syntax) below.

Method syntax works on literals too: `(7).show()` and `"a".show()` use the `Show<number>` and
`Show<string>` instances. `extend(value).method(args)` is the explicit spelling of the same call;
it must be called in one expression (`const e = extend(p)` is an error, since it compiles to a
direct call on the instance and there is no wrapper value to store). See
[When to use `extend()`](./extension-methods.md#when-to-use-extend).

## Zero-Cost Specialization

Specialization is an always-on compiler optimization (PEP-053) — there is no
macro or annotation to request it. Any `@impl` instance's method bodies are
extracted from its own source, so a generic function called with a known
instance gets that instance's dictionary eliminated and its methods inlined
directly, automatically:

```typescript
/** @impl Numeric<Point> */
const numericPoint: Numeric<Point> = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }),
  mul: (a, b) => ({ x: a.x * b.x, y: a.y * b.y }),
};

function double<A>(a: A, N: Numeric<A>): A {
  return N.add(a, a);
}

double(p, numericPoint);

// Calls a copy of double at the top of the module, without the dictionary:
// function __typesugar___double_Point_0__(a: Point): Point {
//   return { x: a.x + a.x, y: a.y + a.y };
// }
```

Both the instance name (`numericPoint`) and companion-path access
(`Point.Numeric`) specialize.
If the transformer can't prove the inlining is sound (e.g. the function passes
the instance on to another function), it falls back to dictionary passing — always
correct, just not zero-cost. `typesugar expand` and a hint in the editor say why
([TS9602](/errors/TS9602)). Opt a call out entirely with `// @no-specialize`. See the
[Specialization Guide](/guides/specialize) for details.

## Common Typeclasses

### Eq

Equality comparison.

```typescript
/** @typeclass */
interface Eq<A> {
  equals(a: A, b: A): boolean;
}
```

### Ord

Ordering.

```typescript
/** @typeclass */
interface Ord<A> extends Eq<A> {
  compare(a: A, b: A): -1 | 0 | 1;
}
```

### Semigroup

Associative combination.

```typescript
/** @typeclass */
interface Semigroup<A> {
  combine(a: A, b: A): A;
}

/** @impl Semigroup<string> */
const SemigroupString: Semigroup<string> = {
  combine: (a, b) => a + b,
};
```

### Monoid

Semigroup with identity.

```typescript
/** @typeclass */
interface Monoid<A> extends Semigroup<A> {
  empty(): A;
}

/** @impl Monoid<string> */
const MonoidString: Monoid<string> = {
  combine: (a, b) => a + b,
  empty: () => "",
};
```

### Functor

Mappable containers (uses HKT — see [Higher-Kinded Types](#higher-kinded-types) above).

```typescript
/** @typeclass */
interface Functor<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}
```

The `F<A>` syntax is rewritten to `Kind<F, A>` by the transformer. In raw `tsc` (without the transformer), use `Kind<F, A>` directly.

## Operator Syntax {#operator-syntax}

Typeclass methods can be mapped to operators using `@op` annotations. When you
write `a + b` and `a` has an instance of a typeclass with `@op +`, the
transformer rewrites it to a method call — **but only in files that activated
that typeclass's operator syntax** (PEP-052): either by declaring the
typeclass themselves ("you don't import what you define" — the examples
below are self-activating for exactly this reason), or by importing its
`@syntax-operators <TC>` marker (e.g. `@typesugar/std/syntax/eq/ops` for
std's `Eq`). Files that don't activate a typeclass's operator syntax keep
`+`/`===`/etc. as the native, unrewritten operator.

### Defining Operator Mappings

Use JSDoc `@op` annotations on method signatures:

```typescript
/** @typeclass */
interface Numeric<A> {
  /** @op + */ add(a: A, b: A): A;
  /** @op - */ sub(a: A, b: A): A;
  /** @op * */ mul(a: A, b: A): A;
  /** @op / */ div(a: A, b: A): A;
}

/** @typeclass */
interface Eq<A> {
  /**
   * @op ===
   * @op ==
   */
  equals(a: A, b: A): boolean;
  /**
   * @op !==
   * @op !=
   */
  notEquals(a: A, b: A): boolean;
}

/** @typeclass */
interface Ord<A> {
  /** @op < */ lt(a: A, b: A): boolean;
  /** @op <= */ lte(a: A, b: A): boolean;
  /** @op > */ gt(a: A, b: A): boolean;
  /** @op >= */ gte(a: A, b: A): boolean;
}
```

A method may carry several `@op` tags, one per operator, when the operators are
equivalent spellings of the same operation: the `Eq` above (like std's) maps both
`===` and `==` to `equals`, and both `!==` and `!=` to `notEquals`. Each tag maps
its operator to the method. A comparison with `null` or `undefined` is never
rewritten, and `Object.is(a, b)` (a call, not an operator) always compares
references.

### Shipping a Marker Module

A library that wants its users to opt in with one import ships a marker module:
an exported declaration carrying the JSDoc tag that names the typeclass, and a
declaration, import or re-export of that typeclass so the name resolves there.

```typescript
// my-lib/syntax/vec-ops.ts
/** @syntax-operators VecOps */
export const __syntax_operators_VecOps = true;
export type { VecOps } from "../typeclasses";
```

Put the tag on a declaration such as that `const`, not on the `export … from`
statement: `.d.ts` bundlers drop comments on export statements, so the
published marker would activate nothing. The transformer warns about a tag on
an `export … from` statement.

The tag's name is resolved in the marker module, so a user's own typeclass that
is also called `VecOps` is not activated by it. A tag whose name resolves to
nothing activates nothing, with a warning.

### Using Operators

Once you have a typeclass with `@op` annotations and an instance for your type, standard operators rewrite in any file that activates the typeclass's operator syntax: a file that declares the typeclass (as below, in the same file as the declarations above), or one that imports its `@syntax-operators` marker module, e.g. `import "@typesugar/std/syntax/numeric/ops";` for std's `Numeric`. Anywhere else the operator stays native JavaScript and the transformer warns ([TS9804](../errors/TS9804.md)) with the import to add.

```typescript
// Same file as the typeclass declarations above, so their operators are active.
interface Point {
  x: number;
  y: number;
}

/** @impl Numeric<Point> */
const numericPoint: Numeric<Point> = {
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y }),
  sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y }),
  mul: (a, b) => ({ x: a.x * b.x, y: a.y * b.y }),
  div: (a, b) => ({ x: a.x / b.x, y: a.y / b.y }),
};
// Access via: Point.Numeric

const p1: Point = { x: 1, y: 2 };
const p2: Point = { x: 3, y: 4 };

// Written as:
const p3 = p1 + p2;

// Compiles to (the instance method is inlined):
const p3 = { x: p1.x + p2.x, y: p1.y + p2.y };
```

<details>
<summary><strong>Try it: std's Eq/Ord operator syntax (PEP-052 import-scoped activation)</strong></summary>

<PlaygroundEmbed
  code="import &quot;@typesugar/std/syntax/eq/ops&quot;;
import &quot;@typesugar/std/syntax/ord/ops&quot;;
import type { Eq, Ord } from &quot;@typesugar/std/typeclasses&quot;;
class Point {
  constructor(public x: number, public y: number) {}
}
function distSq(p: Point): number {
  return p.x * p.x + p.y * p.y;
}
/** @impl Eq&lt;Point&gt; */
const eqPoint: Eq&lt;Point&gt; = {
  equals: (a, b) =&gt; a.x === b.x && a.y === b.y,
  notEquals: (a, b) =&gt; !(a.x === b.x && a.y === b.y),
};
/** @impl Ord&lt;Point&gt; */
const ordPoint: Ord&lt;Point&gt; = {
  ...eqPoint,
  compare: (a, b) =&gt; (distSq(a) &lt; distSq(b) ? -1 : distSq(a) &gt; distSq(b) ? 1 : 0),
  lessThan: (a, b) =&gt; distSq(a) &lt; distSq(b),
  lessThanOrEqual: (a, b) =&gt; distSq(a) &lt;= distSq(b),
  greaterThan: (a, b) =&gt; distSq(a) &gt; distSq(b),
  greaterThanOrEqual: (a, b) =&gt; distSq(a) &gt;= distSq(b),
};
const near1 = new Point(1, 2);
const near2 = new Point(1, 2);
const far = new Point(3, 4);
console.log(&quot;near1 === near2:&quot;, near1 === near2);
console.log(&quot;near1 === far:&quot;, near1 === far);
console.log(&quot;near1 &lt; far:&quot;, near1 &lt; far);"
  mode=".ts"
  height="500px"
  title="Eq/Ord operator syntax"
/>

The `@typesugar/std/syntax/eq/ops` and `.../ord/ops` imports are exactly the
markers from [Extension Methods](#extension-methods) above, at the operator
tier — this is the same import-scoped activation mechanism, just louder.
Without them, `===` and `<` stay native.

</details>

### Supported Operators

| Operator | Description           |
| -------- | --------------------- |
| `+`      | Addition              |
| `-`      | Subtraction           |
| `*`      | Multiplication        |
| `/`      | Division              |
| `%`      | Modulo                |
| `**`     | Exponentiation        |
| `===`    | Strict equality       |
| `!==`    | Strict inequality     |
| `==`     | Loose equality        |
| `!=`     | Loose inequality      |
| `<`      | Less than             |
| `<=`     | Less than or equal    |
| `>`      | Greater than          |
| `>=`     | Greater than or equal |
| `&`      | Bitwise AND           |
| `\|`     | Bitwise OR            |
| `^`      | Bitwise XOR           |
| `<<`     | Left shift            |
| `>>`     | Right shift           |

### Ambiguity Resolution

If multiple typeclasses define the same operator (e.g., `Semigroup` and `Numeric` both use `+`), the compiler reports an ambiguity error when both instances exist for a type. Choose one by:

1. Only defining an instance for one typeclass
2. Using explicit method calls instead of operators

## Higher-Kinded Types

Typeclasses like Functor and Monad abstract over type constructors — `Option`, `Array`, `Either<string>`, etc. TypeScript doesn't natively support higher-kinded types, but typesugar makes them feel native.

Here's the full workflow — define a typeclass, implement it, use it generically:

```typescript
type Option<A> = A | null;
type Either<E, A> = { _tag: "Left"; error: E } | { _tag: "Right"; value: A };

/** @typeclass */
interface Functor<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}

/** @impl Functor<Option> */
const optionFunctor = {
  map: (fa, f) => (fa === null ? null : f(fa)),
};

/** @impl Functor<Either<string>> */
const eitherStringFunctor = {
  map: (fa, f) => (fa._tag === "Left" ? fa : { _tag: "Right", value: f(fa.value) }),
};

function lift<F, A, B>(F: Functor<F>, f: (a: A) => B): (fa: F<A>) => F<B> {
  return (fa) => F.map(fa, f);
}
```

No `Kind`, no `OptionF`, no `TypeFunction`, no `_`. Compare to Scala 3:

```scala
given Functor[Option] with
  extension [A](fa: Option[A]) def map[B](f: A => B): Option[B] = fa.map(f)
```

Equally concise.

### How It Works

The transformer handles the encoding behind the scenes via two mechanisms:

1. **`F<A>` rewriting (Tier 0)** — In typeclass bodies and generic functions, `F<A>` where `F` is a type parameter is rewritten to `Kind<F, A>` before type-checking. This is a pure AST operation — no TypeChecker needed.

2. **Implicit resolution in `@impl` (Tier 1)** — `@impl Functor<Option>` sees that `Option` is a generic type with one parameter, generates the HKT encoding internally, and makes the constant the instance. No `OptionF` or `@hkt` annotation needed. An unannotated instance `satisfies` Functor's members with `Option<A>` in place of `Kind<F, A>`: that types the parameters of its methods (and `this` in an object-literal method), a missing or misspelled member is an error at the instance (`typesugar check`, `build` and the editor all report it), and the instance keeps its own type, extra members included.

### Partial Application

For multi-parameter types, fix all parameters except the last:

```typescript
/** @impl Functor<Either<string>> */
const eitherStringFunctor = {
  map: (fa, f) => (fa._tag === "Left" ? fa : { _tag: "Right", value: f(fa.value) }),
};

/** @impl Functor<Either<number>> */
const eitherNumberFunctor = {
  map: (fa, f) => (fa._tag === "Left" ? fa : { _tag: "Right", value: f(fa.value) }),
};
```

`Either<string>` fixes `E = string` and varies `A` — this is the Scala convention (last parameter is the "hole").

### Typeclasses That Extend Yours

If other typeclasses extend a typeclass of yours, let it extend `HigherKinded<F>`. It has no methods, and instances need nothing for it. TypeScript reads `F` from it when a function that asks for your `Functor<F>` is given an instance of a `Monad<F>`:

```typescript
import type { HigherKinded } from "@typesugar/type-system";

interface Functor<F> extends HigherKinded<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}

interface Monad<F> extends Functor<F> {
  pure<A>(a: A): F<A>;
  flatMap<A, B>(fa: F<A>, f: (a: A) => F<B>): F<B>;
}
```

The typeclasses of `@typesugar/fp` extend it.

In a function that is generic in `F`, leave `F` without a bound, or write `F extends TypeFunction`. With a type-level function as the bound (`F extends ArrayF`), TypeScript 5.9 and 6.0 report TS2589.

### When You Need More Control

For types you don't own or edge cases where implicit resolution can't work, typesugar offers explicit tiers:

**Tier 2: `@hkt` on type definitions** — generates a companion type function:

```typescript
/** @hkt */
type Option<A> = A | null;
// Generates: interface OptionF extends TypeFunction { _: Option<this["__kind__"]> }
```

**Tier 3: `@hkt` with `_` marker** — for types you don't own:

```typescript
import type { _ } from "@typesugar/type-system";

/** @hkt */
type ArrayF = Array<_>;
// Generates: interface ArrayF extends TypeFunction { _: Array<this["__kind__"]> }
```

**Manual `TypeFunction`** — the escape hatch for full control:

```typescript
import type { Kind, TypeFunction } from "@typesugar/type-system";

interface ArrayF extends TypeFunction {
  _: Array<this["__kind__"]>;
}
```

Most users never need anything beyond Tier 0/1. The explicit tiers exist for library authors and edge cases.

### Summoning HKT Instances

```typescript
summon<Functor<Option>>().map(null, (x: number) => x); // null
```

`summon<Functor<Array>>()` needs an `Array` instance in scope like any other;
without one it is a TS9001 compile error. Declare it the same way:

```typescript
/** @impl Functor<Array> */
const arrayFunctor = {
  map: (fa, f) => fa.map(f),
};

summon<Functor<Array>>().map([1, 2, 3], (x) => x * 2); // [2, 4, 6]
```

Because `Array` is a global, no `Array.Functor` companion is generated; refer to
the instance as `arrayFunctor`. (An `@impl` for a type declared in another file
or package never gets a companion, so it isn't warned about: an `Array.Functor`
written anywhere is a TypeScript error where it is written.)

## Migrating from `TypeFunction` to `@impl`

If you have existing code using manual `TypeFunction` interfaces:

**Before (manual boilerplate):**

```typescript
import { Kind, type TypeFunction } from "@typesugar/type-system";

interface OptionF extends TypeFunction {
  readonly __kind__: unknown;
  readonly _: Option<this["__kind__"]>;
}

/** @impl Functor<OptionF> */
const optionFunctor: Functor<OptionF> = {
  map: (fa, f) => (fa === null ? null : f(fa)),
};
```

**After (zero boilerplate):**

```typescript
/** @impl Functor<Option> */
const optionFunctor = {
  map: (fa, f) => (fa === null ? null : f(fa)),
};
```

The migration is straightforward:

1. Remove the `*F` interface (`OptionF`, `EitherF`, etc.)
2. Change `@impl Functor<OptionF>` to `@impl Functor<Option>`
3. Remove the explicit type annotation — the macro infers it
4. Remove unused `Kind` and `TypeFunction` imports

Existing `TypeFunction` interfaces still work — this is backwards compatible. Migrate at your own pace.

## Which Types an Instance Serves

[Which Instance Is Used](#which-instance) says how typesugar chooses between the instances that serve a type.

An instance declared for the value's own type wins, wherever it is declared: for a `Point` value, an imported `Eq<Point>`
beats a local `Eq<Vec>` whose `Vec` has the same fields. The same holds for type arguments: for a `Box<Point>`, an imported
`Eq<Box<Point>>` beats a local `Eq<Box<Vec>>`.

A type with no instance of its own is served by one for a type with exactly the same fields, all the way down, whatever the
types are called. A class is served only by its own. [Which instance a field uses](./derive.md#which-instance-a-field-uses) has the details, which are the same here.

Any other instance could leave part of the value out, so using it is [TS9001](../errors/TS9001.md), and a note names it:

```typescript
import type { Eq } from "typesugar";
import "@typesugar/std/syntax/eq/ops";

interface Note {
  text: string;
}
interface Memo {
  text: string;
  by?: string;
}
/** @impl Eq<Note> */
const eqNote: Eq<Note> = {
  equals: (a, b) => a.text === b.text,
  notEquals: (a, b) => a.text !== b.text,
};

const same = (a: Memo, b: Memo) => a === b;
// error: TS9001 — `eqNote` is for Note, which has no `by`
```

The same goes for `memo1.equals(memo2)` and `extend(memo1).equals(memo2)`. `summon` and `= implicit()` first try to derive the instance in place,
as they do with none in scope. Derive `Eq` for `Memo`, write an instance for it,
or call `eqNote.equals(a, b)` yourself.

Three kinds of value are served although their type has no instance of its own or of the same fields, because the instance reads all of them.
They can also be inside another type: an `Eq<{ size: number }>` serves `{ size: Size }` when `Size` is an enum.

| Value                                                    | Served by                                                                         |
| -------------------------------------------------------- | --------------------------------------------------------------------------------- |
| An object literal, `memo === { text: "a" }`              | An instance for a type whose other fields are all optional, such as an `Eq<Memo>` |
| An operand, or the `x` of `x.m()`, narrowed from a union | The instance for the union                                                        |
| An enum, or a primitive with an optional brand           | The primitive's instance                                                          |

A `Show<number>` serves a numeric enum, but a `Show<Color>` doesn't serve a `number`,
which can be one that `Color` doesn't have. A value of an enum type, or one of its
members (`Color.Green.show()`), uses the enum's own instance (`@impl
Show<Color>`) when one is in scope, wherever it is declared, and the
primitive's only when the enum has none. `@impl` on an enum generates no
`Color.Show` companion, and says nothing about it: the enum's object is your
data, and a merged companion would overwrite a member of the same name
(`Op.Eq` beside `@impl Eq<Op>`) and show up in `Object.values(Status)`. Use the
instance by its own name (`showColor`), or let resolution find it. Operators on
enum values stay the native ones (`c === Color.Green`).

## Coherence

typesugar doesn't report two instances for one type where they are declared. Only a use that can't choose is an error,
[TS9052](../errors/TS9052.md): both match the type equally well and are equally near ([the rule](#which-instance)).

```typescript
/** @impl */
const showNumber: Show<number> = { show: (n) => String(n) };
/** @impl */
const showHex: Show<number> = { show: (n) => `0x${n.toString(16)}` };

summon<Show<number>>(); // error: TS9052 — Two instances fit Show<number> equally well
```

Tag only the default one. The other can still be called, or passed to an `= implicit()` parameter.

## Comparison to Other Systems

| Feature           | typesugar            | Scala 3  | Haskell  | Rust     |
| ----------------- | -------------------- | -------- | -------- | -------- |
| Zero-cost         | Yes (via specialize) | Partial  | No       | Yes      |
| HKT               | Yes                  | Yes      | Yes      | No       |
| Orphan instances  | Allowed              | Allowed  | Allowed  | No       |
| Coherence         | Ambiguity at use     | Optional | Enforced | Enforced |
| Extension methods | Yes                  | Yes      | No       | Yes      |

## Best Practices

### Do

- Define typeclasses in shared packages
- Use `= implicit()` for cleaner call sites
- Trust auto-specialization for hot paths — it's always on
- Derive instances where possible

### Don't

- Tag two instances for one type in one file
- Use typeclasses for simple runtime polymorphism
- Forget to export instances from your package
