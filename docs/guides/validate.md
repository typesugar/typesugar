# Validation

Macros that turn a TypeScript type into a run-time check for data you don't trust: a type guard (`is`), an assertion (`assert`), or a validator that reports every problem (`validate`). `parse` does the same with a schema you already have, from Zod, Valibot or another library.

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

## Schemas of Other Libraries {#schemas}

`parse` checks a value with a schema of any library that implements [Standard Schema](https://standardschema.dev), or with a type guard. The result has the schema's type:

```typescript
import { is, parse, safeParse } from "@typesugar/validate";
import * as v from "valibot";
import * as z from "zod";

const point = parse(z.object({ x: z.number() }), data); // { x: number }
const name = parse(v.string(), data); // string
const user = parse(is<User>(), data); // User
```

| Function                       | Gives                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------- |
| `parse(schema, data)`          | The value, or throws a `ValidationFailedError`                                   |
| `safeParse(schema, data)`      | A `ValidatedNel<ValidationError, A>`, as `validate<T>(data)` does                |
| `parseAsync(schema, data)`     | A promise of the value, for a schema that checks asynchronously, or one that may |
| `safeParseAsync(schema, data)` | A promise of the `ValidatedNel`                                                  |

Zod, Valibot, ArkType, decoders and `validate<T>()` need nothing more. For others:

| Schema                                                   | Good to know                                                                                                                              |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| yup                                                      | Always asynchronous, so use `parseAsync`                                                                                                  |
| joi                                                      | Write `Joi.object<User>(…)`, or the result is `any`. It stops at the first error, unless the schema has `.options({ abortEarly: false })` |
| Effect Schema                                            | Pass `Schema.standardSchemaV1(schema)`; in Effect 4, `Schema.toStandardSchemaV1(schema)`                                                  |
| A type guard: `is<T>()`, your own, or Ajv's `compile<T>` | Says only yes or no: one error, "Validation failed", with the path `[]`. It has to answer at once                                         |
| Zod, with asynchronous checks of your own                | Use Zod's own `parseAsync`. Through the standard, Zod may run them twice, and one that throws ends a Node.js process                      |

`parse` and `safeParse` throw a `TypeError` for a schema that answers with a promise.

### TypeBox {#typebox}

TypeBox doesn't implement Standard Schema, so it needs an instance of its own. Import the one for your package:

| Package                  | Import                                 |
| ------------------------ | -------------------------------------- |
| `typebox`, from 1.3.34   | `@typesugar/validate/typebox`          |
| `@sinclair/typebox` 0.34 | `@typesugar/validate/sinclair-typebox` |

```typescript
import "@typesugar/validate/typebox";
import { parse } from "@typesugar/validate";
import Type from "typebox";

const point = parse(Type.Object({ x: Type.Number() }), data); // { x: number }
```

The instance only checks: it fills in no defaults and runs no codecs or transforms, so the type is what `Static` gives. TypeBox 1 stops after 8 errors, unless you call `Settings.Set({ maxErrors: … })` from `typebox/system`.

The instance decides the type of the result. An editor without typesugar's plugin shows `unknown` for it, unless you [pass the instance by hand](./typeclasses.md#deciding-instances): `parse(schema, data, typeboxSchema())`.

### In Your Own Functions

A function that takes any schema needs to know how to check with it. It asks for that with a [`Schema<S, A>` instance](./typeclasses.md#generic-functions-implicit), which each call fills in:

```typescript
import { parse, type Output, type Schema } from "@typesugar/validate";
import { implicit } from "typesugar";

function readBody<S, A = Output<S>>(
  schema: S,
  body: string,
  how: Schema<S, A> = implicit()
): NoInfer<A> {
  return parse(schema, JSON.parse(body), how);
}

readBody(z.object({ x: z.number() }), body); // { x: number }
readBody(is<User>(), body); // User
```

`A` is what the instance gives. Its default, `Output<S>`, is read from the schema's own type. Pass `how` on to `parse`, which can't find an instance for an unknown `S`. With `NoInfer`, an editor without typesugar's plugin also reports `const n: number = readBody(z.string(), body)`.

### A Library Without Standard Schema

Write an instance for it, once. This one is for [superstruct](https://docs.superstructjs.org):

```typescript
import { NEL } from "@typesugar/fp";
import { parse, type Schema } from "@typesugar/validate";
import * as s from "superstruct";

/** @impl */
export function superstruct<A, X>(): Schema<s.Struct<A, X>, A> {
  return {
    validate: (struct, data) => {
      const [error, value] = struct.validate(data);
      if (!error) return { value };
      const [first, ...rest] = error.failures().map(({ path, message }) => ({ path, message }));
      return { error: NEL.of(first, ...rest) };
    },
  };
}

const point = parse(s.object({ x: s.number() }), data); // { x: number }
```

As for TypeBox, an editor without typesugar's plugin shows `unknown` for the result.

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

`is<T>()` imports nothing. `validate<T>()` and `assert<T>()` import a few lines from `@typesugar/validate` when they run: what makes the function a Standard Schema, and the error class. `validate<T>(value)` imports nothing. `parse` and the three functions beside it are ordinary functions: they need this package, and the schema's library, when they run. If you use any of these, list the package in `dependencies`, not `devDependencies`.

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

| Type                    | Description                                                            |
| ----------------------- | ---------------------------------------------------------------------- |
| `Schema<S, A>`          | Typeclass: how to check with a schema of type `S`, which gives an `A`  |
| `Output<S>`             | The type that a schema of type `S` gives. The default of `A`           |
| `Checked<A>`            | `ValidatedNel<ValidationError, A>`                                     |
| `ValidationError`       | A problem: `path`, an array of keys, and `message`                     |
| `StandardValidator<A>`  | What `validate<A>()` gives: a function and a Standard Schema           |
| `ValidationFailedError` | Thrown by `assert<T>()` and `parse`; `errors` is a `ValidationError[]` |

### Functions

`parse`, `safeParse`, `parseAsync` and `safeParseAsync` are [above](#schemas).

| Function            | Description                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `standardSchema()`  | The `Schema` instance for every Standard Schema. Calls find it                                |
| `guardSchema()`     | The `Schema` instance for every type guard. Calls find it                                     |
| `typeboxSchema()`   | The `Schema` instance for [TypeBox](#typebox), from the entry for your package. Calls find it |
| `formatPath(path)`  | A path as text: `$.tags[1]`                                                                   |
| `asStandard(check)` | A checking function of your own as a `StandardValidator`                                      |

## What gets checked

| Type                                                                           | Runtime check                                                                                                                                                                                            |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `string`, `number`, `boolean`, `bigint`, `symbol`                              | `typeof`                                                                                                                                                                                                 |
| literals, enums, `null`, `undefined`                                           | `===` against each allowed value                                                                                                                                                                         |
| unions (incl. discriminated unions, `T \| null`)                               | any member matches                                                                                                                                                                                       |
| objects / interfaces                                                           | non-null object, then every property. Only an optional key may be missing: `{ a: number \| undefined }` needs the key `a`. If every property is optional, an array is rejected unless it has one of them |
| index signatures                                                               | every own enumerable key the signature covers: all keys, numeric keys, or keys matching a pattern such as `` `data-${string}` ``                                                                         |
| records (a `string` index signature, not extending a built-in such as `Error`) | as above, and the value must be a plain object or class instance, not an array, `Map`, `Date` or `Error`, even for `Record<string, any>`                                                                 |
| template literals with one placeholder (`` `user-${string}` ``)                | the text before and after it; for `${number}`, also that the rest is a number                                                                                                                            |
| functions, methods, constructors                                               | `typeof === "function"`, then the properties the type declares on it. The standard library's own (`name`, `caller`) are skipped                                                                          |
| arrays, tuples                                                                 | `Array.isArray`, tuple length, every element. A hole counts as `undefined`                                                                                                                               |
| `Map`, `Set`, `ReadonlyMap`, `ReadonlySet`                                     | `instanceof`, then every key and value                                                                                                                                                                   |
| `Date`, `RegExp`, typed arrays, ...                                            | `instanceof`                                                                                                                                                                                             |
| recursive types                                                                | one generated function per type; error paths point inside it                                                                                                                                             |
| branded primitives (`string & { __brand: "X" }`)                               | the primitive part only (brands have no runtime value)                                                                                                                                                   |

Types that cannot be checked precisely are a **compile-time error**: type
parameters and mapped types over one (`Partial<T>`), a type TypeScript could not
resolve (a missing import), template literal types with more than one
placeholder or one that isn't `string` or `number`, `unique symbol`, variadic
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
