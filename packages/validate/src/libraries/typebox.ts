/** TypeBox 1 (`typebox`). @module */
import { Valid } from "@typesugar/fp";
import type { Static, TSchema } from "typebox";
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
        const path = pathOfPointer(error.instancePath, data);
        // One error names all the properties that an object lacks.
        const missing = error.keyword === "required" ? error.params.requiredProperties : [];
        const paths = missing.length > 0 ? missing.map((name) => [...path, name]) : [path];
        return paths.map((path) => ({ path, message: error.message }));
      });
      return invalid(errors);
    },
  };
}
