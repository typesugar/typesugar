// Which instances for string TypeScript lets stand in for a narrower string type: those that only take a value.
import type { Eq, Hash, Ord, Show, Debug, Clone, Json } from "@typesugar/std";
type Size = "s" | "m";
type Sku = string & { readonly __sku: unique symbol };
type Code = `sku-${number}`;
type Serves<Has, Wants> = Has extends Wants ? true : false;
type For<S extends string> = [
  Serves<Eq<string>, Eq<S>>, Serves<Hash<string>, Hash<S>>, Serves<Ord<string>, Ord<S>>, Serves<Show<string>, Show<S>>,
  Serves<Debug<string>, Debug<S>>, Serves<Clone<string>, Clone<S>>, Serves<Json<string>, Json<S>>,
];
type Expected = [true, true, true, true, true, false, false];
export const union: For<Size> extends Expected ? true : false = true;
export const brand: For<Sku> extends Expected ? true : false = true;
export const template: For<Code> extends Expected ? true : false = true;
