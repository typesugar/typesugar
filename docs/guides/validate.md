# Validation

Macros that turn a TypeScript type into a run-time check for data you don't trust: a type guard (`is`), an assertion (`assert`), or a validator that reports every problem (`validate`). The package also has a `Schema` typeclass for writing code that works with any validation library.

## Quick Start

```bash
npm install @typesugar/validate
```

Requires the typesugar transformer to be configured in your build.

```typescript
import { is, assert, validate } from "@typesugar/validate";

interface User {
  name: string;
  age: number;
  email?: string;
}

const isUser = is<User>();

if (isUser(data)) {
  console.log(data.name); // data is typed as User
}
```

## Macros

### Type Guards

Generate type guards at compile time:

```typescript
import { is } from "@typesugar/validate";

const isUser = is<User>();

if (isUser(data)) {
  // data is typed as User
  console.log(data.name);
}
```

### Assertions

Assert and narrow types with runtime checks:

```typescript
import { assert } from "@typesugar/validate";

const assertUser = assert<User>();

const user = assertUser(data); // throws if invalid
console.log(user.name); // user is typed as User
```

An invalid value throws a `ValidationFailedError`. Its `errors` property lists every problem:

```typescript
import { assert, ValidationFailedError } from "@typesugar/validate";

try {
  assert<User>({ name: "Ada", age: "36" });
} catch (e) {
  if (!(e instanceof ValidationFailedError)) throw e;
  console.error(e.message); // Validation failed: $.age: expected number
  console.error(e.errors); // [{ path: ["age"], message: "expected number" }]
}
```

`assertType<T>()` is the same macro under another name (the name typescript-is and
typia use). Use it in files that also import `@typesugar/testing`'s `assert`; see
[Using validate and testing together](#using-validate-and-testing-together).

### Validation with Error Accumulation

Collect all validation errors instead of failing fast:

```typescript
import { type List, isValid } from "@typesugar/fp";
import { type ValidationError, formatPath, validate } from "@typesugar/validate";

const validateUser = validate<User>();

const result = validateUser(data);
// result: ValidatedNel<ValidationError, User> — the @typesugar/fp shape:
//   valid:   { value: User }
//   invalid: { error: NonEmptyList<ValidationError> }  ({ head, tail }, Nil = null)

if (isValid(result)) {
  console.log("Valid user:", result.value.name);
} else {
  // every problem is reported, e.g. { path: ["age"], message: "expected number" }
  for (let e: List<ValidationError> = result.error; e !== null; e = e.tail) {
    console.error(formatPath(e.head.path), e.head.message); // $.age expected number
  }
}
```

In a union whose members have a tag, a required property with different literal values in each, the errors come from the member the tag selects: `{ kind: "paid", amount: { cents: "1" } }` is reported at `["amount", "cents"]`. A type combined only with `null` or `undefined` reports its own errors. For any other union, or an unknown tag, one error names the whole union.

A `path` is an array of keys, empty for the checked value itself. `formatPath` writes it as text: `["tags", 1]` is `$.tags[1]`. Don't put the array itself in a template string: `${e.path}` gives `tags,1`.

(`Validated` values are plain data — there is no `.fold` method.)

### Checking a Value Directly

Pass the value as an argument to check it on the spot instead of getting a function back
(typia's `is<T>(input)` form). The argument is evaluated once.

```typescript
import { is, assert, validate } from "@typesugar/validate";

if (is<User>(data)) {
  console.log(data.name); // data is typed as User
}

const user = assert<User>(data); // returns data typed as User, or throws
const result = validate<User>(data); // ValidatedNel<ValidationError, User>
```

Passing more than one argument is a compile-time error.

## Routers and Form Libraries

`validate<T>()` gives a function that is also a [Standard Schema](https://standardschema.dev), the interface that Zod, Valibot and ArkType schemas have. So a library that accepts those accepts it too. In Hono:

```typescript
import { Hono } from "hono";
import { sValidator } from "@hono/standard-validator";
import { validate } from "@typesugar/validate";

const app = new Hono().post("/users", sValidator("json", validate<User>()), (c) => {
  const user = c.req.valid("json"); // User
  return c.text(user.name);
});
```

In TanStack Form, each error appears at its field:

```typescript
const form = useForm({
  defaultValues: { name: "", age: 0 },
  validators: { onChange: validate<User>() },
});
```

The schema's input and output types are both `T`, because a check doesn't change the value. `is<T>()` and `assert<T>()` aren't Standard Schemas: one gives no errors, the other throws them.

## Using validate and testing together

`@typesugar/validate` and `@typesugar/testing` both have an `assert` macro:
validate's `assert<T>()` checks `unknown` data against a type, testing's
`assert(cond)` is a power assertion. Both packages can be loaded in one project
(for example validate in the app and testing in its tests). Each call expands the
macro of the package it was imported from, whichever package loaded first.

In a file that needs both, import validate's under its other name, `assertType`:

```typescript
import { assert } from "@typesugar/testing";
import { assertType } from "@typesugar/validate";

const assertUser = assertType<User>(); // validate's assertion function
assert(assertUser(data).name === "Ada"); // testing's power assert
```

Renaming the import (`import { assert as assertValid } from "@typesugar/validate"`)
or using a namespace (`import * as v from "@typesugar/validate"; v.assert<User>()`)
works too.

`@typesugar/testing` also has an `assertType<T>(value)` macro, a type-driven
assertion for tests. As with `assert`, the import decides which one a call uses.

## Schema Typeclass

The `Schema<F>` typeclass abstracts over validation libraries, enabling library-agnostic validation code with zero-cost specialization.

```typescript
import { Schema, NativeSchema, nativeSchema, Validator } from "@typesugar/validate";
```

### What is `Schema<F>`?

`Schema<F>` is a typeclass where `F` represents a type-level function for schema types.
The package ships one instance, for native validators:

- `Kind<ValidatorF, User>` = `(x: unknown) => x is User` (`nativeSchema`)

typesugar has no Zod or Valibot instance yet. To use one of those libraries, write
the instance yourself with `makeSchema` (see
[Creating Custom Schema Instances](#creating-custom-schema-instances)) over your
own type-level function, for example a `ZodF` where `Kind<ZodF, User>` =
`ZodType<User>`.

### Schema Interface

```typescript
interface Schema<F> {
  /** Parse data and return the validated value, or throw on failure */
  readonly parse: <A>(schema: Kind<F, A>, data: unknown) => A;

  /** Parse data and return a ValidatedNel with accumulated errors */
  readonly safeParse: <A>(schema: Kind<F, A>, data: unknown) => ValidatedNel<ValidationError, A>;
}
```

### Native Schema Instance

For validators generated by `is<T>()`:

```typescript
import { nativeSchema, Validator } from "@typesugar/validate";

// Use with native type guard validators
const isUser = is<User>();

// Parse or throw
const user = nativeSchema.parse(isUser, data);

// Parse to a ValidatedNel
const result = nativeSchema.safeParse(isUser, data);
```

A type guard only answers yes or no, so an invalid value gives one error, `{ path: [], message: "Validation failed" }`. Use `validate<T>()` to get an error for each problem.

### Library-Agnostic Validation

Write validation code that works with any library:

```typescript
import { Schema } from "@typesugar/validate";

// Generic validation function
function processBody<F, A>(S: Schema<F>, schema: Kind<F, A>, data: unknown): A {
  return S.parse(schema, data);
}

// Passing a known dictionary auto-specializes the call at compile time
// when the instance's source is visible to the compiler (see Zero-Cost below):
// processBody(nativeSchema, isUser, data)
```

### Derived Operations

The following operations are derived from the base `Schema` interface:

```typescript
import {
  parseOrElse,
  parseMap,
  parseChain,
  parseAll,
  safeParseAll,
  nativeParseOrElse,
  nativeParseMap,
  nativeParseAll,
  nativeSafeParseAll,
} from "@typesugar/validate";

// Parse with fallback
const user = parseOrElse(S)(schema, data, defaultUser);

// Parse and transform
const name = parseMap(S)(schema, data, (user) => user.name);

// Chain parsers
const result = parseChain(S)(rawSchema, userSchema, data);

// Validate multiple values
const users = parseAll(S)(schema, dataArray);

// Validate multiple with error accumulation
const results = safeParseAll(S)(schema, dataArray);
```

### Creating Custom Schema Instances

```typescript
import { makeSchema, makeNativeSchema, ValidationError } from "@typesugar/validate";
import { ValidatedNel, Valid, invalidNel } from "@typesugar/fp";

// For HKT-style schemas
const mySchema = makeSchema<MySchemaF>(
  (schema, data) => schema.parse(data),
  (schema, data) => {
    try {
      return Valid(schema.parse(data));
    } catch (e) {
      return invalidNel({ path: [], message: String(e) });
    }
  }
);

// For native validators
const myNativeSchema = makeNativeSchema(
  (validator, data) => {
    if (validator(data)) return data;
    throw new Error("Validation failed");
  },
  (validator, data) => {
    if (validator(data)) return Valid(data);
    return invalidNel({ path: [], message: "Validation failed" });
  }
);
```

## Zero-Cost

The checks are generated at compile time as plain JavaScript; no schema object or validation library runs. `is<User>()` compiles to:

```typescript
const isUser = (value: unknown): value is User => {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>).name === "string" &&
    typeof (value as Record<string, unknown>).age === "number" &&
    ((value as Record<string, unknown>).email === undefined ||
      typeof (value as Record<string, unknown>).email === "string")
  );
};
```

(Parentheses trimmed.) A recursive type, or a larger type used in several places, becomes one function that each use calls, so the output doesn't repeat its checks.

`is<T>()` imports nothing. `validate<T>()` and `assert<T>()` import a few lines from `@typesugar/validate` when they run: what makes the function a Standard Schema, and the error class. So for those two, list the package in `dependencies`, not `devDependencies`. `validate<T>(value)` imports nothing.

A `Schema` instance passed to a generic function such as `processBody` above
is specialized (the dictionary is eliminated and `parse` is inlined) only when
the compiler can see the instance's source: an instance you declare with
`/** @impl Schema<...> */` in your own project, or `nativeSchema` when
`@typesugar/validate` is compiled from source in the same program. Across a
published package boundary it is **not** specialized yet: a `nativeSchema`
imported from the installed `@typesugar/validate` package keeps dictionary
passing (correct, just not zero-cost), because the package's `.d.ts` has no
method bodies to inline. `typesugar expand` says so at the call
([TS9602](/errors/TS9602)).

## API Reference

### Macros

| Macro             | Description                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| `is<T>()`         | Generate a type guard `(x: unknown) => x is T`                                                     |
| `assert<T>()`     | Generate an assertion `(x: unknown) => T` that throws a `ValidationFailedError`                    |
| `assertType<T>()` | Alias of `assert<T>()`                                                                             |
| `validate<T>()`   | Generate a validator returning `ValidatedNel<ValidationError, T>`, which is also a Standard Schema |

Each macro also takes the value to check as its one argument: `is<T>(x)` returns
a boolean that narrows `x`, `assert<T>(x)` and `assertType<T>(x)` return `x` typed
as `T` or throw, and `validate<T>(x)` returns the `ValidatedNel`.

### Types

| Type                    | Description                                                  |
| ----------------------- | ------------------------------------------------------------ |
| `Schema<F>`             | Typeclass for validation libraries                           |
| `NativeSchema`          | Specialized Schema for native validators                     |
| `Validator<A>`          | Type guard function `(x: unknown) => x is A`                 |
| `ValidationError`       | A problem: `path`, an array of keys, and `message`           |
| `StandardValidator<A>`  | What `validate<A>()` gives: a function and a Standard Schema |
| `ValidationFailedError` | Thrown by `assert<T>()`; `errors` is a `ValidationError[]`   |

### Functions

| Function                                                                                  | Description                                              |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `formatPath(path)`                                                                        | A path as text: `$.tags[1]`                              |
| `asStandard(check)`                                                                       | A checking function of your own as a `StandardValidator` |
| `nativeSchema`                                                                            | Pre-built Schema instance for native validators          |
| `makeSchema<F>(parse, safeParse)`                                                         | Create a Schema instance                                 |
| `makeNativeSchema(parse, safeParse)`                                                      | Create a NativeSchema instance                           |
| `parseOrElse(S)`                                                                          | Parse with fallback value                                |
| `parseMap(S)`                                                                             | Parse and transform result                               |
| `parseChain(S)`                                                                           | Chain two parsers                                        |
| `parseAll(S)`                                                                             | Parse array of values                                    |
| `safeParseAll(S)`                                                                         | Parse array with error accumulation                      |
| `nativeParseOrElse(S)`, `nativeParseMap(S)`, `nativeParseAll(S)`, `nativeSafeParseAll(S)` | The same operations for a `NativeSchema`                 |

## What gets checked

| Type                                                                           | Runtime check                                                                                                                                                                                            |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `string`, `number`, `boolean`, `bigint`, `symbol`                              | `typeof`                                                                                                                                                                                                 |
| literals, enums, `null`, `undefined`                                           | `===` against each allowed value                                                                                                                                                                         |
| unions (incl. discriminated unions, `T \| null`)                               | any member matches                                                                                                                                                                                       |
| objects / interfaces                                                           | non-null object, then every property. Only an optional key may be missing: `{ a: number \| undefined }` needs the key `a`. If every property is optional, an array is rejected unless it has one of them |
| index signatures                                                               | every own enumerable key the signature covers: all keys, numeric keys, or keys matching a pattern such as `` `data-${string}` ``                                                                         |
| records (a `string` index signature, not extending a built-in such as `Error`) | as above, and the value must be a plain object or class instance, not an array, `Map`, `Date` or `Error`, even for `Record<string, any>`                                                                 |
| functions, methods, constructors                                               | `typeof === "function"`, then the properties the type declares on it. The standard library's own (`name`, `caller`) are skipped                                                                          |
| arrays, tuples                                                                 | `Array.isArray`, tuple length, every element. A hole counts as `undefined`                                                                                                                               |
| `Map`, `Set`, `ReadonlyMap`, `ReadonlySet`                                     | `instanceof`, then every key and value                                                                                                                                                                   |
| `Date`, `RegExp`, typed arrays, ...                                            | `instanceof`                                                                                                                                                                                             |
| recursive types                                                                | one generated function per type; error paths point inside it                                                                                                                                             |
| branded primitives (`string & { __brand: "X" }`)                               | the primitive part only (brands have no runtime value)                                                                                                                                                   |

Types that cannot be checked precisely are a **compile-time error**: type
parameters and mapped types over one (`Partial<T>`), a type TypeScript could not
resolve (a missing import), template literal types, `unique symbol`, variadic
tuples, and similar. If the error is ignored, the generated check rejects the
part it can't check: every value of an unsupported type, or every key of an
object whose index pattern is unsupported.

With `exactOptionalPropertyTypes`, an optional key may be missing but may not
hold `undefined`, unless its type includes `undefined`.

Some values pass because TypeScript's types allow them:

- `NaN` and `Infinity` are `number`s, and an invalid date is a `Date`.
- Extra properties are accepted and kept.

## Current Limitations

- **Object types need an object**: TypeScript lets `"abc"` be a `{ length: number }` and `5` be a `{}`; the check rejects both.
- **Index patterns** can have one `string` or `number` placeholder. Any other pattern is a compile-time error.
- **Unrelated objects**, such as a `Date` or `{ other: 1 }`, pass for an object type whose properties are all optional, although TypeScript rejects them. Arrays are rejected, unless one of the properties has a symbol key.
- **Subtypes of `Map` and `Set`**, such as `Map<string, number> & { tag: string }`, are checked as objects with methods. Their contents are not checked.
- **An unresolved base inside a mapped type** (`Partial<User>`, where `User` extends a missing import) is not noticed: the keys it would add are not checked.
- **Records** reject objects with their own `Symbol.toStringTag`, such as a module namespace (`import * as ns`). A mapped type over an error with an index signature (`Readonly<AppError>`) counts as a record, so it rejects errors.
- **`Promise`, `WeakMap` and `WeakSet` contents are not checked**: they can't be read synchronously.
- **Cyclic values** of a recursive type overflow the stack. `JSON.parse` never produces one.
- **Symbol-keyed and `#private` members are skipped**: they cannot be read off
  arbitrary input.
- **Class instances are checked structurally**: `is<MyClass>()` checks the
  fields and that methods are functions; it does not use `instanceof`.
- **Without `strictNullChecks`**, TypeScript erases `null`/`undefined` from
  types; the macro recovers them from the written type annotation of the
  property (or the type argument itself), but not through type aliases.

## Learn More

- [API Reference](/reference/packages#validate)
- [Package README](https://github.com/typesugar/typesugar/tree/main/packages/validate)
