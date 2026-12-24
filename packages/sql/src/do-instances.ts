/**
 * The do-notation instance for {@link ConnectionIO}.
 *
 * `seq:` looks for a `FlatMap` instance exported by a module the file imports,
 * so importing anything from `@typesugar/sql` is enough.
 *
 * @module
 */

import type { ConnectionIO } from "./connection-io.js";

/**
 * Lets `seq:`/`yield:` chain `ConnectionIO` programs. The tag names the
 * typeclass by module because this package doesn't depend on `@typesugar/std`:
 * a file that uses `seq:` imports it anyway.
 *
 * @impl import("@typesugar/std").FlatMap<ConnectionIO>
 */
export const flatMapConnectionIO = {
  map: <A, B>(fa: ConnectionIO<A>, f: (a: A) => B): ConnectionIO<B> => fa.map(f),
  flatMap: <A, B>(fa: ConnectionIO<A>, f: (a: A) => ConnectionIO<B>): ConnectionIO<B> =>
    fa.flatMap(f),
};
