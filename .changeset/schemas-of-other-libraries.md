---
"@typesugar/validate": minor
---

**`parse(schema, data)` takes a schema of Zod, Valibot, ArkType, yup, joi, decoders or another library that implements [Standard Schema](https://standardschema.dev)**, or a type guard such as `is<User>()`. The result has the schema's type. `safeParse` gives a `ValidatedNel`, and `parseAsync` and `safeParseAsync` are for schemas that check asynchronously, as all of yup's do. A function of your own that takes any schema asks for a `Schema<S>`:

```typescript
function readBody<S>(schema: S, body: string, how: Schema<S> = implicit()): Output<S> {
  return parse(schema, JSON.parse(body), how);
}
```

**The typeclass `Schema` takes the schema's own type**, `Schema<S, A>`, in place of a type function, `Schema<F>`. With `Schema<F>`, TypeScript couldn't work out the type of a result. These are gone:

| Gone                                                          | Write                                                                         |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `nativeSchema.parse(isUser, x)`                               | `parse(isUser, x)`, or `assert<User>(x)`, which says what is wrong            |
| `nativeSchema.safeParse(isUser, x)`                           | `safeParse(isUser, x)`, or `validate<User>(x)`                                |
| `parseOrElse(S)(s, x, d)`, `nativeParseOrElse`                | `Validated.getOrElseStrict(safeParse(s, x), d)`                               |
| `parseMap(S)(s, x, f)`, `nativeParseMap`                      | `f(parse(s, x))`                                                              |
| `parseChain(S)(s, t, x)`                                      | `parse(t, parse(s, x))`                                                       |
| `parseAll(S)(s, xs)`, `nativeParseAll`                        | `xs.map((x) => parse(s, x))`                                                  |
| `safeParseAll(S)(s, xs)`, `nativeSafeParseAll`                | `Validated.traverseNel(xs, (x) => safeParse(s, x))`                           |
| `makeSchema<F>(p, sp)`, `makeNativeSchema`                    | An instance: `/** @impl */ const mine: Schema<MySchema, A> = { validate: … }` |
| `NativeSchema`, `ValidatorF`, `AssertF`, the `Validator` type | Nothing. A type guard is written `(x: unknown) => x is A`                     |

`Validated` is in `@typesugar/fp`. For an invalid value, `parse` throws a `ValidationFailedError`, where `nativeSchema.parse` threw an `Error`. For an instance of your own, `parse` may need the types: `parse<MySchema, A>(s, x)`.
