/**
 * @typesugar/graphql — runtime entry. No `typescript` or `graphql` import: the
 * macro lives in `./macros`, which the transformer loads at build time.
 *
 * Experimental (PEP-067).
 */

import type { TypedDocumentNode } from "@graphql-typed-document-node/core";

export type { TypedDocumentNode };

/**
 * TypeScript types for custom scalars, by graphql-config project name
 * (`default` when the config has no `projects`). Extend it to map them:
 *
 * ```typescript
 * declare module "@typesugar/graphql" {
 *   interface Scalars {
 *     default: { DateTime: string };
 *   }
 * }
 * ```
 *
 * A scalar that isn't mapped is `unknown`.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Scalars {}

/** Turns a template into a typed document. */
export type GqlTag = (
  strings: TemplateStringsArray,
  ...fragments: TypedDocumentNode<any, any>[]
) => TypedDocumentNode<any, any>;

function notTransformed(): never {
  throw new Error(
    "gql`...` was not transformed at compile time. " +
      "Make sure the typesugar transformer is configured."
  );
}

/**
 * A GraphQL operation or fragment, checked against the project's schema at
 * compile time and replaced by its parsed document, typed with its result and
 * variables.
 *
 * ```typescript
 * const Viewer = gql`query Viewer { viewer { login } }`;
 * // TypedDocumentNode<{ viewer: { login: string } }, { [key: string]: never }>
 * ```
 *
 * The file's path picks the graphql-config project. To use another one, name
 * it: gql.billing`...`.
 *
 * The declared type is what a check of the source as written sees. The
 * expansion has the exact one.
 */
export const gql: GqlTag & { readonly [project: string]: GqlTag } = /* @__PURE__ */ new Proxy(
  notTransformed as GqlTag & { readonly [project: string]: GqlTag },
  // Without the transform, gql.billing`...` gives the same error as gql`...`.
  { get: () => notTransformed }
);
