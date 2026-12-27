/** TypeBox 1 (`typebox`). @module */
import { Valid } from "@typesugar/fp";
import type { Static, TSchema } from "typebox";
import type { TValidationError } from "typebox/error";
import { Check, Errors } from "typebox/value";
import { invalid } from "../invalid.js";
import type { Schema } from "../schema.js";
import { pathOfPointer } from "./json-pointer.js";

/** What marks a type of TypeBox. Its own `TSchema` is `{}`, which everything fits. */
type Marked = { "~kind": string } | { "~unsafe": unknown };

/**
 * Checks the value as it is: no default is filled in, and no codec decodes it.
 *
 * @impl
 */
export function typeboxSchema<S extends TSchema & Marked>(): Schema<S, Static<S>> {
  return {
    validate: (schema, data) => {
      if (Check(schema, data)) return Valid(data as Static<S>);
      const errors = Errors(schema, data).flatMap((error) => {
        const at = pathOfPointer(error.instancePath, data);
        const paths = keysOf(error)?.map((key) => [...at, key]) ?? [at];
        return paths.map((path) => ({ path, message: error.message }));
      });
      return invalid(errors);
    },
  };
}

/** The keys an error is about, where TypeBox gives one error for all of them, at the object or array. */
function keysOf(error: TValidationError): PropertyKey[] | undefined {
  switch (error.keyword) {
    case "required":
      return error.params.requiredProperties;
    case "unevaluatedProperties":
      return error.params.unevaluatedProperties;
    case "unevaluatedItems":
      return error.params.unevaluatedItems;
  }
}
