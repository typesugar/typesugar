# Validation libraries and `Schema`: evidence for PEP-078

Measured on 27 December 2026 with TypeScript 6.0.3 and the library versions in [types/package.json](types/package.json).

## What types a call gets

`npm install`, then `node types.mjs shapes.ts` in [types](types). The names start with the PEP's letter of the shape, except that shape C is `D_` here and shape D is `G_`.

| Line in the output     | What it shows                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `A_zod`, `A_native`    | `Schema<F>`: `unknown`, and TS2345 for `nativeSchema`                                         |
| `B_*`                  | `Schema<S, A>` without a default: `unknown`                                                   |
| `D_*`                  | The parameter is a `StandardSchemaV1`: right                                                  |
| `G_*`                  | `Schema<S, A = Output<S>>`: right for each library with Standard Schema, and for a type guard |
| `G_ss`, `G_tb`, `G_io` | superstruct, TypeBox and io-ts: `unknown`; right in `G_*_passed`, with an instance passed     |
| TS2322, TS2741         | Wanted: a result can't be given another type by writing it on the variable                    |

## Which bound each schema type meets

`node assignable.mjs`. Of 19 types, 11 are a `StandardSchemaV1`, 2 are a type guard and 6 are neither. None is both.

## What `~standard.validate` does

`node run.mjs` prints the errors of ten libraries for one wrong value; `node more.mjs` the rest:

- yup returns a promise even for `y.string()`. Zod and Valibot do only with an asynchronous check.
- Valibot's path elements are objects with a `key`. yup gives array indexes as text.
- For an error at the top, Zod and ArkType give `[]`; Valibot and decoders give no path.
- joi reports one of two errors, and both with `abortEarly: false`.

## Which instances are found

The programs in [lookup](lookup), run with `typesugar run` built from #332 at 8921e2d1e:

| Program         | Instance                                                                  | Result |
| --------------- | ------------------------------------------------------------------------- | ------ |
| `p1`, `p2`      | For the schema's exact type                                               | Found  |
| `p3-supertype1` | `Schema<StandardSchemaV1>`                                                | TS9001 |
| `p4`, `p5`      | `<S extends StandardSchemaV1>(): Schema<S>`                               | TS9012 |
| `p6-zodtype1`   | `<A>(): Schema<ZodType<A>>`                                               | TS9001 |
| `p7`, `p8`      | Two type parameters                                                       | TS9012 |
| `p9-passed`     | Passed by hand                                                            | Works  |
| `q1`, `q2`      | In a module imported for its side effect; passed on by a generic function | Found  |
