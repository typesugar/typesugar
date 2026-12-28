# Derive

The `/** @derive(...) */` tag auto-generates typeclass instances from your type's structure — structural equality, cloning, serialization, and more, all with zero boilerplate.

::: tip Try in Playground
**[Open in Playground →](https://typesugar.org/playground#code=eJxljk0OgjAQhe9ziskmQMQNGyO4cOEBXLsYEZlAYtuS6WBi4t1tW0TFLJrMy_d%2B0mjQLDlcSFJWkNdBuEONxNJMliqwtbThsYZeFCNb%2BgaB2FqVMmxDaSwuCWNh6I8RBPnRb5lAi6Yjz6g8W2vjZsT%2FLIHZMKLLxBx6%2ByIAhPRpPmVqMzHpP%2BQhPJALYnN3ZhbVG5pxNPR%2B9t54hTv4VrDm6S8TzugD7JFF6g%3D%3D)** to see derive in action.
:::

## What `@derive` Does

`@derive` takes a list of typeclass names and generates instances for your type. The generated instances are attached to the type's companion and resolved from scope, so they work with `summon()`, operator overloading, and generic functions — just like hand-written instances.

```typescript
import { summon, Eq, Clone, Debug, Json } from "typesugar";
import "@typesugar/std/syntax/eq/ops"; // activates === !== == != for Eq instances

/** @derive(Eq, Clone, Debug, Json) */
class User {
  constructor(
    public id: number,
    public name: string,
    public email: string
  ) {}
}

// Operator overloading: === uses structural equality
const u1 = new User(1, "Alice", "alice@example.com");
const u2 = new User(1, "Alice", "alice@example.com");
u1 === u2; // true (compiles to User.Eq.equals(u1, u2))

// summon() retrieves the generated instance
const eq = summon<Eq<User>>();
eq.equals(u1, u2); // true

// Direct instance methods
const cloned = summon<Clone<User>>().clone(u1);
const debug = summon<Debug<User>>().debug(u1);
// "User { id: 1, name: \"Alice\", email: \"alice@example.com\" }"
```

### Imports and Activation

- `summon` and `implicit`, and the markers `Eq`, `Ord`, `Clone`, `Debug`, `Hash`, `Default`, `Json` and `TypeGuard` come from `typesugar`.
- The markers `Show`, `Semigroup` and `Monoid` also come from `typesugar`; `Destructure` comes from `@typesugar/std`.
- The marker must be imported: `/** @derive(Show) */` applies only to a name the file imports or declares: otherwise it is ignored (with a warning, if the file imports anything else from typesugar), so another tool's `@derive` tag is never taken for typesugar's. A type-only import is enough (`import type { Show } from "typesugar"`), and `typesugar check` and the editor don't report an import only a tag uses as unused.
- Each marker is also its typeclass as a type, so one import serves `@derive(Clone)` and `summon<Clone<Point>>()`: every marker above is `@typesugar/std`'s typeclass of that name. Importing the typeclass from `@typesugar/std` (or `@typesugar/derive`) works the same way.
- A derive picks its derivation by the typeclass its name resolves to, not by the name. `@derive(Eq)` derives std's `Eq` whether the file imports it from `typesugar`, `@typesugar/std` or a barrel of its own, or renames it (`import type { Eq as Equal }` and `@derive(Equal)` give the companion `Point.Equal`). A typeclass of your own called `Eq` is a different typeclass: std's derivation doesn't apply to it, and `@derive` reports that no derivation is registered for it. A library registers one for its own typeclass with `registerGenericDerivation({ module: "<its package>", name: "Eq" }, strategy)`.
- Operator and method sugar is import-scoped (PEP-052). Without the activation import, `u1 === u2` (and `u1 == u2`) stays reference equality and `u1 < u2` is a plain JavaScript comparison, and the transformer warns ([TS9804](../errors/TS9804.md)) with the import to add:

| Sugar                      | Activation import                               |
| -------------------------- | ----------------------------------------------- |
| `===`, `!==`, `==`, `!=`   | `import "@typesugar/std/syntax/eq/ops";`        |
| `<`, `>`, `<=`, `>=` (Ord) | `import "@typesugar/std/syntax/ord/ops";`       |
| `a + b` (Semigroup)        | `import "@typesugar/std/syntax/semigroup/ops";` |

`summon<...>()` and the companion (`User.Eq.equals(a, b)`) need no activation import.

Because the markers are types too, plain `tsc` types `summon<Clone<User>>()` as a `Clone<User>`, so `summon<Clone<User>>().clone(u1)` is a `User` and `===` on it is the derived `Eq` with no annotation.

### In Other Files and Packages

The instances go wherever the type goes. A file that imports `User` (from another file of the
project, or from a published library's `.d.ts`) gets `u1 === u2`, `summon<Eq<User>>()`,
`= implicit()` and method syntax through `User.Eq`, with the same activation imports. In a
library's `.d.ts`, each companion carries the tag that says what it is. The tag names the
typeclass through the package that declares it (or the file, for a typeclass of your own project),
because declaration emit drops an import that only a comment uses:

```typescript
export declare namespace User {
  /** @impl import("@typesugar/std").Eq<User> */
  const Eq: { equals(a: User, b: User): boolean; notEquals(a: User, b: User): boolean };
}
```

Build the library's declarations with typesugar (see [Authoring Libraries](./authoring-libraries.md)),
so the `.d.ts` has the companions at all. An instance from a `.d.ts` has no method bodies to
inline, so a generic call that takes it keeps dictionary passing ([TS9602](../errors/TS9602.md)).

## Supported Typeclasses

### Eq — Structural Equality

Compares all fields for equality. Enables `===`, `!==`, `==` and `!=` operator
overloading. Comparisons with `null`/`undefined` (`p == null`) stay native; for
reference identity in a file with the activation import, use `Object.is(p1, p2)`,
which is a call and is never rewritten.

```typescript
import { summon, Eq } from "typesugar";
import "@typesugar/std/syntax/eq/ops"; // activates === !== == != for Eq types

/** @derive(Eq) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}

const p1 = new Point(1, 2);
const p2 = new Point(1, 2);

// Operator overloading — compiles to Point.Eq.equals(p1, p2)
p1 === p2; // true

// Or use summon
summon<Eq<Point>>().equals(p1, p2); // true
```

### Ord — Ordering

Lexicographic comparison of fields. Enables `<`, `>`, `<=`, `>=` operator overloading.

```typescript
import { Eq, Ord } from "typesugar";
import "@typesugar/std/syntax/ord/ops"; // activates < <= > >= for Ord types

/** @derive(Eq, Ord) */
class Version {
  constructor(
    public major: number,
    public minor: number
  ) {}
}

const v1 = new Version(1, 0);
const v2 = new Version(2, 0);

summon<Ord<Version>>().compare(v1, v2); // -1 (less than)
v1 < v2; // true (operator overloading)
```

`Ord` compares fields in the order they are written. `Omit`, `Pick` and `{ [K in keyof User]: … }` have those of `User`, and `Record` that of its keys, if they are an enum or a union with a name (`type Axis = "y" | "x"`). `Record<"y" | "x", number>` and `Record<keyof User, number>` have no order, because TypeScript doesn't keep that of a union without a name, so `Ord` refuses them: name the keys, or declare the fields in an interface. The type of `{ ...defaults, priority: 1 }` starts with the fields of `defaults`.

`undefined` (or an absent field) comes first, then `null`, then the values. An array field is compared element by element, and then by length: `[9]` is less than `[10]`, and `[1]` less than `[1, 2]`.

### Clone — Field-Wise Copy

Like Rust's `#[derive(Clone)]`: each field is cloned through its own `Clone`, so mutating the clone never changes the original.

| Field type                                       | How it is copied                                                                                                      |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Primitives, literals, enums                      | As is                                                                                                                 |
| Arrays, readonly arrays, tuples                  | Element by element (`xs.slice()`, `xs.map((e) => ...)`), unless an instance for the array is in scope                 |
| `Date`, `Map`, `Set`, `RegExp`, typed arrays     | Into a new one (a `Map`'s keys are kept, what else it holds is copied by these rules)                                 |
| A type with a `Clone` instance in scope          | Through that instance (`Address.Clone.clone(a.address)`, or your `@impl`)                                             |
| Any other object type, or a discriminated union  | Structurally, by these same rules, inlined (a union per variant)                                                      |
| `any`, `unknown`, `object`, type parameters      | By reference: there is no type to clone by. A `Clone<any>`/`Clone<unknown>` instance in scope is used if there is one |
| A class with no `Clone` instance                 | By reference, with a warning: give it `@derive(Clone)` or an `@impl Clone<...>`                                       |
| A `Promise`, or another type of TypeScript's lib | By reference, with a warning                                                                                          |
| A function                                       | An error, [TS9106](/errors/TS9106), unless its type has a `Clone`                                                     |

The copy starts as a spread of the original and then sets the fields that need cloning, so an optional field that is absent stays absent, and properties the type doesn't declare are kept (by reference). A class's clone is an instance of the same class: it is created with the original's prototype (`Object.create(Object.getPrototypeOf(a))`) and its own fields are copied onto it, so methods, getters, `instanceof` and a subclass's overrides all work on the copy, and no constructor runs.

```typescript
import type { Clone } from "typesugar";
/** @derive(Clone) */
export interface Shape {
  id: number;
  points: number[][];
  bbox?: [number, number, number, number];
}
// Shape.Clone compiles to:
// { clone(a: Shape): Shape { return {
//   ...a,
//   points: a.points.map(e => e.slice()),
//   ...(a.bbox && { bbox: a.bbox.slice() as typeof a.bbox }),
// }; } }
```

A discriminated union becomes a `switch` on its discriminant, and a type that contains itself (a tree, or GeoJSON's `GeometryCollection` inside `Geometry`) becomes a local helper that calls itself; derivation itself never loops. A _value_ that contains itself (a cycle such as `node.parent.child === node`) is cloned until the stack overflows, as any field-wise clone would be; give such a type a hand-written `Clone`.

```typescript
/** @derive(Clone) */
class Config {
  constructor(
    public host: string,
    public port: number
  ) {}
}

const c1 = new Config("localhost", 3000);
const c2 = summon<Clone<Config>>().clone(c1);
c2 instanceof Config; // true
// Config.Clone compiles to:
// { clone(a: Config): Config { return Object.assign(Object.create(Object.getPrototypeOf(a)), a); } }
```

Some classes can't be copied field by field, and `@derive(Clone)` on them is an error ([TS9106](/errors/TS9106)) that says why: a class with a `#private` member (field, method or accessor, or an `accessor` field), whose copy, made outside the class, could not have it; and a class that extends `Error`, whose state lives in internal slots. A type with `Map`, `Date` or another built-in underneath is [refused by every derive](#types-a-derive-refuses). Write their `Clone` by hand with `/** @impl Clone<T> */`.

### Debug — Developer-Facing String Representation

Produces `TypeName { field: value }` format. Separate from Show (Debug is for developers, Show is for user-facing display — like Rust's `Debug` vs `Display`).

```typescript
/** @derive(Debug) */
class User {
  constructor(
    public id: number,
    public name: string
  ) {}
}

summon<Debug<User>>().debug(new User(1, "Alice"));
// "User { id: 1, name: \"Alice\" }"
```

Fields are printed as JSON. A `Set` is printed as an array of its elements and a `Map` as an array of its `[key, value]` pairs.

### Hash — Hash Code Generation

Produces a consistent integer hash from all fields. Enables use in `HashSet` and `HashMap`. Don't store the hashes: they can change between versions of typesugar.

```typescript
/** @derive(Hash) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}

summon<Hash<Point>>().hash(new Point(1, 2)); // consistent number
```

### Default — Zero-Value Construction

Generates a factory that returns a value with zero-values for each field type (`0` for numbers, `""` for strings, `false` for booleans). Only works on product types — sum types have no single obvious default variant.

```typescript
/** @derive(Default) */
class Options {
  constructor(
    public enabled: boolean,
    public count: number,
    public name: string
  ) {}
}

summon<Default<Options>>().default();
// { enabled: false, count: 0, name: "" } — a plain object, not an Options instance
```

### Json — Serialization and Deserialization

`toJson` produces a plain object. `fromJson` takes an already-parsed object (use `JSON.parse` on a string first), checks that every required field is present and has its type, down to the elements of an array and the fields of a nested object, and throws otherwise (`Missing required field id`, `Field name must be string`). Optional fields may be absent. It returns a plain object, not a class instance.

```typescript
/** @derive(Json) */
class User {
  constructor(
    public id: number,
    public name: string
  ) {}
}

const json = summon<Json<User>>().toJson(new User(1, "Alice"));
// { id: 1, name: "Alice" }

const user = summon<Json<User>>().fromJson({ id: 1, name: "Alice" });
// { id: 1, name: "Alice" }

summon<Json<User>>().fromJson({}); // throws: Missing required field id
```

JSON has no form for a `Set`, a `Map` or a `Date`, so the derive converts them, wherever in the type they are:

| Type        | `toJson` gives                                             | `fromJson` takes                                |
| ----------- | ---------------------------------------------------------- | ----------------------------------------------- |
| `Set<T>`    | an array of its elements                                   | that array                                      |
| `Map<K, V>` | an array of `[key, value]` pairs                           | those pairs                                     |
| `Date`      | the `Date`, which `JSON.stringify` writes as an ISO string | a string that `Date.parse` accepts, or a `Date` |

```typescript
/** @derive(Json) */
interface Post {
  id: number;
  tags: Set<string>;
  votes: Map<string, number>;
}

const text = JSON.stringify(
  summon<Json<Post>>().toJson({ id: 1, tags: new Set(["a"]), votes: new Map([["x", 2]]) })
);
// {"id":1,"tags":["a"],"votes":[["x",2]]}

summon<Json<Post>>().fromJson(JSON.parse(text)).tags.has("a"); // true
summon<Json<Post>>().fromJson({ id: 1, tags: {}, votes: [] });
// throws: Field tags must be Set<string>, written as an array
```

`fromJson` checks a value for the type TypeScript has for the field, as [`is<T>()`](/guides/validate) does, except where JSON differs. A field that is always a function isn't in the JSON, so it isn't missed. A type with a `toJSON` of its own, or a field read by a `Json` instance of its own, is taken as it comes. The other built-ins that JSON can't hold, such as a `RegExp`, an `Error` or a `Uint8Array`, aren't converted, so `fromJson` throws for them; `NaN` and `Infinity`, which JSON writes as `null`, are read back as an error too. Nor is a `Date` in a union with `string` converted: `string | Date` is read back as the string. `Pick<Set<string>, "has">` is an object with a `has` function, not a `Set`. In an array, tuple, `Set` or `Map` that is converted, JSON's `null` is read as `undefined` if the type has `undefined` and not `null`.

`fromJson` has to know what to read back, so `@derive(Json)` is an error ([TS9106](/errors/TS9106)) where the JSON doesn't say:

- a `Set`, `Map` or `Date` in a union of object types, such as `Set<string> | string[]`, unless a required field has a literal of its own in each member (`{ ok: true; tags: Set<string> } | { ok: false; error: string }` is fine)
- a class or interface that extends `Set`, `Map` or `Date`, and a class that extends `Array` with one of them in it; one with a `toJSON` of its own is left alone
- one of these, or an array with one in it, that has other fields: `Set<string> & { label: string }` (a brand is fine)
- a tuple of varying length, or index signatures of different types, with one of them in it
- a type with a number index and a `length`, whose value may be an array: `{ [i: number]: Date; length: number }`
- a type that grows without end, such as `interface Grow<T> { tags: Set<string>; next?: Grow<T[]> }`

### Show — User-Facing Display

Human-readable string representation, as opposed to Debug's developer-focused format.

```typescript
import { summon, Show } from "typesugar";

/** @derive(Show) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}

summon<Show<Point>>().show(new Point(1, 2)); // "Point(x = 1, y = 2)"
```

### TypeGuard — Runtime Type Checking

Generates an `is` method that validates an `unknown` value has the correct shape.

```typescript
/** @derive(TypeGuard) */
class User {
  constructor(
    public id: number,
    public name: string
  ) {}
}

function handle(data: unknown) {
  if (summon<TypeGuard<User>>().is(data)) {
    console.log(data.name); // data is typed as User
  }
}
```

It checks the value for the type TypeScript has for each field, as [`is<T>()`](/guides/validate) does: the elements of an array, `Set` or `Map`, the fields of a nested object, and those of a union's member. An alias counts as what it stands for. For a field declared as a function, it checks that the value is one, not what it takes or returns.

A `TypeGuard` in scope for the type of a field, or of a value inside one, is used for that value. Written by hand, its `is` has to say what it narrows to:

```typescript
/** @impl */
const shortString: TypeGuard<string> = {
  is: (value): value is string => typeof value === "string" && value.length < 100,
};
```

A type that can't be checked, such as a `unique symbol`, or `interface Grow<T> { next?: Grow<T[]> }`, which has no end, is an error ([TS9106](/errors/TS9106)).

### Semigroup — Associative Combination

Combines two values of the same type.

```typescript
/** @derive(Semigroup) */
class Stats {
  constructor(
    public count: number,
    public total: number
  ) {}
}

summon<Semigroup<Stats>>().combine(new Stats(1, 10), new Stats(2, 20)); // { count: 3, total: 30 }
```

### Monoid — Semigroup with Identity

Extends Semigroup with an `empty` value. `@derive(Monoid)` also gives the type a `Semigroup` instance.

```typescript
/** @derive(Monoid) */
class Stats {
  constructor(
    public count: number,
    public total: number
  ) {}
}

summon<Monoid<Stats>>().empty(); // { count: 0, total: 0 }
```

### Destructure — Extractor Patterns

On an interface or a discriminated union (not a class), `@derive(Destructure)` generates a
constructor function per extractor and its `Destructure` instance, so patterns can name
the type or its variants: `case Point(x, y)`, `.case(Circle(r))`. The patterns compile to
field reads and discriminant checks. See
[Pattern Matching: Custom Extractors](./pattern-matching.md#custom-extractors).
The derive comes with `@typesugar/std` (installed with `typesugar`), and like the others it is
imported from there (`import type { Destructure } from "@typesugar/std"`); a project that
installs only `@typesugar/transformer` needs `@typesugar/std` as well, or `Destructure` is an
unknown derive.

```typescript
import type { Destructure } from "@typesugar/std";
/** @derive(Destructure) */
export type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };

match(s)
  .case(Circle(r))
  .then(r * r)
  .case(Rect(w, h))
  .then(w * h);
Circle(2); // { kind: "circle", r: 2 }
```

### Not Derivable

- **Functor** (and other typeclasses over type constructors) has no derivation: `@derive(Functor)` is a compile error, `Unknown derive: 'Functor'`. Write the instance by hand with `/** @impl Functor<Box> */`.
- **Builder** is not a derive. A builder accumulates partial state before producing a value, which doesn't map to a typeclass method signature.

## Product Types vs Sum Types

**Product types** (classes, interfaces with fields) derive by operating on each field:

```typescript
/** @derive(Eq, Clone, Debug) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}
```

**Sum types** (discriminated unions) derive by switching on the field that tells the members apart:

```typescript
/** @derive(Eq, Debug, Json) */
type Shape = { tag: "circle"; radius: number } | { tag: "rect"; width: number; height: number };
```

That field can have any name. It must be required in every member, with a string-literal type and a different value in each; if several qualify, the first one the first member declares is used. If none does, the derive is an error ([TS9103](../errors/TS9103.md)) that says why. So is one for a union with `null` or `undefined` as a member. Without `strictNullChecks`, the derive sees a `null` that the union, or an alias it names, is written with. It doesn't see one that comes from `Exclude`, `Api["item"]` or `typeof x`, and that instance fails on `null`. A member can itself be a union, whose members then count one by one: write an instance for a member, not for the inner union.

Two members with the same value are an error too, even if another field tells them apart. `Json`, `TypeGuard` and `Show` accept such members: `Show` reads only the tag, and the other two take a value that has the fields of one of them. `Clone` checks the union it is derived for, but not one inside a field.

The generated Eq checks the tag first, then compares variant-specific fields. Ord puts the members in the order they are written: `Low | High` makes every `Low` less than every `High`. A union that TypeScript computes, such as `Exclude<Level, High>`, has no written order, so `Ord` refuses it: write the union out. Debug formats each variant. `Default`, `Semigroup` and `Monoid` can't be derived for a sum type: there is no obvious default variant, and no obvious way to combine two different ones.

### Which Instance a Field Uses

**A primitive, an array or a tuple** uses the instance in scope for its type, in every derive. Without one, the derive writes the code itself, `a.name === b.name`. A literal, an enum or a brand counts as a primitive.

**An optional field** uses the instance for the type as it is written: `a?: Money` the `Eq<Money>`, not an `Eq<Money | undefined>`.

```typescript
import type { Eq } from "typesugar";

/** @impl */
const caseless: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};

/** @derive(Eq) */
interface User {
  name: string; // caseless.equals(a.name, b.name)
  aliases: string[]; // caseless for each element
  age: number; // a.age === b.age
}
```

- **The instance needs a tag**, `/** @impl */`, or `derived<…>()`. An annotation alone isn't enough here.
- **The best match wins**: an `Eq<Sku>` before an `Eq<string>` for a brand `Sku`, and an `Eq<string[]>` before an `Eq<string>` for each element. Only a typeclass that never returns the value, such as `Eq`, `Ord`, `Hash`, `Show` or `Debug`, can use a `string` instance for a `Sku`.
- **Then the nearest wins**: one in the file, one that it imports by name, one that comes with another import ([TS9053](/errors/TS9053) names it), and last the typeclass's own package. Two that are equally near are an error, [TS9052](/errors/TS9052).
- **An element** is looked up where a field of its type is. `Json`, `Debug`, `Ord`, `Hash` and `Show` don't use an instance for an object, so they don't use one for the elements of a `Money[]` either.
- **`Json` changes what is stored.** With a `Json<string>` of your own in scope, a derived `Json` writes its strings with it.
- **`Eq` and `Hash` have to agree.** With `caseless` and no matching `Hash<string>`, deriving both gives [TS9109](/errors/TS9109).
- **Declare the instance above the type** if the file uses the derived instance while it loads. [Below it](#an-instance-below-the-type), the use throws.

<!-- remove-in 0.7.0: the next paragraph -->

typesugar 0.5 ignored these instances. [TS9054](/errors/TS9054) names each type whose derived code changes.

**For a field of any other type**, `Eq`, `Clone`, `Semigroup` and `Monoid` use the own derive of the field's type, above or below in the file, or an instance in scope for that type. (`Ord`, `Hash` and `Show` look none up: such a field is an error, TS9106.) Failing that, they take an instance for a type with exactly the same fields, all the way down. It doesn't matter what the types are called or how they are written: an `Eq<User>` with a field `address: Address` also serves `{ address: { street: string } }`, `Readonly<User>` and an interface that extends `User` and adds nothing. An index signature counts as a field. An enum for a `number`, or one member for a union, is [read in full too](./typeclasses.md#which-types-an-instance-serves), also further down. Any other instance could ignore part of the value, so it isn't used:

```typescript
import type { Eq } from "typesugar";
/** @derive(Eq) */
interface Note {
  text: string;
}
interface Memo {
  text: string;
  by?: string;
}

/** @derive(Eq) */
// error: TS9106 — `Note.Eq` is for Note, which has no `by`
interface Doc {
  memo: Memo;
}
```

Derive `Eq` for `Memo`, or write one. The same rule picks the instance for a member of a union, but a member with none is read field by field.

Methods and classes count too:

- **A method**, or a field that holds a function, is the same when it takes and returns the same types: `() => void` and `(e?: Event) => void` are two. A generic or overloaded function, a constructor, or a function with properties is the same only where both types get it from one declaration. One gap is left: a function of a generic isn't compared, only the type arguments are. If `Form<T>` has `errors(): Partial<Record<keyof T, string>>`, an `Eq<Form<Note | Memo>>` serves a `Form<Memo>` too, and can leave out what `errors()` says about `by`.
- **A class** is itself only, also inside another type: it is served by an instance for that class, and not by one for another class with the same fields. A type made from one, such as `Readonly<Point>`, is served by an instance for any type that has every member from the same classes, such as `Point` itself or a class that extends `Point` and adds nothing.

`Clone` looks up its fields in the same way, and [copies those that have no instance](#clone-—-field-wise-copy). `summon`, `= implicit()`, operators and method syntax follow [the same rule](./typeclasses.md#which-types-an-instance-serves).

### An Instance Below the Type

The derived code reads the instance when it is called. Called while the file loads, before the instance is declared, it throws `Cannot access 'caseless' before initialization`:

```typescript
import type { Eq } from "typesugar";

/** @derive(Eq) */
interface User {
  name: string;
}
const same = User.Eq.equals({ name: "a" }, { name: "A" }); // runs while the file loads

/** @impl */
const caseless: Eq<string> = {
  equals: (a, b) => a.toLowerCase() === b.toLowerCase(),
  notEquals: (a, b) => a.toLowerCase() !== b.toLowerCase(),
};
```

Declare `caseless` above the type.

## Types a Derive Refuses

An instance derived for one of the typeclasses above covers the whole value (`Clone` has rules of its own, in its section). When the generated code can't read or compare part of it, the derive is an error that names the part:

| Part of the type                                          | Refused by                                                                                                                                                                          |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A `#private` field of a class                             | Every derive                                                                                                                                                                        |
| A field keyed by a `unique symbol` that the file can name | `Json`, `Default`, `Semigroup` and `Monoid`                                                                                                                                         |
| A field keyed by any other `unique symbol`                | Every derive                                                                                                                                                                        |
| An index signature                                        | Every derive except `Default`, whose value has only the named fields, and `TypeGuard` when it allows `unknown` or `any`                                                             |
| A field that holds a function                             | `Ord` and `Hash`; `Eq`, `Semigroup` and `Monoid` unless the function's type has an instance; and `Default` unless the field is optional or an array ([TS9101](../errors/TS9101.md)) |
| A built-in underneath, as in `extends Set<string>`        | Every derive                                                                                                                                                                        |
| The value itself, when it is a function with fields       | Every derive except `Show`, `Debug` and `Json`                                                                                                                                      |

What a `Set`, a `Map`, an array or a `Date` holds is only reached through its methods, so a derive can't read it from `interface Tags extends Set<string> {}` or `Set<string> & { label: string }`. Make it a field: `interface Tags { items: Set<string> }`. An `Error` isn't one of these: it has no methods in TypeScript's lib.

`Show`, `Debug` and `Json` leave a field that is always a function out of their output. `Show` refuses one that can also be something else (`onClose?: () => void`), and `Debug` prints it as `undefined`.

A file can name a symbol that it declares or imports as a `const`, and the well-known ones such as `Symbol.toStringTag`. A key declared in a `.d.ts`, such as Immer's `immerable`, counts when a class gives the field a value (`[immerable] = true`). If the constant has a name that the generated code uses itself, such as `a` or `value`, the error says to rename it.

A brand is accepted, because it holds nothing: a symbol-keyed field with one possible value (`readonly [brand]: "UserId"`, or an object of such values, `readonly [brand]: { readonly UserId: true }`), also an optional one when its key is a `declare const` in your own source. In a union, the rule applies only where the derive reads the members' fields.

Write the instance by hand for such a type, with `/** @impl Eq<T> */`, and leave out the part that doesn't matter.

## Operator Overloading

When you derive a typeclass that has operator mappings, the operators work in any file that has the activation import (`@typesugar/std/syntax/eq/ops`, `.../ord/ops`; see [Imports and Activation](#imports-and-activation)):

| Typeclass | Operators                      |
| --------- | ------------------------------ |
| Eq        | `===`, `!==`, `==`, `!=`       |
| Ord       | `<`, `>`, `<=`, `>=`           |
| Hash      | (used by `HashSet`, `HashMap`) |

```typescript
import { Eq, Ord } from "typesugar";
import "@typesugar/std/syntax/eq/ops";
import "@typesugar/std/syntax/ord/ops";

/** @derive(Eq, Ord) */
class Score {
  constructor(public value: number) {}
}

const a = new Score(10);
const b = new Score(20);

a === b; // false — structural equality
a < b; // true — lexicographic comparison
```

The typesugar transformer rewrites these operators to use the derived typeclass instances at compile time — no runtime dictionary lookups.

## Using `summon()` to Get Instances

Every derived typeclass instance is attached to the type's companion and resolved from scope (PEP-052 — there is no global instance registry). Use `summon()` to retrieve it:

```typescript
/** @derive(Eq, Clone, Debug) */
class Point {
  constructor(
    public x: number,
    public y: number
  ) {}
}

// Access via companion objects — instances live on the type
Point.Eq.equals(p1, p2);
Point.Clone.clone(p1);
Point.Debug.debug(p1);

// Or via summon()
summon<Eq<Point>>().equals(p1, p2);
```

In a generic function, use `implicit()` as the parameter default. `summon<Eq<A>>()` can't work there, because `A` is a type parameter with no instance of its own (it is a TS9001 error):

```typescript
import { implicit } from "typesugar";
import type { Eq } from "@typesugar/std";

// implicit() fills E at each call site from the caller's concrete A
function deduplicate<A>(items: A[], E: Eq<A> = implicit()): A[] {
  return items.filter((item, i) => items.findIndex((other) => E.equals(item, other)) === i);
}
```

## Combining Derives

List multiple typeclasses — order doesn't matter, dependencies are resolved automatically:

```typescript
/** @derive(Eq, Ord, Clone, Debug, Hash, Json) */
class Product {
  constructor(
    public id: string,
    public name: string,
    public price: number
  ) {}
}
```

## Nested Types

Derives handle nested types. Eq compares nested fields structurally:

```typescript
/** @derive(Eq, Clone) */
class Address {
  constructor(
    public city: string,
    public zip: string
  ) {}
}

/** @derive(Eq, Clone) */
class Person {
  constructor(
    public name: string,
    public address: Address
  ) {}
}

const p1 = new Person("Alice", new Address("NYC", "10001"));
const p2 = summon<Clone<Person>>().clone(p1);
summon<Eq<Person>>().equals(p1, p2); // true
p2.address === p1.address; // false — the Address is cloned through Address.Clone
```

## Types You Don't Own: `derived<TC<T>>()` {#types-you-dont-own}

`@derive` goes on a declaration, so it can't be used on a type from a library (`Feature` from `@types/geojson`). `derived<TC<T>>()` runs the same derivation for such a type, once, in a module of your own; the `const` it initializes is the instance, which `summon`, `= implicit()` and method syntax find in every file that imports the module:

```typescript
// geo-instances.ts
import type { Feature, Point } from "geojson";
import type { Clone, Eq } from "@typesugar/std";
import { derived } from "typesugar";

export const cloneFeature = derived<Clone<Feature>>(); // what @derive(Clone) would generate
export const eqPoint = derived<Eq<Point>>();
```

It supports every typeclass in the table above, and field instances come from scope where it is written. A built-in type from TypeScript's lib (`Array<number>`, `ReadonlyArray<T>`, `Map<K, V>`, `Set<T>`, `Date`, `Promise<T>`: an interface or class the lib declares, including through an alias such as `type Nums = number[]`) is not derived: its properties are methods and internals, not fields, so `derived<Eq<Array<number>>>()` is [TS9106](/errors/TS9106). The lib's utility types are different: `Readonly<Point>`, `Partial<Point>`, `Required<Point>`, `Pick<Point, "x">`, `Omit<Point, "y">` and `Record<"a" | "b", number>` are ordinary object types, and `derived<Eq<Readonly<Point>>>()` derives from their fields; over a built-in (`Readonly<Map<K, V>>`, `Partial<Date>`) they are built-ins too, and TS9106. What counts is the type the utility maps, by symbol: your own `interface AppError extends Error` is not a built-in, and neither is `Readonly<AppError>`, though some of its fields are declared by the lib. Fields of those types are handled inside a derived instance; for the built-in itself, use a library's instance (`@typesugar/std` has them, and instance constructors such as `eqArray(eqNumber)`) or write one with `@impl`. The output and the `.d.ts` have an `@impl` tag on the constant, so you don't write one. A tag that you do write must name the same type ([TS9012](/errors/TS9012)), compared as types: an alias agrees, and so does a qualified name such as `geo.Point` from `import * as geo`. See [Instances for types you don't own](./typeclasses.md#external-types) for the details: the `.d.ts`, generic types, and the errors.

`summon<Clone<Feature>>()` with no instance in scope still derives one in place, a new copy at each call, with a [TS9009](/errors/TS9009) warning. That fallback is deprecated; declare the instance with `@derive` or `derived` instead.

## Generic Types

`@derive` doesn't support generic types yet: on a `Box<T>` it is [TS9106](/errors/TS9106), whether or not a field uses `T`. Declare an instance for each type that you use, `export const eqBoxNumber = derived<Eq<Box<number>>>();`, or write it by hand. Without one, `summon<Eq<Box<number>>>()` is TS9001, and so is `a === b` in a file that activates Eq's operators, if `Box` has a `@derive(Eq)`: the type asks for `Eq`, so the comparison isn't silently left as reference equality. In a generic function, `derived<Eq<Box<T>>>()` with the function's own `T` is [TS9011](/errors/TS9011).

## Types in a Function

A type declared in a function can derive too, with the same operators and `summon`. TypeScript allows no namespace there, so an interface or an alias gets a constant, `const Local = { Eq: { … } }`, and a class gets static members.

## Types in a Namespace

A type in a namespace gets its companion there, so outside `Shop` the instance is `Shop.Item.Eq`:

```typescript
export namespace Shop {
  /** @derive(Eq) */
  export interface Item {
    price: number;
  }
}

/** @derive(Eq) */
export interface Cart {
  items: Set<Shop.Item>; // compared with Shop.Item.Eq
}
```

`summon`, `= implicit()`, the operators and the fields of another derive find it, in this file and in others. For a method, `extend` or `= implicit()`, a file that gets a `Shop.Item` from a function doesn't have to import `Shop`. For an operator it does. A type that its namespace doesn't export has no name outside it, and nothing outside it can use its instance: the error says what to export.

`import Item = Shop.Item;` gives the type and its companion a shorter name. Inside `Shop`, `Item` is the companion, so don't give a constant or function of the file the same name.

## Default Exports

A derived type can be the default export of its file, and has its companion where it is imported:

```typescript
/** @derive(Eq) */
export default interface Money {
  cents: number;
}
```

```typescript
import Money from "./money.js";

Money.Eq.equals({ cents: 1 }, { cents: 1 }); // true
```

`export default Money;` on a line of its own does the same, and so does `export = Money` in CommonJS. In the output, the default export is a statement of its own, `export { Money as default };`, because TypeScript doesn't merge a namespace with a declaration that is the default export.

## Values Made from a Derived One

The macros run before a companion or a constructor has a type: give what you make from one a type before you use an operator or an extension on it:

```typescript
import type { Destructure, Semigroup } from "@typesugar/std";
import "@typesugar/std/syntax/semigroup/ops";

/** @derive(Semigroup, Destructure) */
interface Point {
  x: number;
}

const a: Point = Point(1);
const b: Point = Point(2);
a + b; // { x: 3 }

Point(1) + Point(2); // an error, which says to write the two lines above
```

`typesugar check` and `build` report such a use, because it would throw or give a wrong value:

| Without a type on the value                                         | Why it is an error                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------ |
| `Point(1) < Point(2)`, `Point(1).norm()`                            | The operator or the extension stays as written         |
| `pick(Size(1)) === pick(Size(2))`, where `pick` has overloads       | It gets the instance of the first overload's type      |
| `a === points.find((p) => p.x > 5)`, where `points` is `[Point(1)]` | The operator has no test for the value that is missing |

TypeScript takes a variable of a union type as the variant that was last assigned to it. So after `const shape: Shape = Circle("circle", 1)`, where only `Shape` derives `Eq`, `shape.equals(other)` is an error (TS2339). Write `extend(shape).equals(other)`, or `shape === other` with the operators.

Some uses aren't found yet, so give these values a type too:

- an operator on a name that a comprehension or a `match` arm gives such a value: `x === a` after `x << Promise.resolve(Point(1))`
- arrays of two types for one `= implicit()` parameter: `isSame([a], [pick(Size(2))])`
- a derived field whose type is taken from such a value: `interface Box { size: typeof x }` after `const x = pick(Size(1))`
- a `match` on such a value that leaves out a variant, which throws at that variant
- with `check --strict`, or with TypeScript 7.1: an argument of another type than the call's instance is for, `has(links, Point(1))`, where `has` is in the same file and `links` is a graph of numbers

The editor doesn't report an operator that stays as written, and has a warning for an extension that does.

The companion is a value with the name of the type. Another value of that name beside it (`const Point = 1`, an imported `Point`) is an error. It also hides one from further out: with a derived `Map`, `new Map()` in that file is an error, and `new globalThis.Map()` is the global one.

## See Expanded Code

To see what `@derive` generates:

```bash
npx typesugar expand src/models.ts
```

It prints the statements that changed. `--full` prints the whole file.

## Performance

Derived instances are generated at compile time with optimal code:

- No reflection overhead
- No runtime dictionary lookups (operator overloading is inlined)
- Direct property access
- Zero-cost specialization erases the typeclass abstraction entirely

## Migration from an Older Version

If you're upgrading from an older version of typesugar:

| Old Pattern                                               | New Pattern                                                                            |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `@derive(Eq)` generating standalone `pointEq()` functions | `@derive(Eq)` generates companion instances — use `Point.Eq.equals(a, b)` or `a === b` |
| `@deriving(Show, Eq)`                                     | `/** @derive(Show, Eq) */` — same behavior                                             |
| `pointEq(a, b)` standalone function                       | `Point.Eq.equals(a, b)` or operator overloading `a === b`                              |
| `clonePoint(p)` standalone function                       | `Point.Clone.clone(p)`                                                                 |
| `debugPoint(p)` standalone function                       | `Point.Debug.debug(p)`                                                                 |
| `import { eqPoint } from "./point"`                       | `import { Point } from "./point"` — instances come with the type                       |

`@deriving(...)` was removed; `typesugar fix --code TS9232` renames it ([TS9232](/errors/TS9232)).

## Best Practices

- **Use operator overloading** where available — `a === b` is clearer than `summon<Eq<Point>>().equals(a, b)`
- **Derive Eq before Ord** — Ord depends on Eq (handled automatically)
- **Use Debug for development, Show for user display, Json for serialization** — they serve different purposes
- **Keep derived types simple** — avoid circular references and non-serializable fields
- **Don't use Hash for security** — use crypto libraries for that
