# Do-Notation Comprehensions

Typesugar provides two labeled block macros for effect-based programming:

- **`seq:/yield:`** — Sequential (monadic) comprehensions with `flatMap` chains, via the `FlatMap` typeclass
- **`par:/yield:`** — Parallel (applicative) comprehensions via the `ParCombine` typeclass

Both instances are resolved from scope.

## Importing the labels

The comprehension labels are imported names (PEP-066 §6): they expand only in files that import them. Import them all, under their own names:

```typescript
import "@typesugar/std/syntax/do";
```

or one at a time, under its own name or one of your choosing:

```typescript
import { seq as step } from "@typesugar/std/syntax/do";

step: {
  x << [1, 2, 3];
}
yield: {
  x * 2;
}
```

The continuations (`yield:`, `pure:`) come with their main label. A named import beats a side-effect import of the same label, and two packages offering the same label conflict only in a file that imports both (TS9227). A renamed label works in every position the label does ([Using the Result](#using-the-result)).

The imports are removed from the compiled output, so do-notation adds no runtime dependency on `@typesugar/std`. When a comprehension calls one of std's instances (the static-style `Iterable` and `AsyncIterable` ones), the output imports that instance by name.

Without an import the labels are left as ordinary JavaScript and the compiler warns (TS9224: `'seq:' matches the letYield macro, but this file does not import it`) with a hint naming the import to add. Ordinary loop labels that happen to collide with a macro label (e.g. `par: for (...)`) are never hijacked and produce no warning.

### Instance Scoping

Instance resolution is scope-based too (no global registry): the `FlatMap`/`ParCombine` instance for a type must be declared in the file or exported by a module the file imports.

- **Std builtins** (`Array`, `Promise`, `Iterable`, `AsyncIterable`) ride the same marker — `import "@typesugar/std/syntax/do"` activates the labels AND brings their instances into scope, so the common case needs nothing extra.
- **Effect** — use `import "@typesugar/effect/syntax/do"` instead; one import activates the labels and provides the instances for `Effect` and for Effect's `Option`, `Either`, `Stream` and `STM` (it re-exports the std builtins too).
- **fp types** (`Option`, `Either`, `List`, `IO`) — any import from `@typesugar/fp` brings their instances into scope. Their values are erased (`Some(10)` is just `10` at runtime), so `seq:` over them compiles to static calls on the instance (`flatMapOption.flatMap(10, …)`), and the instance import is added for you. `par:` works too: with no `ParCombine` instance in scope, the independent binds are chained through the same instance (`flatMapEitherInstance.flatMap(Right(1), a => flatMapEitherInstance.map(Right(2), b => a + b))`). `||`/`??` fallbacks work for `Option` and `Either`, whose instances declare `orElse=`; `List` and `IO` reject them with a compile error.
- **Custom monads** — see [Custom Types](#custom-types) below.

If a comprehension's type has no instance in scope, the compiler errors (TS9225: `No FlatMap instance for 'X' is in scope`) with a hint naming the import to add.

## Quick Start

```typescript
import "@typesugar/std/syntax/do"; // the seq: and par: labels
import { Option, Some, None } from "@typesugar/fp";

// Sequential: each binding can depend on previous bindings
const sum = seq: {
  x << Some(10);
  y << Some(x * 2); // Uses x
}
yield: {
  x + y;
}
// sum: Some(30)

// Parallel: all bindings must be independent
// (fetchUser, loadConfig and fetchPosts return Promises)
const page = par: {
  user << fetchUser(id);
  config << loadConfig();
  posts << fetchPosts();
}
yield: ({ user, config, posts });
// All three run concurrently via Promise.all; page is a Promise
```

## The `seq:/yield:` Macro

### Basic Binding

The `<<` operator binds the result of a monadic expression:

```typescript
seq: {
  a << Some(10);
  b << Some(20);
  c << Some(30);
}
yield: {
  a + b + c;
}
```

This compiles to static calls on the `Option` instance (`Some(x)` erases to `x`, and the `flatMapOption` import is added for you):

```typescript
flatMapOption.flatMap(10, (a) =>
  flatMapOption.flatMap(20, (b) => flatMapOption.map(30, (c) => a + b + c))
);
```

For a type with methods, such as `Array` or `Promise`, the output uses them directly: `[1, 2].flatMap((a) => …)`, `p.then((a) => …)`.

### Dependent Bindings

Later bindings can reference earlier bindings:

```typescript
seq: {
  user << fetchUser(id);
  posts << fetchPosts(user.id); // Uses user
}
yield: ({ user, posts });
```

### Guards with `if`

Filter values with `if` statements. Guards need an empty value to filter with, so they work for `Array`, `Iterable` and `AsyncIterable` comprehensions; on any other type (Promise, Option, Effect, …) a guard is a compile error:

```typescript
seq: {
  x << [1, 2, 3, 4, 5];
  if (x % 2 === 0) {
  } // Keep only even numbers
}
yield: {
  x;
}
// Result: [2, 4]
```

A guard turns the bind before it into a `flatMap` that returns an empty array when the condition is false:

```typescript
// Compiles to:
[1, 2, 3, 4, 5].flatMap((x) => (x % 2 === 0 ? [x] : []));
```

### Fallback with `||` and `??`

Provide a fallback effect when the primary effect fails. Both operators mean the same thing here: recover from a failure (they are not a nullish check):

```typescript
// loadConfig, defaultConfig and parseValue return Promises
const value = seq: {
  config << loadConfig() || defaultConfig(); // Fallback on rejection
  value << parseValue(config);
}
yield: {
  value;
}
```

For a Promise the fallback becomes `.catch()`:

```typescript
// Compiles to:
const value = loadConfig()
  .catch((_) => defaultConfig())
  .then((config) => parseValue(config).then((value) => value));
```

Other types use the method named by `orElse=` in their instance's [`@do-methods`](#custom-method-names-do-methods) (Effect: `catchAll`; fp `Option` and `Either`: `orElse`, so `v << parse(s) ?? Some(0)` compiles to `flatMapOption.orElse(parse(s), _ => 0)`). A method-style instance with no `orElse=` gets `fa.orElse(...)`. A static-style instance with no `orElse=` (fp `List` and `IO`) does not support fallbacks: the comprehension is a compile error.

### Discard Bindings with `_`

Execute an effect for side effects without using its result:

```typescript
seq: {
  _ << log("Starting...");
  x << computation();
  _ << log("Done!");
}
yield: {
  x;
}
```

### Pure Map with `=`

Compute a pure value without unwrapping an effect:

```typescript
seq: {
  x << Some(10);
  doubled = x * 2; // Pure computation, no flatMap
  y << Some(doubled);
}
yield: {
  y;
}
// Result: Some(20)
```

Pure map steps compile to IIFEs:

```typescript
// Compiles to:
flatMapOption.flatMap(10, (x) => ((doubled) => flatMapOption.map(doubled, (y) => y))(x * 2));
```

### Implicit Yield

Omit `yield:` to return the last binding's effect directly:

```typescript
seq: {
  a << Some(10);
  b << Some(20);
}
// No yield: — compiles to flatMapOption.flatMap(10, (a) => 20), i.e. Some(20)
```

Nothing may follow the last binding in this form — a guard, pure map or `par:` group after it is a compile error asking for an explicit `yield:` block.

### Using the Result

A comprehension's value can be used in these positions. Every form works in every position: `seq:`, `par:`, a `seq:` with a leading or nested `par:` group, a `||`/`??` fallback on any bind (the first one included), and `yield: <expr>`, `yield: { <expr> }` or an implicit yield.

| Position                    | Example                                              | Value                          |
| --------------------------- | ---------------------------------------------------- | ------------------------------ |
| `const` / `let` declaration | `const r = seq: { … } yield: …` (module or function) | Bound to `r`                   |
| `return`                    | `return par: { … } yield: …`                         | Returned                       |
| Arrow body                  | `const f = () =>` then `seq: { … }` on the next line | Returned from `f`              |
| `export default`            | `export default seq: { … } yield: …`                 | The module's default export    |
| Inside an expression        | `await seq: { … } yield: …`, `f(x, seq: { … } …)`    | Used in place                  |
| Statement on its own        | `seq: { … } yield: …`                                | Discarded, with warning TS9222 |

In a `const` or `export default`, the output is the chain itself (`const r = p.then(…)`), with no temporary variable.

A comprehension on its own with a `yield:` needs braces after `if (c)`, `else`, the head of a loop or another label: `if (c) { seq: { … } yield: { … } }`. Without them the statement ends after the first block, and typesugar reports the `yield:` as an error.

"Inside an expression" covers arguments, array elements, operands, `await`, property values, template spans, JSX expressions and conditions. Two limits apply there:

- After `?` or `:` of a conditional, `seq: {` is ordinary JavaScript, so add parentheses: `ok ? (seq: { … } yield: …) : none`.
- `yield: <expr>` takes everything up to the next comma or closing bracket. To use the result as an operand, write the braces or add parentheses: `(seq: { … } yield: x).length`.

All positions except a `const` or a statement on its own are rewritten as text before TypeScript parses the file. The bundler plugins (unplugin-typesugar) and `typesugar build`, `check`, `watch` and `expand` all do this. ts-patch's `tsc` can't: it hands typesugar a program that is already parsed, where `(id) => seq: { … }` is a syntax error. With ts-patch, build code that uses these positions with `typesugar build` or a bundler plugin instead. The in-browser `@typesugar/playground` package can't either.

### Type Checking

`typesugar check` and `typesugar build` type-check the code as you wrote it, where a comprehension is not valid TypeScript. They hide exactly the errors its own syntax causes, in any position: the `seq:`/`yield:` labels (`yield` is a reserved word in strict code), each bind's `<<`, and a bound name where the expansion declares it (at its step, in later steps, in `yield:`). The editor shows none of these either: the language-service plugin checks the expanded code.

Everything else in a step is still reported, at the line you wrote: an unknown name, a wrong argument (`fetchAge(42)` for a `string` parameter), a bound name used before the step that binds it, by another binding in the same `par:` group, or outside the comprehension.

Before expansion a bound name has no type, so the code as written can't type-check an expression that uses one. `check` and `build` therefore also type-check the expansion of each comprehension, and report what it finds at the line you wrote:

```typescript
const describe = (id: number) =>
  seq: {
    user << fetchUser(id);
    age << fetchAge(user.nme); // error: Property 'nme' does not exist … Did you mean 'name'?
  }
  yield: `${user.name} is ${age}`;
```

The editor reports it too. The expansion is checked only where the code as written has bound names (the comprehensions, fluent `match()` chains, `match:` switches and `ensures:` blocks of the file, and `@impl` instances), and only what lies inside them is reported (for a `match`, also the uses of [what holds its value](./pattern-matching.md#editors-and-tools-that-read-unexpanded-source)). An error in code the macro generated is reported at the nearest code of yours around it; one in a statement the macro generated whole, with no line of yours to point at, is left out. `typesugar check --check=expanded` checks the whole expansion and reports those too, at the comprehension.

A stored comprehension has no type before expansion either. A callback you pass to it (`all.then(({ a }) => …)`) is therefore checked in the expansion, where its parameters have their types. Other uses of it, such as `const name: string = user`, are type-checked only where the whole expansion is (with `--check=expanded`, or a bundler plugin's `strict`), or in a file where a `match` binds names. An [extension](./extension-methods.md) or a method of an `@opaque` type can't be called as a method on it, which is an error: give it a type annotation (`const user: Option<User> = seq: { … }`), or call the function. A bind can take a stored comprehension (`got << all`): its instance is the one the comprehension's own first bind uses.

A bound name that is also the name of an outer declaration (a DOM global such as `name` or `top`, or a variable of yours) is checked as that declaration before expansion. The errors that come from its type there are hidden too, on the name itself or a member/call chain that starts at it (`name.trim()`).

An [operator](./operators.md) on a bound name uses the instance for the type that the bind holds. Where typesugar can't tell that type, the other operand says it. When neither is known, the operator stays JavaScript's own, with warning [TS9238](../errors/TS9238.md): state one type, as in `(b as Point) === c`.

### Object Literals in Yield

Both of these yield an object literal:

```typescript
yield: ({ name, age });
yield: {
  ({ name, age });
}
```

Inside a block, the parentheses are needed: `yield: { { name, age } }` is a nested block, not an object, and is a compile error with a hint to add the parentheses. Note that `yield: { (name, age) }` (no braces inside the parentheses) is a comma expression that yields just `age`, and the compiler does not warn about it.

## The `par:/yield:` Macro

For independent operations that can run in parallel.

### Why Use `par:` Instead of `seq:`?

1. **Parallel execution**: For Promises, `par:` emits `Promise.all([...])`, running all effects concurrently
2. **Error accumulation**: For Validation types, `par:` collects ALL errors instead of short-circuiting on the first
3. **Compile-time independence check**: The macro verifies that no binding depends on previous bindings

### Basic Applicative Combination

```typescript
par: {
  name << validateName(input.name);
  age << validateAge(input.age);
}
yield: ({ name, age });
```

For a type with no `all=` combinator (here, a hypothetical `Validation` class with `.map` and `.ap` methods), this compiles to:

```typescript
validateName(input.name)
  .map((name) => (age) => ({ name, age }))
  .ap(validateAge(input.age));
```

### Promise.all for Parallel Execution

For Promises, `par:` emits `Promise.all`:

```typescript
par: {
  user << fetchUser(id);
  config << loadConfig();
  posts << fetchPosts();
}
yield: ({ user, config, posts });
```

Compiles to:

```typescript
Promise.all([fetchUser(id), loadConfig(), fetchPosts()]).then(([user, config, posts]) => ({
  user,
  config,
  posts,
}));
```

**Parallel execution visualized:**

```
Sequential (seq:):    [--fetchUser--][--loadConfig--][--fetchPosts--] = 300ms total
Parallel (par:):      [--fetchUser--]
                      [--loadConfig--]
                      [--fetchPosts--]                                = 100ms total
```

### Error Accumulation with Validation

Unlike monadic `seq:` which stops at the first error, applicative `par:` collects all errors:

```typescript
// Using a Validation type that accumulates errors
par: {
  name << validateName(""); // Error: "name required"
  email << validateEmail("bad"); // Error: "invalid email"
  age << validateAge(-5); // Error: "age must be positive"
}
yield: ({ name, email, age });

// Result: Failure(["name required", "invalid email", "age must be positive"])
```

### Restrictions in `par:` Blocks

Since applicative context doesn't support short-circuiting:

- **No guards**: `if (cond) {}` is not allowed
- **No fallbacks**: `<< expr || alt` is not allowed

The macro reports helpful errors:

```typescript
par: {
  x << getX();
  if (x > 0) {
  } // Error: par: blocks do not support guards (if). Use seq: for monadic comprehensions with guards.
}
```

### Independence Validation

The macro catches dependencies at compile time:

```typescript
par: {
  user << fetchUser(id);
  // Error: par: bindings must be independent, but 'posts' references 'user' from a previous binding.
  // Use seq: for sequential/dependent bindings.
  posts << fetchPosts(user.id);
}
```

## Nesting: `par:` Inside `seq:`

You can nest `par:` blocks inside `seq:` for mixed sequential and parallel flows. Bindings from the inner block are in scope for the rest of the outer block. The group is joined with the type's `ParCombine` (`Promise.all`, `Effect.all`, the Array/Iterable cartesian product, or `.map().ap()`), then continued like a single bind — with `flatMap` when more bindings follow, so the result is never nested:

```typescript
seq: {
  config << loadConfig(); // Sequential: load config first
  par: {
    users << fetchUsers(config); // Parallel: fetch these together
    products << fetchProducts(config);
  }
  // users and products are in scope
}
yield: {
  ({ config, users, products });
}
```

This compiles to:

```typescript
loadConfig().then((config) =>
  Promise.all([fetchUsers(config), fetchProducts(config)]).then(([users, products]) => ({
    config,
    users,
    products,
  }))
);
```

## Supported Types

### seq: (FlatMap typeclass)

Built-in `FlatMap` instances:

| Type                       | Method Used                                                      |
| -------------------------- | ---------------------------------------------------------------- |
| `Array`, `readonly` or not | `.flatMap()` / `.map()`                                          |
| `Promise`                  | `.then()`                                                        |
| `Iterable`                 | `flatMapIterable.flatMap(fa, f)` (static; imported for you)      |
| `AsyncIterable`            | `flatMapAsyncIterable.flatMap(fa, f)` (static; imported for you) |

From other packages: `Effect` (`Effect.flatMap(fa, f)`) and Effect's `Option`, `Either`, `Stream` and `STM` (static calls on `flatMapEffectOption`, `flatMapEffectEither`, `flatMapEffectStream` and `flatMapEffectSTM`, imported for you), all via `@typesugar/effect/syntax/do`, and the `@typesugar/fp` types `Option`, `Either`, `List` and `IO` (static calls on `flatMapOption`, `flatMapEitherInstance`, `flatMapList` and `flatMapIO`, imported for you).

Iterables and async iterables have no `.flatMap` method, so the comprehension calls the std instance directly; the result is a lazy iterable. The bind has to be typed `Iterable` or `AsyncIterable`: declare a `Set`, a `Map` or a generator as one (`const tags: Iterable<string> = new Set(…)`).

### par: (ParCombine typeclass)

| Type                             | `par:` Behavior                                                                  |
| -------------------------------- | -------------------------------------------------------------------------------- |
| `Promise`                        | `Promise.all([...]).then(([a,b,c]) => expr)`                                     |
| `AsyncIterable`                  | Collect each via async iteration, then `Promise.all`                             |
| `Array`, `readonly` or not       | Cartesian product: `as.flatMap(a => bs.map(b => expr))`                          |
| `Iterable`                       | Collect to arrays, then cartesian product                                        |
| `Effect`                         | `Effect.map(Effect.all([...]), ([a,b,c]) => expr)`                               |
| fp `Option`/`Either`/`List`/`IO` | Chained through the FlatMap instance: `F.flatMap(fa, a => F.map(fb, b => expr))` |
| Other                            | `.map().ap()` on the values' own methods                                         |

The `.map().ap()` fallback only works for values that have those methods; a type without `map` is TS9225. A type with no `ParCombine` instance whose FlatMap instance is static style (the fp types, whose erased values have no methods) chains the independent binds through that instance instead. This runs the binds one after another, so it does not accumulate errors: an `Either` `par:` stops at the first `Left`.

In a `.map().ap()` chain, every bind after the first needs a type that typesugar can tell and write in your file. A generic call with a name that an enclosing block binds, and a comprehension, have none before the expansion, so the output is TS7006 under `strict`. State the type of such a bind:

```typescript
c << (Box.of(x) as Box<number>); // x is bound by the enclosing seq:
d << (<Box<number>>stored); // a name: TypeScript can't parse `<< (stored as Box<number>)`
```

### AsyncIterable with par:

For `par:` blocks, AsyncIterables are collected concurrently and combined via `Promise.all`:

```typescript
par: {
  users << streamUsers();
  events << streamEvents();
}
yield: ({ users, events });

// Compiles to: collect each async iterable, then:
// Promise.all([...]).then(([users, events]) => ({ users, events }))
```

**Note:** The result is a `Promise`, not an `AsyncIterable`. The entire stream is materialized into arrays. For element-wise streaming combination, use a zip combinator instead.

## Custom Types

Instance resolution is scope-based (PEP-052): declare a `FlatMap` instance with an `@impl` JSDoc tag on a const, and it's usable in any file that has it in scope — declared locally, or exported by a module the file imports. There is no registration call.

### FlatMap (for seq:)

Declare an `@impl FlatMap<Type>` instance for custom monadic types:

```typescript
import "@typesugar/std/syntax/do";
import type { FlatMap } from "@typesugar/std";

class Task<T> {
  constructor(public readonly run: () => Promise<T>) {}

  map<U>(f: (t: T) => U): Task<U> {
    return new Task(() => this.run().then(f));
  }

  flatMap<U>(f: (t: T) => Task<U>): Task<U> {
    return new Task(() => this.run().then((t) => f(t).run()));
  }
}

/** @impl FlatMap<Task> */
export const flatMapTask = {
  map: (ta: Task<unknown>, f: (a: unknown) => unknown) => ta.map(f),
  flatMap: (ta: Task<unknown>, f: (a: unknown) => Task<unknown>) => ta.flatMap(f),
};

// Now works with do-notation — in this file, or in any file that
// imports the module exporting flatMapTask
seq: {
  x << new Task(() => Promise.resolve(10));
  y << new Task(() => Promise.resolve(20));
}
yield: {
  x + y;
}
```

The instance can also be a non-exported local const — it's then in scope for that file only. To share it, export it and have consumers import the module (a side-effect import works: `import "./task-instances"`).

The instance is of std's `FlatMap`: import it (`import type { FlatMap } from "@typesugar/std"`) where the instance is declared, because the tag means the `FlatMap` in scope there. A tag whose `FlatMap` is not in scope is reported and the value is not an instance, and an instance of a different typeclass that is also called `FlatMap`, such as one declared in your own module, does not serve do-notation.

For a comprehension over `Task<T>`, the instance is `@impl FlatMap<Task>`, `@impl FlatMap<TaskF>` with a [type function](./typeclasses.md#higher-kinded-types) `TaskF` that makes a `Task`, a tag in the type's own namespace (`FlatMap<Option.OptionTypeLambda>` for Effect's `Option`), or a bare `/** @impl */` beside the annotation `FlatMap<_TaskTag>`. The type is compared by its declaration, so a class of your own that is called `Array` or `Promise` doesn't get the built-in type's instance: `seq:` needs one of its own, and `par:` calls its `.map` and `.ap`. Only for a tag that names no type (`interface TaskF { _tag: "Task" }`) does the name decide. Nor can a bind be compared with such a tag: one that can hold a value your instance can't handle isn't an error, as it is with `@impl FlatMap<Task>` ([TS9235](../errors/TS9235.md)). If the constant has an annotation, a tag that names an instance [has to agree with it](../errors/TS9012.md): `@impl FlatMap<Task>` does with `FlatMap<TaskF>` and `FlatMap<Task<unknown>>`, and doesn't with `FlatMap<_TaskTag>`.

#### Custom Method Names: @do-methods

By default the macros emit receiver-method calls `.flatMap(...)` / `.map(...)`. If your type uses different method names or static combinators, add a `@do-methods` JSDoc tag next to `@impl`:

```typescript
/**
 * @impl FlatMap<MyMonad>
 * @do-methods bind=chain map=transform
 */
export const flatMapMyMonad = {
  map: (ma: MyMonad<unknown>, f: (a: unknown) => unknown) => ma.transform(f),
  flatMap: (ma: MyMonad<unknown>, f: (a: unknown) => MyMonad<unknown>) => ma.chain(f),
};

// seq: over MyMonad now emits .chain(...) / .transform(...) calls
```

`@do-methods` takes whitespace-separated `key=value` pairs:

| Key         | Meaning                                                                                   | Default   |
| ----------- | ----------------------------------------------------------------------------------------- | --------- |
| `bind=`     | Method emitted for a monadic bind step (`x << e`)                                         | `flatMap` |
| `map=`      | Method emitted for the final mapping step                                                 | `map`     |
| `orElse=`   | Method for error recovery (`\|\|` / `??` fallbacks)                                       | —         |
| `all=`      | Static combinator that joins independent effects for `par:` (e.g. `all` for `Effect.all`) | —         |
| `style=`    | `method` (emit `fa.bind(f)`) or `static` (emit `Receiver.bind(fa, f)`)                    | `method`  |
| `receiver=` | Static-call receiver identifier (e.g. `Effect`); required for `style=static` and `all=`   | —         |

For example, the built-in Effect instance is declared as:

```typescript
/**
 * @impl FlatMap<EffectF>
 * @do-methods bind=flatMap map=map orElse=catchAll style=static receiver=Effect
 */
export const flatMapEffect: FlatMap<EffectF> = { ... };
```

so `seq:` over Effect emits static calls `Effect.flatMap(fa, f)` (preserving E/R type inference) instead of receiver methods.

### ParCombine (for par:)

Declare an `@impl ParCombine<Type>` instance the same way. `all=` + `receiver=` in `@do-methods` enable the zero-cost parallel join — `par:` then emits a single static `all` call instead of the generic `.map().ap()` applicative chain:

```typescript
/**
 * @impl ParCombine<MyEffect>
 * @do-methods map=map all=all style=static receiver=MyEffect
 */
export const parCombineMyEffect = {
  all: (effects: unknown[]) => MyEffect.all(effects),
  map: (combined: unknown, f: (a: unknown) => unknown) => MyEffect.map(combined, f),
};

// Now par: over MyEffect compiles to:
// MyEffect.map(MyEffect.all([myEffect1(), myEffect2()]), ([a, b]) => ({ a, b }))
par: {
  a << myEffect1();
  b << myEffect2();
}
yield: ({ a, b });
```

This is how the built-in instances achieve zero-cost output: `par:` over Promise emits `Promise.all([...]).then(...)`, and `par:` over Effect emits `Effect.map(Effect.all([...]), ([a, b]) => ...)`. Types without an `all=` combinator fall back to `.map().ap()` chains.

`all` gets the values of the binds, and so do the functions of a `FlatMap` with `style=static`, so the instance has to be for every type that a bind can have. With `@impl ParCombine<Task>` in `par:`, or `@impl FlatMap<Task>` in `seq:`, a bind typed `Task<number> | Failed` is the error [TS9235](../errors/TS9235.md): declare the instance for the union (`type Loading = Task<number> | Failed`, `@impl ParCombine<Loading>`), or turn a `Failed` into a `Task` in the bind.

An instance with `all=` can be in scope without being used: it is for a tag, such as `ResultF`, and the binds go by the name of an alias, or their alias has a `FlatMap` of its own. The binds are then usually chained, which keeps only the first error. One for `Array`, `Promise`, `Iterable` or `AsyncIterable` isn't used without `all=`: `par:` has its own output for those. The warning [TS9234](../errors/TS9234.md) names the instance and says how to have it used.

### How It Works Under the Hood

The comprehension macros infer the type constructor ("brand") of the effect expressions, then resolve the `FlatMap`/`ParCombine` instance from scope:

1. **Local scope** — top-level `@impl` declarations in the current file (exported or not).
2. **Imported modules** — exports of every module the file imports (side-effect imports and re-exports included), scanned for `@impl` tags.

A constant that only has the type, `const flatMapBox: FlatMap<Box<unknown>> = …`, isn't used. If the instance is missing, the error names such a constant, and `typesugar fix` adds the tag.

A local instance wins over an imported one, and an instance whose brand is spelled exactly (`FlatMap<Box>`) wins over the `BoxF`/`_BoxTag` naming conventions. `FlatMap<Lib.Box>`, or `FlatMap<B>` with an `import { Box as B }`, counts the same as `FlatMap<Box>`. An instance of the brand's name that is declared for another type is passed over: with two libraries' `Option` in one file, each gets its own. When none is left, an instance whose declared type is made of the same classes or interfaces serves the bind: with `@impl FlatMap<Result>` for `type Result<T, E> = Ok<T, E> | Err<T, E>`, a first bind typed `Ok<…>`, `Err<…>`, or an alias of `Result` resolves to it, and an unrelated type that only shares a name doesn't. An instance for an alias comes before one that only covers it, also a nearer one. Nor is an alias with a static-style `FlatMap` of its own combined by a `ParCombine` for the one class that all its members are: with `@impl FlatMap<Loaded>` for `type Loaded<A> = Promise<A> | Promise<Failed>`, `par:` chains through it and doesn't call `Promise.all`. Two instances at the same level (two local ones, or two imported modules that both provide one) are an error naming both, never a pick by import order. The resolved instance's `@do-methods` metadata drives code emission. If no instance is in scope, the macro reports error TS9225 (`No FlatMap instance for 'X' is in scope`) with a hint naming the import to add. There is no process-global registry — resolution is per-file, driven entirely by what the file imports.

## Before/After Comparison

### Nested Callbacks

```typescript
// Without do-notation:
fetchUser(id).then((user) =>
  fetchPosts(user.id).then((posts) =>
    fetchComments(posts[0].id).then((comments) => ({ user, posts, comments }))
  )
);

// With do-notation:
seq: {
  user << fetchUser(id);
  posts << fetchPosts(user.id);
  comments << fetchComments(posts[0].id);
}
yield: ({ user, posts, comments });
```

### Parallel Fetch

```typescript
// Without do-notation:
Promise.all([fetchUser(id), loadConfig(), fetchPosts()]).then(([user, config, posts]) => ({
  user,
  config,
  posts,
}));

// With do-notation:
par: {
  user << fetchUser(id);
  config << loadConfig();
  posts << fetchPosts();
}
yield: ({ user, config, posts });
```

### Validation Accumulation

```typescript
// Without do-notation (manual applicative):
validateName(name)
  .map((n) => (e) => (a) => ({ name: n, email: e, age: a }))
  .ap(validateEmail(email))
  .ap(validateAge(age));

// With do-notation:
par: {
  n << validateName(name);
  e << validateEmail(email);
  a << validateAge(age);
}
yield: ({ name: n, email: e, age: a });
```

## Best Practices

### Do

- Use `seq:` for sequential operations where each step depends on previous results
- Use `par:` for independent operations that can run concurrently
- Use guards (`if`) in `seq:` for filtering
- Use fallbacks (`||`/`??`) in `seq:` for error recovery
- Wrap object literals in parentheses in `yield:`

### Don't

- Mix different monadic types in the same block
- Use `par:` when operations depend on each other
- Use guards or fallbacks in `par:` blocks
- Forget that `seq:` short-circuits on failure

## Type Inference

Types flow through comprehensions:

```typescript
seq: {
  x << Some(42); // x: number
  y << Some("hello"); // y: string
}
yield: ({ x, y }); // { x: number; y: string }
// Result: Option<{ x: number; y: string }>
```

A later comprehension can bind the result of `const r = seq: { … }`, in the same file or in one that imports `r`. Anywhere else (a function's result, a property, an array element, a `let` variable), write the type of the value you will bind; without it, the later comprehension is an error:

```typescript
const load = (id: number): Promise<User> =>
  seq: { user << fetchUser(id) } yield: { user };

const name = seq: { user << load(1) } yield: { user.name };
```

## See Also

- [FlatMap Typeclass](./std-typeclasses.md#flatmap-—-sequencing) — The typeclass behind do-notation
- [Effect Integration](./effect.md#do-notation) — Using do-notation with Effect-TS (`import "@typesugar/effect/syntax/do"`)
- [Labeled Block Macros](../macro-types.md#labeled-block-macros) — How the macros work
