# PEP-078: One `Schema` Typeclass for Every Validation Library

**Status:** Implemented
**Date:** 2026-12-27
**Author:** Claude (with Dean Povey)
**Related:** [PEP-076](PEP-076-finding-instances.md) (finding instances), [PEP-077](PEP-077-sql-connection.md) (sql), [PEP-079](PEP-079-graph-and-collections.md) (graph and collections), [PEP-073](PEP-073-generic-instances.md) (generic instances), [PEP-070](PEP-070-one-form-per-feature.md) (one form per feature), [PEP-067](PEP-067-schema-providers.md) (schema providers), [PEP-040](PEP-040-tool-schemas.md) (tool schemas)
**Diagram:** [flow](PEP-078-schemas-of-other-libraries-flow.html) (open in a browser; click a step)
**Evidence:** [programs and output](reviews/2026-12-validation-libraries/README.md)

## Summary

Code written once takes a schema of any validation library, and the result has the schema's type:

```typescript
import "typesugar/required";
import { parse, validate } from "@typesugar/validate";
import * as z from "zod";

interface User {
  name: string;
  age: number;
}

const a = parse(z.object({ name: z.string(), age: z.number() }), data); // { name: string; age: number }
const b = parse(validate<User>(), data); // User
```

And a validator made from a type is accepted wherever a Zod schema is:

```typescript
app.post("/users", sValidator("json", validate<User>()), handler); // Hono
```

This PEP

1. **gives `Schema` the schema's own type as its parameter**, `Schema<S>`, in place of a type function, `Schema<F>`;
2. **covers Zod, Valibot, ArkType, yup, joi and decoders with one instance**, because all six implement [Standard Schema](https://standardschema.dev). A second covers type guards, ours included, so `NativeSchema` and the `native…` functions go;
3. **makes `validate<T>()` a Standard Schema**, so routers and form libraries take it, and it needs no instance of its own;
4. **reports each error's path as an array**, as the standard does.

Items 3 and 4 need nothing from the engine. Items 1 and 2 need [three things from PEP-076](#what-it-needs-from-pep-076), above all an instance for every type that meets a bound.

## Problem

`Schema<F>` was made for this, but it can't be used:

| Today                                                     | Result                                                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `parse(S, zodSchema, data)` with a `Schema<ZodF>`         | The type of the result is `unknown`: TypeScript doesn't infer through `Kind<F, A>`                |
| Our own instance, `nativeSchema`, passed as a `Schema<F>` | TS2345. It has a type of its own, `NativeSchema`, and four functions that repeat the generic ones |
| `nativeSchema.safeParse(isUser, data)`                    | One error, "Validation failed", at `$`. A type guard says only yes or no                          |
| An instance for Zod, Valibot or ArkType                   | None exists. The guide tells users to write one                                                   |
| `validate<User>()` given to a router or a form library    | Refused: it isn't a Standard Schema                                                               |

Outside the package's own tests, nothing in the repository uses `Schema<F>`, and one example uses `nativeSchema`.

## What the libraries have in common

Standard Schema is a property, `~standard`, with a `validate` function and the schema's input and output types. Checked with the newest versions on 27 December 2026:

| Library              | Weekly downloads | Standard Schema                        | What its `validate` does                                  |
| -------------------- | ---------------: | -------------------------------------- | --------------------------------------------------------- |
| Zod 4.6.7, 3.25.76   |            451 M | Yes                                    | Synchronous, unless a check in the schema is asynchronous |
| Effect Schema 4.2.2  |             54 M | Through `Schema.toStandardSchemaV1(s)` | Synchronous here                                          |
| Valibot 1.6.0        |             37 M | Yes                                    | As Zod. Path elements are objects with a `key`            |
| joi 18.3.2           |             30 M | Yes                                    | Synchronous here. Stops at the first error by default     |
| yup 1.7.1            |             14 M | Yes                                    | **Always a promise**                                      |
| ArkType 3.0.11       |            3.6 M | Yes. A schema is a function            | Synchronous                                               |
| decoders 2.13.1      |           0.05 M | Yes                                    | Synchronous                                               |
| TypeBox 0.34 and 1.4 |     160 M + 17 M | No                                     |                                                           |
| superstruct 2.0.2    |            7.4 M | No                                     |                                                           |
| io-ts 2.2.22         |            3.0 M | No                                     |                                                           |
| Ajv 8.21.0           |            532 M | No. `compile` returns a type guard     |                                                           |

Downloads count every install, most of them as a dependency of something else. For Effect they are of the whole `effect` package.

So one instance covers the first group. What the standard lacks is a synchronous answer from yup, all of joi's errors without `abortEarly: false`, and the last four libraries. Ajv is covered by the instance for type guards, without its messages.

## The shape of the typeclass

The question is where the result's type comes from. Each shape was tried with plain TypeScript 6.0.3, without the transformer:

| Shape                                                                 | Zod, Valibot, ArkType, yup, joi, decoders | Type guards | superstruct, io-ts, TypeBox                                                 |
| --------------------------------------------------------------------- | ----------------------------------------- | ----------- | --------------------------------------------------------------------------- |
| **A.** `Schema<F>`, today: `schema: Kind<F, A>`                       | `unknown` (tried with Zod)                | TS2345      | `unknown` (not tried)                                                       |
| **B.** `Schema<S, A>`, where only the instance knows `A`              | `unknown` (tried with Zod and Valibot)    | `unknown`   | `unknown` (not tried)                                                       |
| **C.** No typeclass: `schema: StandardSchemaV1<unknown, A>`           | Right                                     | Refused     | Refused                                                                     |
| **D.** `Schema<S, A = Output<S>>`: `A` is read from the schema's type | **Right**                                 | **Right**   | Right if the instance is in the call or `A` is written; otherwise `unknown` |

**D is proposed.**

```typescript
export interface Schema<S, A = Output<S>> {
  /** Checks `data`. A library that checks asynchronously returns a promise. */
  readonly validate: (schema: S, data: unknown) => Checked<A> | Promise<Checked<A>>;
}

export type Checked<A> = ValidatedNel<ValidationError, A>;
```

`Output<S>` is a conditional type: the standard's `types.output`, or else the `A` of a type guard `x is A`, or else `unknown`. It reads no library by name.

**What a user writes in generic code**, before and after:

```typescript
// Before: `F` and `A` can't be inferred, so the result is unknown
function readBody<F, A>(S: Schema<F>, schema: Kind<F, A>, body: string): A {
  return S.parse(schema, JSON.parse(body));
}
readBody(zodSchema, UserZ, body);

// After
function readBody<S, A = Output<S>>(
  schema: S,
  body: string,
  how: Schema<S, A> = implicit()
): NoInfer<A> {
  return parse(schema, JSON.parse(body), how);
}
readBody(UserZ, body);
```

**Why not C**, which needs no instance? The interface alone is enough for libraries that implement it, and code that takes only those can say `StandardSchemaV1` and go on using `parse`. The typeclass is for the rest: with C, each type guard, TypeBox type, Effect schema or superstruct struct has to be wrapped at every call. An instance is written once.

**A trap in D.** `A` occurs in no argument, so with the return type `A` TypeScript would infer it from what the caller expects: `const n: number = parse(z.string(), data)` compiled. The functions return a form of `A` that TypeScript doesn't infer from, and that call is then TS2322. A test holds it.

## The functions

```typescript
parse(schema, data); // the value, or throws ValidationFailedError
safeParse(schema, data); // ValidatedNel<ValidationError, A>
parseAsync(schema, data); // a promise of the value
safeParseAsync(schema, data); // a promise of the ValidatedNel
```

Each takes the instance as its last parameter, `how: Implicit<Schema<S, A>> = implicit()`.

**Asynchronous schemas.** The standard's type says `Result | Promise<Result>` for every schema, so the compiler can't tell them apart. `parse` and `safeParse` throw a `TypeError` that names `parseAsync` if they get a promise, which is what the standard tells callers to do. They don't return the promise, because `isValid` of a promise would be a wrong answer. `parseAsync` and `safeParseAsync` take both kinds. A type guard that returns a promise is no guard, so all four refuse it with a `TypeError`.

**These go**, because the job has another form ([PEP-070](PEP-070-one-form-per-feature.md)):

| Gone                                                          | Write                                                              |
| ------------------------------------------------------------- | ------------------------------------------------------------------ |
| `nativeSchema.parse(isUser, x)`                               | `parse(isUser, x)`, or `assert<User>(x)`, which says what is wrong |
| `nativeSchema.safeParse(isUser, x)`                           | `safeParse(isUser, x)`, or `validate<User>(x)`                     |
| `parseOrElse(S)(s, x, d)`, `nativeParseOrElse`                | `Validated.getOrElseStrict(safeParse(s, x), d)`                    |
| `parseMap(S)(s, x, f)`, `nativeParseMap`                      | `f(parse(s, x))`                                                   |
| `parseChain(S)(s, t, x)`                                      | `parse(t, parse(s, x))`                                            |
| `parseAll(S)(s, xs)`, `nativeParseAll`                        | `xs.map((x) => parse(s, x))`                                       |
| `safeParseAll(S)(s, xs)`, `nativeSafeParseAll`                | `Validated.traverseNel(xs, (x) => safeParse(s, x))`                |
| `makeSchema<F>(p, sp)`, `makeNativeSchema`                    | `const mine: Schema<MyType, A> = { validate: … }`                  |
| `NativeSchema`, `ValidatorF`, `AssertF`, the `Validator` type | Nothing. A type guard is written `(x: unknown) => x is A`          |

`Validated` comes from `@typesugar/fp`. There is no release with both: `Schema<F>` and `Schema<S>` have one name.

## The instances

`@typesugar/validate` has two, and both are generic:

```typescript
/** Zod, Valibot, ArkType, yup, joi and every other library that implements Standard Schema. @impl */
export function standardSchema<S extends StandardSchemaV1>(): Schema<S> { … }

/** A type guard: `is<T>()`, one you wrote, or what Ajv's `compile` returns. @impl */
export function guardSchema<S extends (value: unknown) => value is any>(): Schema<S> { … }
```

No type tried meets both bounds, so they never compete: of 19 kinds of schema, 11 meet only the first, 2 only the second and 6 neither.

`StandardSchemaV1` comes from `@standard-schema/spec`, a package of types only, as an ordinary dependency: the standard asks for that where the types are part of a public API.

### Libraries outside the standard

An instance for another library lives in **a subpath of the generic package, named as the library's own package**, with the library as an optional peer dependency. PEP-077 has the same rule for sql.

```typescript
import "@typesugar/validate/typebox"; // brings the instance for TypeBox's types
parse(Type.Object({ name: Type.String() }), data);
```

It is never in the main entry: without the library installed its types are `any`, and an instance for `any` could fit everything. A package of its own is only for support that needs run-time code or macros.

- **TypeBox** gets two, for its two packages: `/typebox` for `typebox`, and `/sinclair-typebox` for `@sinclair/typebox`. It has the most users of the libraries that nothing else covers. The bound of the first is the marks on TypeBox's types (`~kind`, `~unsafe`), because its own `TSchema` is `{}`, which everything fits.
- **Effect Schema** belongs in `@typesugar/effect`. Until it is there, `Schema.standardSchemaV1(s)` does it for Effect 3, which `@typesugar/effect` supports, and `Schema.toStandardSchemaV1(s)` for Effect 4.
- **yup and joi** need no more. Use `parseAsync` for yup, and `schema.options({ abortEarly: false })` for all of joi's errors.
- **superstruct and io-ts** get none. The guide shows how to write one, with superstruct as its example, and a test compiles it.

### What it needs from PEP-076

Measured on the branch of PEP-073's Wave 1 (#332), for a goal `Schema<ZodObject<…>>`:

| Instance                                                 | Result                                                 |
| -------------------------------------------------------- | ------------------------------------------------------ |
| `Schema<typeof user>`, for that one schema               | Found                                                  |
| `Schema<StandardSchemaV1>`, the interface it implements  | TS9001, not found                                      |
| `<S extends StandardSchemaV1>(): Schema<S>`              | TS9012, "an instance for S alone would fit every type" |
| `<A>(): Schema<ZodType<A>>`, the class it extends        | TS9001, not found                                      |
| `<A, X>(): Schema<Struct<A, X>, A>`, with two parameters | TS9012, "not a typeclass applied to a type"            |

So even an instance per library wouldn't work: Zod has a class for each kind of schema.

PEP-076 takes all three of these. They are its Waves 1 to 3:

1. **An instance for every type that meets a bound**, the third row. TS9012's reason holds only for a parameter without a constraint. Checking a constraint is one question to the checker, whether the type is assignable to it, and makes no new type. Such an instance is less specific than any that names a type, so the named one wins. Rust writes it `impl<T: Std> Schema for T`.
2. **A second parameter that the instance decides**, the last row. typesugar chooses the instance and writes it into the call before the program is made. TypeScript then infers `A` from it, so superstruct, io-ts and TypeBox get their types too. The default `A = Output<S>` stays for an editor without our plugin.
3. **`= implicit()` in a published function.** Declaration emit drops the initializer, so callers of a published `parse` get `undefined` today. A type that the `.d.ts` keeps says it instead: `how: Implicit<Schema<S, A>> = implicit()`.

## `validate<T>()` is a Standard Schema

`validate<User>()` stays the function it is and also carries the `~standard` property, as an ArkType schema does:

```typescript
export interface StandardValidator<A> extends StandardSchemaV1<A, A> {
  (value: unknown): ValidatedNel<ValidationError, A>;
}
```

```typescript
const checkUser = validate<User>();

checkUser(data); // as today
useForm({ validators: { onChange: checkUser } }); // TanStack Form
```

The output gains one call, `/*#__PURE__*/ asStandard<User>((value: unknown) => { … })`, and its import: so `@typesugar/validate` is needed at run time, as it is for `assert<T>()`. `validate<User>(data)`, which checks a value at once, doesn't change. `is` and `assert` don't get the property, because they don't report errors as values.

**Why no new macro**, such as `standardSchema<T>()`: it would be a second way to make a validator from a type, and every router would need to be told which one to use.

## Errors

```typescript
export interface ValidationError {
  readonly path: readonly PropertyKey[]; // ["tags", 1, "n"], and [] for the value itself
  readonly message: string;
}
```

Today `path` is a string, `$.tags[1].n`. A form library needs the parts, and they can't be got back from the string safely (`$["a.b"]`). With the array, a `ValidationError` is one of the standard's issues as it stands.

| From                                               | To                                                        |
| -------------------------------------------------- | --------------------------------------------------------- |
| A path element that is an object, as Valibot's are | Its `key`                                                 |
| An issue without a path                            | `[]`                                                      |
| An array index given as text, as yup does (`"1"`)  | Left as it is: `{ "1": … }` and an array look the same    |
| Several issues                                     | A `ValidatedNel` with all of them, in the library's order |
| No issues at all in a failed result                | One error, "Validation failed": the list can't be empty   |
| A library's own fields (Zod's `code`)              | Dropped. Use the library directly for those               |

`formatPath(error.path)` gives the string of today, and `ValidationFailedError`'s message keeps it.

**This breaks code** that prints a path. TypeScript reports `const p: string = e.path`, but not `` `${e.path}` ``, which would print `tags,1,n`.

## What stays out

- **JSON Schema.** The standard has a second interface for it, which Zod, ArkType and joi implement directly. typesugar has no generator for one: [PEP-040](PEP-040-tool-schemas.md) plans it. When it exists, `validate<T>()` can carry it in the same property. A typeclass for it waits until something in typesugar reads one.
- **`@typesugar/codec`** turns text into values and moves old versions forward; it doesn't check field types. Decode first, then `parse` or `validate`.
- **[PEP-067](PEP-067-schema-providers.md)'s providers** make types from schema files at compile time. `validate<T>()` takes such a type like any other.
- **Refined types** (`Positive`): `validate<T>()` still checks only their base type.
- **A schema's input type.** `parse` takes `unknown`.

## Plan

| Wave | What                                                                                                  | Size | Needs          | Done when                                                                                                                                       |
| ---- | ----------------------------------------------------------------------------------------------------- | ---- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `path` as an array, `formatPath`, and `validate<T>()` as a Standard Schema                            | M    | None           | The standard's own type accepts `validate<T>()`. Hono's `sValidator` and TanStack Form take one. `is`, `validate` and `assert` still agree      |
| 2    | `Schema<S, A>`, the two instances and the four functions. `Schema<F>`, `NativeSchema` and the rest go | M    | PEP-076        | One generic function takes schemas of all six libraries and a type guard, from a published package, with the right types and no instance passed |
| 3    | `@typesugar/validate/typebox` and `/sinclair-typebox`, and the guide's superstruct example            | S    | PEP-076 Wave 3 | Both libraries' schemas give their type without type arguments                                                                                  |

Each wave updates the guide, the Zod migration page, the reference, the README, the examples and the playground.

**Risks.** The libraries are development dependencies only, but a new major version of one can break our tests.

## Decisions

| #   | Question                                                                          | Recommended                                                                                                                                                                                 | Decided                      |
| --- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| D1  | Does `ValidationError.path` become an array, or stay a string beside a new array? | An array, with `formatPath` for the string. A second field would be one fact twice, and every form library needs the array. It breaks code that prints a path, and 0.x is the time for that | Yes (Dean, 27 December 2026) |
