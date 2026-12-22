/**
 * An `Option` that is NOT @typesugar/fp's: an ordinary object with a `map`
 * method, in a file whose path looks like fp's (`fp/src/data/option`). The
 * playground must not treat it as fp's Option (PEP-060 D2: by declaration,
 * not by name or path).
 */
export interface Option<A> {
  readonly value: A;
  map<B>(f: (a: A) => B): Option<B>;
}
export declare function wrap<A>(value: A): Option<A>;
