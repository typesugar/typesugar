# Zero-Cost Specialization

Compile-time specialization eliminates typeclass dictionary passing from
generic functions — similar to GHC's `SPECIALIZE` pragma or Rust's
monomorphization, but **always on and fully automatic** (PEP-053). There is no
macro to call, no annotation to add, and no package to install: any call that
passes a known typeclass instance is specialized by the transformer: it calls a
copy of the function that has the instance's method bodies written in.

## How It Works

Write generic, dictionary-passing code as usual:

```typescript
interface Ord<A> {
  compare(a: A, b: A): number;
}

/** @impl Ord<number> */
const numberOrd: Ord<number> = {
  compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
};

function sortWith<A>(items: A[], ord: Ord<A>): A[] {
  return items.slice().sort((a, b) => ord.compare(a, b));
}
```

Calling it with a known instance auto-specializes the call:

```typescript
sortWith([3, 1, 2], numberOrd);

// Compiles to (dictionary gone, comparator inlined):
__typesugar___sortWith_number_0__([3, 1, 2]);
// where the copy, at the top of the module, is:
// function __typesugar___sortWith_number_0__(items: number[]): number[] {
//   return items.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
// }
```

The transformer:

1. Recognizes that an argument is a typeclass instance whose method bodies it
   knows (see below).
2. Resolves the called function's body.
3. Rewrites the body, replacing every `dict.method(...)` call with the
   instance's actual implementation, and removes the dictionary parameter. The
   types of the call take the place of the function's type parameters, in its
   body too: `const kept: A[]` becomes `const kept: number[]`.
4. Puts the copy at the top of the module, as a function declaration. **Every
   call in the file with the same function, instances and types shares it**, also
   a call inside another function.

Multiple dictionaries work the same way — `sortAndShow(items, ordNumber,
showNumber)` specializes on both at once.

An operator in the body that dispatches to the dictionary (`a + b` on `a: A`
with `num: Numeric<A>` in scope, see
[Operators in generic code](./operators.md#generic-code)) is specialized the
same way as the `num.add(a, b)` it stands for.

### Which instances are recognized

- Your project's instances: with an `/** @impl */` tag, or passed by hand with only
  a type (`const x: Functor<F> = { ... }`), whose object-literal bodies the
  transformer can read from source. The tag is for the ones that typesugar
  [finds by itself](./typeclasses.md#which-instance). This includes
  instances imported from other modules (renamed imports too), identifier
  aliases (`const stdFlatMapArray = flatMapArray`), zero-arg factory instances
  (`eitherFunctor<E>()`), members that reference other instances
  (`map: optionFunctor.map`, shorthand `{ map }`), and companion paths
  (`Point.Numeric`).
- **A package's instance is passed, not copied**, whether the package ships
  `.d.ts` files or its `.ts` source, and whether it is installed or linked in a
  monorepo. Its code stays in the package, so a new version, a patch or a mock of
  the package takes effect. That covers the instances `@typesugar/std`,
  `@typesugar/fp` and `@typesugar/effect` ship (`ordNumber`, `eqString`,
  `optionFunctor`, ...) and a library's `@derive` companions (`Point.Eq`).
  A method called directly stays a call too: `eqPoint.equals(a, b)`.
  A package is a folder with its own named `package.json`. The one exception is
  `@typesugar/macros`' instances for primitives: `eqNumber.equals(a, b)` becomes
  `a === b`.

**For a hot function that is used with several types, declare the instance in
your own source**, and the call is copied:

```typescript
/** @impl Ord<number> */
const numberOrd: Ord<number> = { compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0) };
```

An instance made with `derived<Eq<Point>>()` is passed, so write its methods out.
Elsewhere, passing the instance costs little: a function that is only ever used
with one type runs about as fast either way.

One safety rule for cross-module instances: a method body is inlined only
where every name it uses resolves, at your call site (for a copy: at the top of
your module), to the same declaration it does in the instance's module. A body that references its own module's
local helpers or imports is not inlined (the identifiers wouldn't exist at
your call site): that call goes through the instance, which is always
correct, just not zero-cost, and TS9602 names the identifier
(`the method's body uses 'compareNumber', which is not in scope here`). A
name the body uses as a value must be a value at your call site: a class you
import only as a type (`import type { Pt }`, `import { isPt, type Pt }`, or
through an `export type` re-export) emits no binding, so `isPt.make(3)` is
not inlined as `new Pt(3)` there.
An instance that may change is not inlined either: one declared with `let`, or
one with a method that its own module replaces (`showUser.show = ...`).
Inlining keeps the call's meaning: each argument is evaluated once, in order,
even when the body uses it twice, out of order, or not at all. An argument
like `box.v` that the body reads after something may have written to it is put
in a `const` before the statement, or in a parameter. A body
that needs its receiver (`this`, `arguments`) or is a generator is not
inlined. An `async` method is applied in place as an async arrow,
`(async (a) => body)(x)`, which is the call itself (same promise, same
timing). Default, rest and destructured parameters are inlined
directly where that is exact (`(a, b, sep = ",") => a + sep + b` called with
two arguments becomes `a + "," + b`, `({ x, y })` over a variable `p` reads
`p.x` and `p.y`, `(...xs) => xs.length` becomes `[1, 2, 3].length`).
Otherwise the method is applied in place, `((p) => body)(arg)`: still no
dictionary lookup, and the same evaluation as the call.
Methods with self-contained bodies still specialize. The same goes for a
method whose body uses syntax typesugar rewrites: a labeled block
(`requires: { n > 0; }`), a macro call (say, a recursive `clone` that calls
`summon<Clone<Tree>>()`), an extension method, a method of an `@opaque` or
`@adt` type, an operator that has an instance (`p === q` with `Eq`'s operators
imported), or a call that leaves its `= implicit()` argument to be filled in.
Its source is not yet rewritten, so it is called through the instance instead
of inlined.

An inlined body's type annotations follow the same rule, so the expansion
type-checks (`typesugar check --check=expanded`) and the `.d.ts` emitted from it has
the types the source has. A type the call site doesn't import is written
through an import type (`({ x: 1 }) as import("./ord.js").P`), and the
method's own type parameter (`A` in `o as unknown as A`) as the call
instantiates it (`o as unknown as number`). A type that can't be named there
(an interface private to the instance's module, or a type parameter the call
doesn't instantiate) keeps the call going through the instance. Nothing is
ever written as `any`. An exported declaration an inlined call initializes
(`export const r = mapArr.map(xs, f)`, or a function returning one) is
declared with the type the source gives it, the typeclass member's (`r:
unknown` when `map` is declared to return `unknown`), not the inlined body's
narrower one (`number[]`), unless that type can't be named at the
declaration (a class local to the function, a class expression's own
`typeof`): then it keeps the type the expansion infers. An
argument whose type is narrower than its parameter's (`extract(Nil)`,
`Nil: null`, for `l: List<A>`) is substituted as it is when the body reads
the parameter once; when the body reads it more than once, its own tests
(`l != null ? l.head : …`) would narrow the argument to `never`, so that call
goes through the instance too.

When every use of an imported instance is inlined, its import is not emitted
either (`typesugar build`, ts-patch): `import { mkP } from "./ord.js"` would
load the module for nothing. A binding the code still uses (a call that
wasn't inlined, `const inst = mkP`, `export { mkP }`), the declaration's
other bindings and side-effect imports (`import "./setup.js"`) stay.

### With `= implicit()`

`= implicit()` fills in the instance argument at compile time, and the
completed call is then specialized exactly as if you had passed the instance
yourself:

```typescript
function sortWith<T>(items: T[], ord: Ord<T> = implicit()): T[] {
  return items.slice().sort((a, b) => ord.compare(a, b));
}

sortWith([3, 1, 2]);
// Compiles to the same code as sortWith([3, 1, 2], numberOrd):
__typesugar___sortWith_number_0__([3, 1, 2]);
```

The same fallbacks and opt-outs apply as for an explicit call. In
particular, an instance `= implicit()` finds in a package's `.d.ts` is passed
but not inlined:

```typescript
import { type Ord } from "@typesugar/std";

sortWith([3, 1, 2]);
// Compiles to sortWith([3, 1, 2], ordNumber), with `import { ordNumber } from
// "@typesugar/std"` added. TS9602 says why: 'ordNumber' is only visible as a
// declaration (from a .d.ts)
```

There is one extra fallback. Suppose a function's body calls another
`= implicit()` function without passing the dictionary, and relies on its own
dictionary being passed along (propagated). A call to that outer function is
not specialized. It keeps dictionary passing (TS9602):

```typescript
function sortTwice<T>(items: T[], ord: Ord<T> = implicit()): T[] {
  return sortWith(sortWith(items)); // ord is propagated to both calls
}

sortTwice([3, 1, 2]); // compiles to sortTwice([3, 1, 2], numberOrd)
```

### Around-advice: wrapping a call in an instance method

An instance method that wraps a call (timing, logging, retries) inlines too,
when the call is returned: `return T.around("op", () => expr)`. Its body is
copied into the specialization as statements, `try`/`finally` and loops
included, with the thunk's expression in place of `body()`:

```typescript
/** @typeclass */
interface Traced<S> {
  around<R>(op: string, body: () => R): R;
}

/** @impl Traced<UserSvc> */
const timed: Traced<UserSvc> = {
  around: (op, body) => {
    const t0 = performance.now();
    try {
      return body();
    } finally {
      console.log(op, performance.now() - t0);
    }
  },
};

function getUser(id: string, T: Traced<UserSvc> = implicit()): string {
  return T.around("getUser", () => "user:" + id);
}

getUser("1");
// Compiles to:
function __typesugar___getUser_UserSvc_0__(id: string): string {
  {
    const __typesugar_t0_0__ = performance.now();
    try {
      return "user:" + id;
    } finally {
      console.log("getUser", performance.now() - __typesugar_t0_0__);
    }
  }
}
__typesugar___getUser_UserSvc_0__("1");
```

With a no-op instance (`around: (op, body) => body()`) the specialization is
just `return "user:" + id;`, so switching the instance in scope switches the
advice off at no cost.

The rules that keep this exact:

- The method's own `return`s return from the specialized function, which is
  what `return T.around(...)` did with its result; a body that can finish
  without returning returns `undefined`.
- Arguments are evaluated once, in order: a literal is substituted, a
  function argument only where it is called once (`body()`), anything else
  is bound to a `const` first (or dropped, if the method never reads it and
  it has no effect).
- A thunk called once, `body()` with `body` bound to `() => expr`, becomes
  `expr` (also in the ordinary expression inliner). Inside a retry loop it is
  still evaluated on every pass.
- Every name the method declares (`t0`) gets a fresh name, so it can't
  capture a name the arguments use.
- An `async` method's body becomes `return (async () => { ... })();`, after
  its arguments: exactly the call, so a `try` in the caller sees the same
  rejection it would have.
- It declines (dictionary passing, as before) when a name the method reads is
  also bound in the calling function, when a function argument is used other
  than by one call (stored, compared, called twice), when the method writes to
  a parameter, and for receiver use (`this`, `arguments`), generators, labels,
  destructuring and default or rest parameters.

To wrap every method of a service at once, rather than writing
`T.around(...)` in each, see [`forward<S>()`](./forward.md).

## When Specialization Is Skipped

The transformer only inlines what it can prove sound. Any other call falls back to
dictionary passing: semantically identical, just not inlined. You don't have to
change anything, so `build`, `check` and the bundler plugins say nothing.

To see which calls fell back, and why, run `npx typesugar expand src/file.ts`, or
look for the hint that the editor shows at the call. Both give the reason as
[TS9602](/errors/TS9602). They report a call whose parameter takes an instance
(`ord: Ord<A>`), not `console.log(ordNumber)`.

The function itself may have loops, `try`, `throw`, `let` and any number of
`return`s. A call falls back when the function body:

- can't be resolved (e.g. the function comes from an untyped/dynamic source —
  declare it as a `const` arrow function or a named `function`);
- needs the instance itself: it passes the instance to another function or stores
  it, or it calls a method whose code can't take the call's place, such as one
  with a loop or `try`/`catch` (it can in a `return`: see
  [Around-advice](#around-advice-wrapping-a-call-in-an-instance-method));
- calls an `= implicit()` function without passing its instance argument
  (see [With `= implicit()`](#with-implicit));
- uses syntax typesugar rewrites: a labeled block (`requires:`), a macro call,
  an extension method, a method of an `@opaque` or `@adt` type, or an operator
  that has an instance (`p === q` with `Eq`'s operators imported). It is
  rewritten in the function itself, not in a copy of it. To keep a hot call
  specialized, move that part into a function of its own and call it from the
  body.

and when a copy at the top of the module would mean something else, or can't be
written there:

- the function, or an instance's method, uses a name that isn't in scope there, or
  is something else there: a variable, helper or type declared inside a function,
  a private member of a `namespace`, or a name of the instance's own module (see
  [Which instances are recognized](#which-instances-are-recognized));
- the function can be given another value later: it is declared with `let`, or
  something assigns to it. A `const` can't;
- the function has overloads, or a declared type that is a type guard or has type
  parameters of its own (`const same: Same = (x, y, E) => …`). Annotate the function
  itself instead;
- the function declares a type with the name of the call's type (`type Shape = …` inside
  it, and another `Shape` at the call), or a value with the name in its `typeof` type.
  Rename one of them;
- the function asks which type a value has (`typeof x === "string"`, `x instanceof Date`),
  or uses a type computed from its type parameter that differs for the call's type.

A call with a spread before the instance (`f(...args, showNumber)`, or `f(...args)`
when `= implicit()` fills it in) falls back too, and isn't reported.

So does a call to an extension that is written as a method, `xs.sortedBy(numberOrd)`. For a hot path,
declare the function in the same file and call it: `sortedBy(xs, numberOrd)`.

So does a call that passes a package's instance (see
[Which instances are recognized](#which-instances-are-recognized)). It isn't
reported when it makes an instance itself (`const eqTags = eqSet(eqString)`)
outside a function: it runs once, when the module loads.

Result-returning functions get one extra trick: **return-type-driven
specialization** rewrites `ok()`/`err()` constructors when a function returning
a registered Result type is used where an `Option` or `Either` (from
`@typesugar/fp`) or a `Promise` is expected. Types and constructors are matched
by declaration, not by name, so a library's own `Result` (neverthrow's, say)
is never rewritten, and an alias import (`import { Option as Opt }`) or a
type alias (`type Res<A> = Either<string, A>`) still counts. typesugar registers the targets but no Result type; a package
registers its own from its `./macros` entry:

```typescript
import { registerResultSource } from "@typesugar/macros";

registerResultSource({
  name: "MyResult",
  type: { module: "my-result", name: "Result" },
  ok: [
    { module: "my-result", name: "ok" },
    { module: "my-result", name: "Result.ok" },
  ],
  err: [
    { module: "my-result", name: "err" },
    { module: "my-result", name: "Result.err" },
  ],
});
```

Only calls that resolve to those constructors are rewritten. Sources and
algebras are registered by the declarations they name (a source by its Result
type, an algebra by its target types), not by `name`: registering again for the
same declarations replaces the earlier entry, and two packages that pick the
same `name` don't collide.

## Opting Out

Specialization is on by default; opt out per call with a comment on the same
line (before the call) or on its own comment line directly above:

```typescript
// @no-specialize
const slow = sortWith([3, 1, 2], numberOrd); // keeps dictionary passing

const alsoSlow = /* @no-specialize */ sortWith([3, 1, 2], numberOrd);
```

The file/function/line-level [opt-out directives](/guides/opt-out)
(`"use no typesugar"`, `// @ts-no-typesugar`) also disable specialization
along with everything else.

### Mocks and spies

Code that is copied can't be replaced while the program runs. After
`vi.spyOn(numberOrd, "compare")`, a specialized call still runs the original
`compare`, and so does a direct `numberOrd.compare(a, b)` whose body was written in.
In a test that replaces a method, put `// @no-specialize` on the call, or pass an
instance that the test makes itself. A package's instance is never copied, so a
mock of it works.

## Verifying Zero Cost

Check the compiled output — the [playground](https://typesugar.org/playground)
shows it side by side, and [Zero-Cost, Seen](/guides/zero-cost) walks through
real examples. The `__typesugar___<fn>_<Brand>_<n>__` functions at the top of the module
are the specializations; grep your build output for the original
dictionary parameter to confirm it's gone.

## Learn More

- [Typeclasses Guide](/guides/typeclasses) — defining typeclasses and instances
- [TS9602](/errors/TS9602) — auto-specialization skipped
- [Error Messages Guide](/guides/error-messages) — TS9602 and friends
- [Macro Triggers Reference](/macro-triggers) — where auto-specialization runs
  in the pipeline
