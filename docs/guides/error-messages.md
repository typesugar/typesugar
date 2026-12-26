# Error Messages

typesugar error messages are modeled after Rust's compiler — they tell you the problem, why it
happened, and a fix.

## What They Look Like

Here's what `summon` reports when it can't find or derive an `Eq` instance, because one field's
type has no `Eq`:

```typescript
import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";

interface Color {
  r: number;
  g: number;
  b: number;
}
interface Point {
  x: number;
  y: number;
  color: Color;
}

const eqPoint = summon<Eq<Point>>();
```

```
src/palette.ts(15,17): error TS9001: [typesugar] [TS9001] No instance found for `Eq<Point>`
  = note: resolution trace for Eq<Point>:
  = note:   1. explicit-instance: Eq<Point> — not found — no @impl value for this type in scope
  = note:   2. auto-derive via Generic: Eq<Point> — FAILED — see child attempts
  = note:     generic-meta: GenericMeta for Point: { x: number, y: number, color: Color } — FAILED — one or more fields lack required instance
  = note:       field-check: field `color`: Color — FAILED — Color lacks Eq
  = help: Add @derive(Eq) to Color, or provide an instance: /** @impl Eq<Color> */
```

The CLI (`typesugar build` / `check`) prints each diagnostic in the familiar `tsc` layout —
`file(line,col): error TS<code>: message` — and your editor shows the same text at the primary
location. A diagnostic carries:

- **Error code** (TS9001) — look up the full explanation in the [Error Code Reference](/errors/)
  (each page is at `/errors/TS<code>`). Diagnostics that don't have a dedicated code yet are
  reported as TS9999.
- **Primary location** — the expression or declaration that went wrong
- **Notes** — explain why this happened (such as the resolution trace above)
- **Help** — tell you what to do

A **warning** means that you should change something. **Information** doesn't: the code is right as it is. `typesugar
expand` prints it and the editor shows it as a hint (a faint mark that isn't in the list of problems). `build`, `check`,
`run` and the bundler plugins leave it out. [TS9602](/errors/TS9602) is the one that you can meet.

## Error Categories

| Range         | Category             | Examples                                                       |
| ------------- | -------------------- | -------------------------------------------------------------- |
| TS9001-TS9099 | Typeclass Resolution | No instance, ambiguous instances, coherence conflicts          |
| TS9101-TS9199 | Derive Failures      | Missing field instance, unsupported type, circular derivation  |
| TS9201-TS9299 | Macro Syntax         | Not compile-time constant, comptime evaluation failed (TS9209) |
| TS9301-TS9399 | HKT                  | Invalid type-level function, kind mismatch                     |
| TS9401-TS9499 | Extension Methods    | Method not found, ambiguous extension                          |
| TS9601-TS9699 | Specialization       | Function body not inlineable, auto-specialization skipped      |
| TS9701-TS9799 | Import Resolution    | Missing import, ambiguous resolution                           |
| TS9801-TS9899 | Operators            | Invalid overload, preprocessor/typeclass overlap               |

Full reference: [Error Code Reference](/errors/)

## Examples by Category

### Missing Typeclass Instance (TS9001)

The most common error: `summon()`, an `= implicit()` parameter, or another macro needs a
typeclass instance for a type that doesn't have one (see the example at the top of the page).

**Fixes:**

- Add `@derive(...)` to the type (and to the field types it lists as lacking the instance)
- Provide a manual `@impl` instance for the problematic field type
- If it's a type you don't own (from a library, such as `Feature` from
  `@types/geojson`), declare its instance once in a module of your own and
  import that module: by hand, or derived with
  `export const cloneFeature = derived<Clone<Feature>>();`. The TS9001 help
  says so for such a type. See
  [Instances for types you don't own](./typeclasses.md#external-types).

### Instance Derived in Place (TS9009, warning)

When no instance is in scope, `summon<TC<T>>()` and `= implicit()` still
derive one from the type's structure, a new copy at each call site, and warn
once per type per file:

```
warning TS9009: [typesugar] [TS9009] No instance for `Clone<Feature>` in scope; derived one here
  = help: Declare it once with `export const cloneFeature = derived<Clone<Feature>>();` in a module of your own, and import that module where the instance is used. summon and implicit() will stop deriving instances in a future release.
```

This fallback is deprecated. Declare the instance once, with `@derive` on a
type you own or `derived<TC<T>>()` for one you don't. A summon that is itself
the initializer of a top-level const (`export const cloneFeature =
summon<Clone<Feature>>()`) is already that declaration: write
`derived<Clone<Feature>>()` there.

### Derive Field Error

Auto-derivation builds instances from field instances. If a field's type doesn't have the
required instance, the error names the field:

```typescript
import type { Eq } from "typesugar";
/** @derive(Eq) */
interface UserProfile {
  id: number;
  metadata: unknown;
}
```

```
error TS9106: [typesugar] [TS9106] Cannot derive Eq for 'UserProfile'
  = note: resolution trace for Eq<UserProfile>:
  1. derivation-strategy: Eq — ok
  2. generic-meta: GenericMeta for UserProfile: { id: number, metadata: unknown } — FAILED — one or more fields lack required instance
    field-check: field `metadata`: unknown — FAILED — unknown lacks Eq
```

Use a concrete type instead of `unknown`, or provide the instance by hand.

A field whose type is a `Set`, a `Map`, a `Record` or another container needs an instance made
from the one for its contents. The error gives the declarations to write, when the package that
declares the typeclass has a function for the container:

```typescript
/** @derive(Eq) */
interface Post {
  id: number;
  tags: Set<string>;
}
```

```
error TS9106: [typesugar] [TS9106] Cannot derive Eq for 'Post'
  = note: resolution trace for Eq<Post>:
  1. derivation-strategy: Eq — ok
  2. generic-meta: GenericMeta for Post: { id: number, tags: Set<string> } — FAILED — one or more fields lack required instance
    field-check: field `tags`: Set<string> — FAILED — Set<string> lacks Eq
  = help: Declare instances below the types named, or in a file this one imports:
    import { eqSet, eqString } from "@typesugar/std";
    /** @impl */ export const eqSetString: Eq<Set<string>> = eqSet(eqString);
```

### Non-Exhaustive Match (Pattern Matching)

The fluent `match().case().then()` API requires all cases to be handled. Missing cases produce a compile error:

```typescript
type Color = "red" | "green" | "blue";
match(color).case("red").then(0xff0000);
```

```
error TS9226: [typesugar] [TS9226] Non-exhaustive match — missing cases: "green", "blue"
  = help: Add the missing cases or use .else() / _ to handle remaining values.
```

For non-enumerable types (string, number, objects), you must add `.else()` or a `_` wildcard:

```
error TS9226: [typesugar] [TS9226] Non-exhaustive match — missing a fallback: the scrutinee type is not enumerable
  = help: Add .else() or a _ wildcard to handle all remaining values.
```

**Fixes:**

- Add the missing `.case()` arms for literal unions and discriminated unions
- Use `.else(value)` or `.case(_).then(value)` for catch-all
- Runtime safety net: when the arms can't be shown to cover the value, the generated code ends in a throw of `MatchError` with `.value` set to the unmatched value ([Runtime Safety Net](./pattern-matching.md#runtime-safety-net))
- The statement form, a `match:` label on a `switch`, reports a missing case with the same TS9226

### Import Suggestion (TS9061, TS9062)

> **Planned, not emitted yet.** TS9061 ("Macro `comptime` is not defined", with an import
> suggestion) and TS9062 ("Method `clamp` does not exist on type `number`", suggesting
> `import { clamp } from "@typesugar/std"`) are reserved codes. Today a missing macro import gives
> TypeScript's own TS2304 ("Cannot find name 'comptime'"), and a missing extension import gives
> TS2339 — or, for a method `@typesugar/std` declares globally such as `(42).clamp()`, a runtime
> `TypeError` because the call is not rewritten. Import the macro or extension function by name.

### Ambiguous Instances (TS9999)

Two instances for the same (typeclass, type) pair in scope are an error where one is needed:

```typescript
/** @impl Show<number> */
const plain: Show<number> = { show: (n) => String(n) };

/** @impl Show<number> */
const hex: Show<number> = { show: (n) => n.toString(16) };

summon<Show<number>>().show(255);
```

```
Ambiguous Show instance for 'number': plain, hex are all in scope. Keep exactly one in scope, or pass the instance explicitly.
```

Two instances that nothing resolves are not an error.

### Comptime Evaluation Error (TS9209)

When compile-time code throws:

```typescript
const cfg = comptime({ fs: "read" }, () => {
  return JSON.parse(fs.readFileSync("./missing.json", "utf8"));
});
```

```
error TS9209: [typesugar] [TS9209] Cannot evaluate expression at compile time
  = note: Compile-time evaluation failed at src/config.ts:3:13
  Source: comptime(() => {
    return JSON.parse(fs.readFileSync("./missing.json", "utf8"));
})
  Error: ENOENT: no such file or directory, open '/path/to/project/src/missing.json'
```

Relative paths resolve against the source file's directory, and file access is confined to the
project (tsconfig) directory.

### Tail Recursion Error

`@tailrec` tells you which function it couldn't optimize and the line of the call:

```typescript
/** @tailrec */
function factorial(n: number): number {
  if (n <= 1) return 1;
  return n * factorial(n - 1);
}
```

```
error TS9220: [typesugar] [TS9220] @tailrec: could not optimize 'factorial' — recursive call is not in tail position (line 7)
```

Rewrite with an accumulator — `function factorial(n: number, acc = 1): number`, returning
`factorial(n - 1, n * acc)`.

A function with an `ensures:` block has no tail call: the block is checked after the recursive call returns. `requires:`
and `assert:` are fine, and are checked in each step.

### Auto-Specialization Skipped (TS9602)

Specialization is an always-on compiler optimization (PEP-053) — there is no
macro to call for it. When a call passes a known typeclass instance but the
transformer can't prove the inlining is sound, it falls back to dictionary
passing (always correct, just not zero-cost). Nothing has to change, so a build
doesn't mention it. `typesugar expand` prints [TS9602](/errors/TS9602), and the
editor shows it as a hint at the call:

```typescript
function indexOf<A>(items: A[], item: A, E: Eq<A>): number {
  return items.findIndex((other) => E.equals(other, item));
}
function isUnique<A>(items: A[], E: Eq<A>): boolean {
  return items.every((item, i) => indexOf(items, item, E) === i);
}

const r = isUnique([1, 2], eqId);
```

```
main.ts(8,11): info: [typesugar] [TS9602] Auto-specialization of isUnique skipped — the body needs the instance itself, or calls a method whose code can't take its place; falling back to dictionary passing.
```

Common reasons for skipping:

- **Function body not resolvable**: Can't find the function definition (for example, it comes from a compiled package). Use `const fn = ...` or named `function` in your own code.
- **A package's instance**: The instance comes from a package (`ordNumber` from `@typesugar/std`, a library's `Point.Eq`), whether you pass it or `= implicit()` fills it in. A package's code stays in the package. Declare the instance in your own source if the call is hot.
- **The instance itself is needed**: The body passes the instance on, as `isUnique` does above, or stores it, or calls a method whose code can't take the call's place, such as one with a loop. If the call is hot, call the instance's methods in the function itself. The function's own loops, `try`, `throw` and `let` don't matter.
- **Propagated `= implicit()` call**: The body calls another `= implicit()` function without passing the instance, so the instance would be dropped from that inner call. Pass the instance through explicitly if you want the inner call inlined too.
- **Syntax typesugar rewrites**: The body has a labeled block (`requires:`), a macro call, an extension method, a method of an `@opaque` or `@adt` type (`Option`'s `map`), or an operator that has an instance (`p === q` with `Eq`'s operators imported). They are rewritten in the function itself, not in a copy of it. If the call is hot, move that part into a function of its own and call it from the body.
- **A function that can change**: It is declared with `let`, or something assigns to it: `'has' can be given another function later (a const can't)`. Declare it as a `const` or a `function`.
- **Types a copy can't have**: The function has overloads, or a type at the call is declared inside a function: `the type 'Local' can't be written at the top of the module, where a copy goes`. Move the type out of the function. Or the function declares a type with the same name as one at the call: `it declares a type 'Shape' of its own, and 'Shape' at the call is another type`. Rename one of them. The same goes for a function that asks which type a value has (`typeof x === "string"`), and one whose declared type is generic (`const same: Same = …`): write the types on the function itself.
- **A name that a copy can't use**: The copy goes to the top of the module. The function, or an instance's method, uses a name that isn't in scope there, or is something else there: a variable of the function around it, a helper private to the instance's module, or one that module imports and yours doesn't. Export and import the helper, or declare the instance where the call is, if the call is hot.

A call is reported when its parameter takes an instance (`ord: Ord<A>`), so
`console.log(ordNumber)` isn't.

Opt a call out of specialization entirely with `// @no-specialize` (same line or
the line above).

## Explaining a Code

`npx typesugar explain TS9001` prints a code's explanation, causes and fixes, without a network.
Every code also has a page in the [Error Code Reference](/errors/), `/errors/TS9001` and so on,
with a worked example. Codes marked _reserved_ there are defined but not emitted by the compiler yet.

## Resolution Traces

When typeclass resolution fails (e.g., `summon<Eq<Point>>()` can't find an instance), the error includes a resolution trace: what was tried, and why each path failed. Under a path that failed, only the parts that failed are listed, so a type with thirty fields shows the one without an instance (this is the trace from the example at the top of the page):

```
= note: resolution trace for Eq<Point>:
= note:   1. explicit-instance: Eq<Point> — not found — no @impl value for this type in scope
= note:   2. auto-derive via Generic: Eq<Point> — FAILED — see child attempts
= note:     generic-meta: GenericMeta for Point: { x: number, y: number, color: Color } — FAILED — one or more fields lack required instance
= note:       field-check: field `color`: Color — FAILED — Color lacks Eq
= help: Add @derive(Eq) to Color, or provide an instance: /** @impl Eq<Color> */
```

The trace shows:

1. **Resolution steps** — each attempt the compiler made (explicit instance lookup, auto-derivation, etc.)
2. **Nested children** — for auto-derivation, the per-field instance checks
3. **Pass/fail indicators** — "ok" for successful checks, "FAILED" for the blocker
4. **Contextual help** — based on what failed, suggests the most specific fix

This makes debugging typeclass issues much easier — instead of guessing why derivation failed, you can see exactly which field type is missing the required instance.

### Resolution Trace Sources

Resolution traces appear in error messages from:

| Source             | When traces appear                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `summon<TC<T>>()`  | No instance in scope, and the deprecated in-place derivation ([TS9009](/errors/TS9009)) failed |
| `= implicit()`     | Implicit parameter resolution failed                                                           |
| `derived<TC<T>>()` | The type, or one of its fields, can't be derived                                               |
| Operator rewriting | No typeclass with `Op<"+">` found (verbose mode only)                                          |
| Extension methods  | No typeclass or standalone extension found (verbose mode only)                                 |

## For Macro Authors

The `DiagnosticBuilder` API lets you emit the same quality of error messages from your own macros:

```typescript
import { DiagnosticBuilder, TS9201 } from "@typesugar/core";

new DiagnosticBuilder(TS9201, sourceFile, emitter)
  .at(callExpr)
  .withArgs({ macro: "myMacro", expected: "2", received: "0" })
  .label(parentNode, "called from here")
  .note("myMacro requires a callback and a fallback value")
  .help("myMacro(callback, fallback)")
  .suggestion(callExpr, "add-args", "myMacro(() => x, defaultValue)")
  .emit();
```

Rendered with `renderDiagnosticCLI` (also from `@typesugar/core`), this looks like:

```
error[TS9201]: myMacro expects 2 argument(s), got 0
  --> src/example.ts:7:5
   |
 5 |   function process() {
   |   --------- called from here
   |
 7 |     myMacro()
   |     ^^^^^^^^^ expected 2 arguments
   |
   = note: myMacro requires a callback and a fallback value
   = help: myMacro(callback, fallback)
   = suggestion: add-args
     + myMacro(() => x, defaultValue)
```

You can also define custom error codes by adding to the `DIAGNOSTIC_CATALOG`. See the [Writing Macros](/writing-macros/) guide.
