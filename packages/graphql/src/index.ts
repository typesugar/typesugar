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
 * The declared type is what a check of the source as written sees. The
 * expansion has the exact one.
 */
export function gql(
  _strings: TemplateStringsArray,
  ..._fragments: TypedDocumentNode<any, any>[]
): TypedDocumentNode<any, any> {
  throw new Error(
    "gql`...` was not transformed at compile time. " +
      "Make sure the typesugar transformer is configured."
  );
}
