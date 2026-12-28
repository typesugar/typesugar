/** TypeBox 0.34 (`@sinclair/typebox`). @module */
import type { Static, TSchema } from "@sinclair/typebox";
import { Errors } from "@sinclair/typebox/errors";
import { Check } from "@sinclair/typebox/value";
import { Valid } from "@typesugar/fp";
import { invalid } from "../invalid.js";
import type { Schema } from "../schema.js";
import { pathOfPointer } from "./json-pointer.js";

/**
 * Checks the value as it is: no default is filled in, and no transform runs.
 *
 * @impl
 */
export function typeboxSchema<S extends TSchema>(): Schema<S, Static<S>> {
  return {
    validate: (schema, data) =>
      Check(schema, data)
        ? Valid(data)
        : invalid(
            [...Errors(schema, data)].map(({ path, message }) => ({
              path: pathOfPointer(path, data),
              message,
            }))
          ),
  };
}
