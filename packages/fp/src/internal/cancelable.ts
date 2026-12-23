import type { IO } from "../io/io.js";

/**
 * Let cancellation through again while `fa` runs inside one uncancelable region,
 * such as a `bracket` acquire (an outer region still holds it back). For an
 * acquire that may wait indefinitely: a cancel then must not lose what it took.
 *
 * @internal Not part of the public API.
 */
export function cancelable<A>(fa: IO<A>): IO<A> {
  return { _tag: "Suspend", thunk: () => fa, mask: "off" };
}
