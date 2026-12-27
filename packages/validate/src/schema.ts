/**
 * `Schema`: one way to check data with a schema of any validation library, and with a type guard.
 *
 * @module @typesugar/validate/schema
 */

import type { StandardSchemaV1 } from "@standard-schema/spec";
import { Invalid, invalidNel, isInvalid, Valid } from "@typesugar/fp";
import { toArray, unsafeFromArray } from "@typesugar/fp/data/nonempty-list";
import { implicit, type Implicit } from "@typesugar/typeclass";
import { ValidationFailedError } from "./errors.js";
import type { Checked, ValidationError } from "./types.js";

/** What a schema of type `S` gives, where its type says it: by Standard Schema, or as a type guard. */
export type Output<S> = S extends StandardSchemaV1
  ? StandardSchemaV1.InferOutput<S>
  : S extends (value: unknown) => value is infer A
    ? A
    : unknown;

/**
 * How to check data with a schema of type `S`, which gives an `A`.
 *
 * @typeclass
 */
export interface Schema<S, A = Output<S>> {
  /** Checks `data`. A library that checks asynchronously returns a promise. */
  readonly validate: (schema: S, data: unknown) => Checked<A> | Promise<Checked<A>>;
}

/**
 * Zod, Valibot, ArkType, yup, joi and every other library that implements Standard Schema.
 *
 * @impl
 */
export function standardSchema<S extends StandardSchemaV1>(): Schema<S> {
  return {
    validate: (schema, data) => {
      const result = schema["~standard"].validate(data) as
        | StandardSchemaV1.Result<Output<S>>
        | Promise<StandardSchemaV1.Result<Output<S>>>;
      return isPromise(result) ? Promise.resolve(result).then(checked) : checked(result);
    },
  };
}

/**
 * A type guard: `is<T>()`, one of your own, or what Ajv's `compile` returns.
 *
 * @impl
 */
export function guardSchema<S extends (value: unknown) => value is any>(): Schema<S> {
  return {
    validate: (guard, data) => {
      const answer: unknown = guard(data);
      // Ajv types its asynchronous checks as guards too. A promise is truthy, so every value would pass.
      if (isPromise(answer))
        refuse(answer, "This type guard returned a promise, not true or false.");
      return answer ? Valid(data as Output<S>) : invalidNel(UNEXPLAINED);
    },
  };
}

/** The error where the schema says only that the value is wrong. */
const UNEXPLAINED: ValidationError = { path: [], message: "Validation failed" };

function checked<A>(result: StandardSchemaV1.Result<A>): Checked<A> {
  if (!result.issues) return Valid(result.value);
  const errors = result.issues.map(({ path = [], message }) => ({
    path: path.map((step) => (typeof step === "object" ? step.key : step)),
    message,
  }));
  return Invalid(unsafeFromArray(errors.length > 0 ? errors : [UNEXPLAINED]));
}

/** Any promise, also one of another realm or a library's own: taken for a result, it would be a valid value. */
function isPromise<A>(value: A | Promise<A>): value is Promise<A> {
  return typeof (value as Partial<Promise<A>> | undefined)?.then === "function";
}

/** Throws because of a promise that nobody will wait for: if it failed later, Node.js would end the process. */
function refuse(promise: Promise<unknown>, why: string): never {
  promise.then(undefined, () => {});
  throw new TypeError(why);
}

// The last parameter says twice that calls fill it in: the default for this source, and `Implicit` for
// the `.d.ts`, which has no defaults.

/** Checks `data` and gives the value. Throws a {@link ValidationFailedError} with every problem. */
export function parse<S, A = Output<S>>(
  schema: S,
  data: unknown,
  how: Implicit<Schema<S, A>> = implicit()
): NoInfer<A> {
  return valueOrThrow(safeParse(schema, data, how));
}

/** Checks `data` and gives the value, or every problem. */
export function safeParse<S, A = Output<S>>(
  schema: S,
  data: unknown,
  how: Implicit<Schema<S, A>> = implicit()
): Checked<NoInfer<A>> {
  const result = how.validate(schema, data);
  if (!isPromise(result)) return result;
  // Zod also answers with a promise after a check has thrown.
  return refuse(
    result,
    "This schema checks asynchronously, or one of its checks threw an error. " +
      "Use parseAsync or safeParseAsync: they wait for the answer, and show the error."
  );
}

/** As {@link parse}, for a schema that checks asynchronously, or one that may. */
export async function parseAsync<S, A = Output<S>>(
  schema: S,
  data: unknown,
  how: Implicit<Schema<S, A>> = implicit()
): Promise<NoInfer<A>> {
  return valueOrThrow(await how.validate(schema, data));
}

/** As {@link safeParse}, for a schema that checks asynchronously, or one that may. */
export async function safeParseAsync<S, A = Output<S>>(
  schema: S,
  data: unknown,
  how: Implicit<Schema<S, A>> = implicit()
): Promise<Checked<NoInfer<A>>> {
  return how.validate(schema, data);
}

function valueOrThrow<A>(result: Checked<A>): A {
  if (isInvalid(result)) throw new ValidationFailedError(toArray(result.error));
  return result.value;
}
